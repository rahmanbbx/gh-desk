import type { EngineInterface, Register } from 'claude-code'

import type { GhCommit, GhFile, GhJob, GhPull, GhRepoInfo, GhRun, GhStep, SectionView } from '../types'

const NAME = 'gh-desk'
const PANE = 'github'
const TITLE = 'GitHub'
const RUNS = { plugin: 'gh-desk', key: 'runs' } as const
const CLOCK = { plugin: 'gh-desk', key: 'clock' } as const
const WATCHING = { plugin: 'gh-desk', key: 'watching' } as const
const OPEN = { plugin: 'gh-desk', key: 'open' } as const
const OPEN_COMMITS = { plugin: 'gh-desk', key: 'openCommits' } as const
const SECTIONS = { plugin: 'gh-desk', key: 'sections' } as const
const SINCE = { plugin: 'gh-desk', key: 'since' } as const
// Commits a block lists before "N more commits".
const SHOW_COMMITS = 2

// Block colours, as Helper Desk's cards; red and green stay for failure and success.
const HUES = ['#9333ea', '#0d9488', '#2563eb', '#ea580c', '#db2777', '#eab308']

// A repository keeps its colour across sessions: picked from its name, the next free one
// when two repositories on screen would share it.
function huesFor(repos: string[]) {
  const out = new Map<string, string>()
  const used = new Set<number>()
  // By name, not by screen order: a block moving up must not swap colours.
  for (const repo of [...repos].sort()) {
    let h = 0
    for (const ch of repo) h = (h * 31 + ch.charCodeAt(0)) >>> 0
    let i = h % HUES.length
    for (let k = 0; k < HUES.length && used.has(i); k += 1) i = (i + 1) % HUES.length
    used.add(i)
    out.set(repo, HUES[i]!)
  }
  return out
}
const PROBLEM = { plugin: 'gh-desk', key: 'problem' } as const
const REPOS = { plugin: 'gh-desk', key: 'repos' } as const
const KNOWN = { plugin: 'gh-desk', key: 'known' } as const

const API = 'https://api.github.com'
const POLL_MS = 5000
const TICK_MS = 1000
// How long a watch waits for a run to show up after a push or a dispatch.
const GRACE_MS = 150_000
// A run created a little before the push still counts (clock drift, a quick dispatch).
const SLACK_MS = 20_000
// A push noticed late (a reflog line, a new commit) counts back at most this far.
const LATE_MS = 10 * 60_000
// The band keeps a finished run this long.
const BAND_HOLD_MS = 60_000
const KEEP_RUNS_PER_REPO = 6
// Commits and PRs: refreshed this often while the mod follows a repository.
const INFO_MS = 60_000
const KEEP_COMMITS = 5
const KEEP_PULLS = 5

const GOOD = 'green'
const BAD = 'red'
const LIVE = 'blue'

// found: a run of this watch has shown up, so the pane stops saying "waiting for a run".
type Watch = { since: number; until: number; found?: boolean }

let home = ''
let token: string | null = null
let runs: GhRun[] = []
let watches = new Map<string, Watch>()
let poller: { cancel: () => void } | null = null
let ticker: { cancel: () => void } | null = null
let polling = false

// "s:<session id>" in $.store: { since, known, at } of one chat.
let sessionKey = ''
// When this chat began (epoch ms): commits and runs from before it are not shown.
let sessionSince = 0
// A chat's entry is dropped this long after its last write.
const STORE_TTL_MS = 3 * 24 * 3600 * 1000

// /clear or a resume goes on under a new session id without session.start: switch to that
// chat's own saved repositories (none for a new chat), so the pane never shows another chat's.
type StoredChat = { since?: unknown; known?: unknown }
// A start time from the store, or now when it is missing or broken (NaN would hide everything).
const validSince = (v: unknown, now: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= now ? v : now)
const storedKnownOf = (raw: StoredChat | undefined) =>
  Array.isArray(raw?.known) ? raw.known.filter((x): x is string => typeof x === 'string') : []

async function sessionChanged($: EngineInterface): Promise<boolean> {
  const id = await $.session.id().catch(() => '')
  // The id showed up only after restore: adopt it, nothing to reset.
  if (id && !sessionKey && sessionSince) {
    sessionKey = `s:${id}`
    await saveKnown($)
    return false
  }
  if (!id || !sessionKey || `s:${id}` === sessionKey) return false
  sessionKey = `s:${id}`
  // A resumed chat gets its own repositories and start time back; a new one starts empty.
  const raw = (await $.store.get(sessionKey).catch(() => undefined)) as StoredChat | undefined
  sessionSince = validSince(raw?.since, await $.clock.now())
  known = storedKnownOf(raw)
  runs = []
  watches.clear()
  pushedBranch.clear()
  seen.clear()
  pendingRefresh.clear()
  await $.state.set(SINCE, sessionSince)
  await $.state.set(REPOS, [])
  await saveKnown($)
  await publish($)
  syncInfoTimer($)
  return true
}

async function saveKnown($: EngineInterface) {
  await $.state.set(KNOWN, known)
  if (!sessionKey) return
  const at = await $.clock.now()
  await $.store.set(sessionKey, { since: sessionSince, known, at }).catch(err => log($, `store: ${String(err)}`))
}

async function pruneStore($: EngineInterface, now: number) {
  try {
    // 0.4.4 kept one list for every chat: gone.
    await $.store.delete('known')
    for (const key of await $.store.keys()) {
      if (!key.startsWith('s:') || key === sessionKey) continue
      const v = (await $.store.get(key)) as { at?: number } | undefined
      if (!v || typeof v.at !== 'number' || now - v.at > STORE_TTL_MS) await $.store.delete(key)
    }
  } catch (err) {
    await log($, `prune: ${String(err)}`)
  }
}

function openPane($: EngineInterface) {
  void $.ui.open({ id: PANE, title: TITLE }).catch(err => log($, `open: ${String(err)}`))
}
// Repositories whose commits and PRs the pane shows, newest first.
let known: string[] = []
let infoTimer: { cancel: () => void } | null = null
let refreshing = false

const homeOf = (root: string) => {
  const p = root.replace(/\\/g, '/')
  const m = /^([A-Za-z]:\/Users\/[^/]+|\/Users\/[^/]+|\/home\/[^/]+)/.exec(p)
  return m ? m[1]! : (p.split('/.claude/')[0] ?? '')
}

async function log($: EngineInterface, line: string) {
  try {
    const path = `${home}/.claude/mods-logs/${NAME}.log`
    let old = ''
    if (await $.fs.exists(path).catch(() => false)) old = String(await $.fs.read(path))
    // Keep the log short: the last ~200 lines.
    const kept = old.split('\n').slice(-200).join('\n')
    await $.fs.write(path, `${kept}${kept && !kept.endsWith('\n') ? '\n' : ''}${new Date().toISOString()} ${redact(line)}\n`)
  } catch {
    // Logging must never break the session.
  }
}

// The token: GITHUB_TOKEN or GH_TOKEN, else the github MCP server's Authorization header in
// ~/.claude.json. It is read into memory only and never written anywhere.
async function readToken($: EngineInterface): Promise<string | null> {
  if (token) return token
  // A token in the environment wins: GITHUB_TOKEN or GH_TOKEN, as gh reads them.
  const fromEnv =
    (await $.env.get('GITHUB_TOKEN').catch(() => undefined))?.trim() ||
    (await $.env.get('GH_TOKEN').catch(() => undefined))?.trim()
  if (fromEnv) {
    token = fromEnv
    return token
  }
  try {
    const text = String(await $.fs.read(`${home}/.claude.json`))
    let auth = ''
    try {
      auth = String(JSON.parse(text)?.mcpServers?.github?.headers?.Authorization ?? '')
    } catch {
      // Not JSON right now (being rewritten): fall back to a search below.
    }
    const m = /github_pat_[A-Za-z0-9_]{20,}|ghp_[A-Za-z0-9]{20,}/.exec(auth || text)
    token = m ? m[0] : null
  } catch {
    token = null
  }
  return token
}

// Never let a token or an auth header reach the log.
const redact = (s: string) => s.replace(/github_pat_\w+|gh[pousr]_\w+|(bearer|basic|token)\s+\S+/gi, '[hidden]').replace(/\/\/[^\s/@]+@/g, '//[hidden]@')

type GhResult = { status: number; data: any | null }

// Until this clock time GitHub's rate limit is spent: no requests, one problem line.
let rateUntil = 0
const FETCH_TIMEOUT_MS = 20_000

// One GitHub GET: its status with the data, never a throw. The status travels with the
// answer (no shared variable): poll and refresh run at once and would mix them up.
// quiet: a 403 or 404 here (no access to checks, a PR gone) is not worth a red line.
async function ghr($: EngineInterface, path: string, quiet = false): Promise<GhResult> {
  const t = await readToken($)
  if (!t) {
    await setProblem($, 'No GitHub token: set GITHUB_TOKEN, or connect the github MCP server with a token')
    return { status: 0, data: null }
  }
  const now = await $.clock.now()
  if (now < rateUntil) return { status: 429, data: null }
  let res: Awaited<ReturnType<EngineInterface['http']['fetch']>> | null
  try {
    // A hung request must not freeze polling for good.
    res = await Promise.race([
      $.http.fetch(`${API}${path}`, {
        headers: {
          Authorization: `Bearer ${t}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'gh-desk-mod',
        },
      }),
      $.clock.sleep(FETCH_TIMEOUT_MS).then(() => null),
    ])
  } catch (err) {
    await log($, `GET ${path}: ${redact(String(err))}`)
    return { status: 0, data: null }
  }
  if (!res) {
    await log($, `GET ${path}: timeout`)
    return { status: 0, data: null }
  }
  const status = res.status
  if (status === 401) {
    token = null
    // A new token may read PRs: ask again.
    pullsForbidden.clear()
    await setProblem($, 'GitHub rejected the token (401)')
    return { status, data: null }
  }
  // A secondary rate limit is a 403 with retry-after: a pause, not a missing permission.
  if (status === 429 || (status === 403 && (res.headers['x-ratelimit-remaining'] === '0' || res.headers['retry-after']))) {
    const reset = Number(res.headers['x-ratelimit-reset'] ?? 0) * 1000
    const retry = Number(res.headers['retry-after'] ?? 0) * 1000
    rateUntil = Math.max(reset, now + (retry || 60_000))
    const at = new Date(rateUntil)
    await setProblem($, `GitHub rate limit reached, resuming at ${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`)
    return { status: 429, data: null }
  }
  if (!res.ok) {
    await log($, `GET ${path}: ${status}`)
    if (status === 404 && !quiet) await setProblem($, `No access to ${path.split('/').slice(2, 4).join('/')} (404)`)
    return { status, data: null }
  }
  let data: any
  try {
    data = JSON.parse(res.text)
  } catch {
    await log($, `GET ${path}: not JSON`)
    return { status: 0, data: null }
  }
  if (!quiet) await setProblem($, null)
  return { status, data }
}

async function gh($: EngineInterface, path: string, quiet = false): Promise<any | null> {
  return (await ghr($, path, quiet)).data
}

// --- Commits and pull requests -------------------------------------------------------

const commitDetails = new Map<string, { files: number; additions: number; deletions: number; names: string[]; fileList: GhFile[] }>()
// Files a card lists before "N more files"; GitHub sends up to 300, the pane keeps 50.
const SHOW_FILES = 3
const KEEP_FILES = 50
const pullFiles = new Map<string, number>()
// Repository → when GitHub said 403 to its PRs: asked again after PULLS_RETRY_MS (the token may be fixed).
const pullsForbidden = new Map<string, number>()
const PULLS_RETRY_MS = 10 * 60_000
const pullChecks = new Map<string, GhPull['checks']>()
const defaultBranch = new Map<string, string>()
// The branch this chat last pushed to, per repository: its commits are the ones to show,
// even when it is not the default branch.
const pushedBranch = new Map<string, string>()
// "owner/name@branch": the newest commit the last refresh saw there.
const branchHead = new Map<string, string>()

async function loadRepo($: EngineInterface, repo: string): Promise<GhRepoInfo | null> {
  let main = defaultBranch.get(repo)
  if (!main) {
    const { status, data: info } = await ghr($, `/repos/${repo}`, true)
    if (!info) {
      // No such repository for this token (a misheard name): stop following it.
      if (status === 404) await forget($, repo)
      return null
    }
    main = String(info.default_branch ?? 'main')
    defaultBranch.set(repo, main)
  }
  let branch = pushedBranch.get(repo) ?? main
  const url = (b: string) => `/repos/${repo}/commits?sha=${encodeURIComponent(b)}&per_page=${KEEP_COMMITS}`
  let lr = await ghr($, url(branch), true)
  // The pushed branch is gone (merged and deleted): back to the default branch.
  if ((lr.status === 404 || lr.status === 422) && branch !== main) {
    pushedBranch.delete(repo)
    branch = main
    lr = await ghr($, url(main), true)
  }
  // The default branch was renamed: look it up again next time.
  if (lr.status === 404 || lr.status === 422) defaultBranch.delete(repo)
  // A failed call (rate limit, timeout, 5xx) keeps what the pane already shows; 409 is an empty repository.
  if (!lr.data && ![404, 409, 422].includes(lr.status)) return null
  if (lr.data) await setProblem($, null)
  const list = lr.data
  // A new head on a followed branch since the last refresh: a push this chat did not see
  // (another chat, a terminal, the web). Its runs started within the last refresh or so.
  const head = Array.isArray(list) && list[0] ? String(list[0].sha ?? '') : ''
  const headKey = `${repo}@${branch}`
  const before = branchHead.get(headKey)
  if (head) branchHead.set(headKey, head)
  if (head && before && before !== head && !watches.has(repo)) {
    const at = (await $.clock.now()) - INFO_MS - SLACK_MS
    $.clock.after(0, () => {
      void watch($, repo, 'new commit', null, at).catch(err => log($, `watch: ${String(err)}`))
    })
  }
  const commits: GhCommit[] = []
  // Only commits made since this chat began: what the person is doing now.
  const fresh = (Array.isArray(list) ? list : []).filter(
    c => (ms(c.commit?.committer?.date) || ms(c.commit?.author?.date)) >= sessionSince - SLACK_MS,
  )
  for (const c of fresh) {
    const sha = String(c.sha ?? '')
    let d = commitDetails.get(sha)
    if (!d) {
      const full = await gh($, `/repos/${repo}/commits/${sha}`, true)
      if (full) {
        const files: any[] = Array.isArray(full.files) ? full.files : []
        d = {
          files: files.length,
          additions: Number(full.stats?.additions ?? 0),
          deletions: Number(full.stats?.deletions ?? 0),
          names: files.slice(0, 4).map(f => String(f.filename ?? '')),
          fileList: files.slice(0, KEEP_FILES).map(f => ({
            name: String(f.filename ?? ''),
            status: String(f.status ?? 'modified'),
            additions: Number(f.additions ?? 0),
            deletions: Number(f.deletions ?? 0),
          })),
        }
        commitDetails.set(sha, d)
      }
    }
    commits.push({
      sha: sha.slice(0, 7),
      title: String(c.commit?.message ?? '').split('\n')[0]!,
      author: String(c.commit?.author?.name ?? c.author?.login ?? ''),
      // The committer date, as the filter above: a rebased or cherry-picked commit is new.
      at: ms(c.commit?.committer?.date) || ms(c.commit?.author?.date),
      url: String(c.html_url ?? ''),
      files: d?.files ?? -1,
      additions: d?.additions ?? 0,
      deletions: d?.deletions ?? 0,
      names: d?.names ?? [],
      fileList: d?.fileList ?? [],
    })
  }
  // A 403 here means the token lacks Pull requests: read; ask again only after a reload.
  const deniedAt = pullsForbidden.get(repo)
  const askPulls = deniedAt === undefined || (await $.clock.now()) - deniedAt > PULLS_RETRY_MS
  const pr = askPulls ? await ghr($, `/repos/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=${KEEP_PULLS}`, true) : { status: 403, data: null }
  if (askPulls && pr.status === 403) pullsForbidden.set(repo, await $.clock.now())
  else if (pr.data) pullsForbidden.delete(repo)
  // A failed call (rate limit, timeout, 5xx) keeps what the pane already shows.
  if (!pr.data && pr.status !== 403) return null
  const pullsRaw = pr.data
  const pulls: GhPull[] = []
  // This chat only: PRs opened or updated since it began.
  const freshPulls = (Array.isArray(pullsRaw) ? pullsRaw : []).filter(p => ms(p.updated_at) >= sessionSince - SLACK_MS)
  for (const p of freshPulls) {
    const number = Number(p.number)
    const headSha = String(p.head?.sha ?? '')
    const key = `${repo}#${number}@${headSha}`
    let files = pullFiles.get(key)
    if (files === undefined) {
      const full = await gh($, `/repos/${repo}/pulls/${number}`, true)
      if (full) {
        files = Number(full.changed_files ?? 0)
        pullFiles.set(key, files)
      }
    }
    // Actions runs of the PR's head commit: the token may read Actions but not Checks.
    // A settled result for a head commit does not change: asked once.
    let checks: GhPull['checks'] = pullChecks.get(key) ?? 'none'
    if (!pullChecks.has(key) && headSha) {
      const ar = await gh($, `/repos/${repo}/actions/runs?head_sha=${headSha}&per_page=20`, true)
      const items: any[] = Array.isArray(ar?.workflow_runs) ? ar.workflow_runs : []
      if (items.length) {
        if (items.some(x => x.status !== 'completed')) checks = 'running'
        else if (items.some(x => ['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure'].includes(String(x.conclusion)))) checks = 'fail'
        else checks = 'ok'
      }
      // "No runs" right after a PR opens may only mean GitHub has not started them yet.
      if (ar && checks !== 'running' && (items.length || (await $.clock.now()) - ms(p.updated_at) > 120_000)) pullChecks.set(key, checks)
    }
    pulls.push({
      number,
      title: String(p.title ?? ''),
      head: String(p.head?.ref ?? ''),
      base: String(p.base?.ref ?? ''),
      at: ms(p.created_at),
      url: String(p.html_url ?? ''),
      files: files ?? -1,
      checks,
    })
  }
  return { repo, branch, commits, pulls, pullsDenied: pr.status === 403, fetchedAt: await $.clock.now() }
}

// Repositories asked for while a refresh runs: done right after it, not dropped.
const pendingRefresh = new Set<string>()

async function refreshRepos($: EngineInterface, only?: string) {
  for (const repo of only ? [only] : known) pendingRefresh.add(repo)
  if (refreshing) return
  refreshing = true
  try {
    // Another chat's repositories came back from the store: load them.
    if (await sessionChanged($)) for (const r of known) pendingRefresh.add(r)
    while (pendingRefresh.size) {
      const repo = [...pendingRefresh][0]!
      pendingRefresh.delete(repo)
      if (!known.includes(repo)) continue
      const info = await loadRepo($, repo).catch(err => {
        void log($, `repo ${repo}: ${String(err)}`)
        return null
      })
      // "Hide" while GitHub answered: do not bring the block back.
      if (!info || !known.includes(repo)) continue
      const { value: cur = [] } = await $.state.get(REPOS)
      const next = [info, ...cur.filter(r => r.repo !== repo && known.includes(r.repo))]
      next.sort((a, b) => known.indexOf(a.repo) - known.indexOf(b.repo))
      await $.state.set(REPOS, next)
      // "3 min ago" counts from this clock, which only ticks while a run is live.
      await $.state.set(CLOCK, { now: await $.clock.now() })
    }
  } finally {
    refreshing = false
  }
}

// Newest first, at most KEEP_RUNS_PER_REPO a repository.
function trimRuns() {
  const count = new Map<string, number>()
  runs = runs
    .sort((a, b) => b.startedAt - a.startedAt)
    .filter(r => {
      const n = (count.get(r.repo) ?? 0) + 1
      count.set(r.repo, n)
      return n <= KEEP_RUNS_PER_REPO || isLive(r.status)
    })
}

function syncInfoTimer($: EngineInterface) {
  if (known.length) {
    infoTimer ??= $.clock.every(INFO_MS, () => {
      void refreshRepos($).catch(err => log($, `refresh: ${String(err)}`))
    })
  } else {
    infoTimer?.cancel()
    infoTimer = null
  }
}

async function follow($: EngineInterface, repo: string) {
  if (!known.includes(repo)) {
    known = [repo, ...known]
    await saveKnown($)
  }
  syncInfoTimer($)
  void refreshRepos($, repo).catch(err => log($, `refresh: ${String(err)}`))
}

function ago(now: number, at: number) {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return 'just now'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.floor(h / 24)
  return d === 1 ? 'yesterday' : `${d} days ago`
}

// 1 file, 2 files.
function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`
}

const filesWord = (n: number) => plural(n, 'file', 'files')

async function setProblem($: EngineInterface, text: string | null) {
  const { value } = await $.state.get(PROBLEM)
  if ((value ?? null) !== text) await $.state.set(PROBLEM, text)
}

const ms = (s: unknown) => (typeof s === 'string' ? Date.parse(s) || 0 : 0)
const isLive = (status: string) => status !== 'completed'

const stepOf = (s: any): GhStep => ({
  name: String(s.name ?? ''),
  status: String(s.status ?? ''),
  conclusion: s.conclusion ?? null,
  startedAt: ms(s.started_at),
  endedAt: ms(s.completed_at),
})

const jobOf = (j: any): GhJob => ({
  id: Number(j.id),
  name: String(j.name ?? ''),
  status: String(j.status ?? ''),
  conclusion: j.conclusion ?? null,
  startedAt: ms(j.started_at),
  endedAt: ms(j.completed_at),
  steps: Array.isArray(j.steps) ? j.steps.map(stepOf) : [],
})

const runOf = (r: any, repo: string, old?: GhRun): GhRun => ({
  id: Number(r.id),
  repo,
  name: String(r.name ?? r.display_title ?? 'workflow'),
  event: String(r.event ?? ''),
  branch: String(r.head_branch ?? ''),
  sha: String(r.head_sha ?? '').slice(0, 7),
  title: String(r.display_title ?? r.head_commit?.message ?? '').split('\n')[0]!,
  status: String(r.status ?? ''),
  conclusion: r.conclusion ?? null,
  url: String(r.html_url ?? ''),
  startedAt: ms(r.run_started_at) || ms(r.created_at),
  endedAt: r.status === 'completed' ? ms(r.updated_at) : 0,
  jobs: old?.jobs ?? [],
})

async function publish($: EngineInterface) {
  await $.state.set(RUNS, runs)
  // Only repositories still waiting for their first run: the pane and band say "waiting for a run" for these.
  await $.state.set(WATCHING, [...watches].filter(([, w]) => !w.found).map(([repo]) => repo))
  await $.state.set(CLOCK, { now: await $.clock.now() })
  syncTimers($)
}

function anyLive() {
  return runs.some(r => isLive(r.status))
}

function syncTimers($: EngineInterface) {
  if (watches.size || anyLive()) {
    poller ??= $.clock.every(POLL_MS, () => {
      void poll($).catch(err => log($, `poll: ${String(err)}`))
    })
    ticker ??= $.clock.every(TICK_MS, async () => {
      await $.state.set(CLOCK, { now: await $.clock.now() }).catch(() => undefined)
    })
  } else {
    poller?.cancel()
    ticker?.cancel()
    poller = null
    ticker = null
  }
}

function finishText(r: GhRun) {
  const time = clockTime(r.endedAt - r.startedAt)
  const who = `${short(r.repo)} · ${r.name}`
  if (r.conclusion === 'success') return `✓ ${who}: done in ${time}`
  if (r.conclusion === 'cancelled') return `■ ${who}: cancelled`
  const failed = r.jobs.flatMap(j => j.steps).find(s => s.conclusion === 'failure')
  return `✗ ${who}: failed${failed ? ` at step "${failed.name}"` : ''}`
}

async function poll($: EngineInterface) {
  if (polling) return
  polling = true
  try {
    if (await sessionChanged($)) return
    const repos = new Set([...watches.keys(), ...runs.filter(r => isLive(r.status)).map(r => r.repo)])
    for (const repo of repos) {
      try {
        await pollRepo($, repo)
      } catch (err) {
        // One repository's trouble must not stall the others.
        await log($, `poll ${repo}: ${String(err)}`)
      }
    }
    trimRuns()
    await publish($)
  } finally {
    polling = false
  }
}

async function pollRepo($: EngineInterface, repo: string) {
  const now = await $.clock.now()
  // 30: one push can start more than ten workflows.
  const { status, data } = await ghr($, `/repos/${repo}/actions/runs?per_page=30`, true)
  if (!data) {
    if (status === 404) {
      await forget($, repo)
      try {
        $.ui.toast(`Repository ${repo} not found on GitHub (or the token cannot read it)`)
      } catch {
        // The toast is only a hint.
      }
      return
    }
    if (status === 403) await setProblem($, `No access to Actions of ${repo} (403): the token needs Actions (read)`)
    // A failed poll (no token, 401, 403, 5xx, timeout) must still end the watch, or it polls
    // forever and the band waits for good. A rate limit keeps it open until the limit lifts.
    const w0 = watches.get(repo)
    if (w0) {
      if (status === 429) w0.until = Math.max(w0.until, rateUntil + POLL_MS * 3)
      else if (now > w0.until && !runs.some(x => x.repo === repo && isLive(x.status))) watches.delete(repo)
    }
    return
  }
  const list: any[] = Array.isArray(data.workflow_runs) ? data.workflow_runs : []
  const listed = new Set<number>()
  for (const r of list) {
    const id = Number(r.id)
    listed.add(id)
    // "Hide" while this poll waited on GitHub: leave the repository alone.
    const w = watches.get(repo)
    if (!w && !runs.some(x => x.repo === repo && isLive(x.status))) return
    const old = runs.find(x => x.id === id)
    // A re-run keeps its id and created_at and gets a new run_started_at.
    const started = Math.max(ms(r.created_at), ms(r.run_started_at))
    const isRerun = old !== undefined && !isLive(old.status) && r.status !== 'completed' && started > old.startedAt
    const isNew = !old && !seen.has(id) && w !== undefined && started >= w.since - SLACK_MS
    if (!old && !isNew) continue
    if (old && !isLive(old.status) && !isRerun) continue
    const wasLive = old && !isRerun ? isLive(old.status) : true
    const run = runOf(r, repo, isRerun ? undefined : old)
    await updateJobs($, run)
    seen.add(id)
    if (old) runs = runs.map(x => (x.id === id ? run : x))
    else runs = [run, ...runs]
    if (!old || isRerun) {
      await log($, `run ${repo} ${run.name} #${id}${isRerun ? ' (re-run)' : ''}`)
      if (w) w.found = true
      // A new run showed up: show it, as Helper Desk shows a new subagent.
      openPane($)
    }
    if (wasLive && !isLive(run.status)) finished($, run, now)
    // A run of this repo is live: keep the watch open past its grace time.
    if (w && isLive(run.status)) w.until = Math.max(w.until, now + POLL_MS * 3)
  }
  // Live runs pushed out of the latest ten (or deleted): ask for each by id.
  for (const old of runs.filter(x => x.repo === repo && isLive(x.status) && !listed.has(x.id))) {
    const one = await ghr($, `/repos/${repo}/actions/runs/${old.id}`, true)
    if (one.status === 404) {
      runs = runs.filter(x => x.id !== old.id)
      continue
    }
    if (!one.data) continue
    const run = runOf(one.data, repo, old)
    await updateJobs($, run)
    runs = runs.map(x => (x.id === old.id ? run : x))
    if (!isLive(run.status)) finished($, run, now)
  }
  const w = watches.get(repo)
  if (w && now > w.until && !runs.some(x => x.repo === repo && isLive(x.status))) watches.delete(repo)
}

async function updateJobs($: EngineInterface, run: GhRun) {
  const jobs = await gh($, `/repos/${run.repo}/actions/runs/${run.id}/jobs?per_page=50`, true)
  if (jobs && Array.isArray(jobs.jobs)) run.jobs = jobs.jobs.map(jobOf)
}

function finished($: EngineInterface, run: GhRun, now: number) {
  if (!run.endedAt) run.endedAt = now
  try {
    $.ui.toast(finishText(run))
  } catch {
    // The toast is only a hint.
  }
  // A finished run often means new commits or a PR's checks changed.
  void refreshRepos($, run.repo).catch(err => log($, `refresh: ${String(err)}`))
}

// Run ids this chat has shown: one trimmed off the list is not taken for a new run.
const seen = new Set<number>()

// Shapes saved by older versions may lack a field: draw them with it filled in.
const normRuns = (list: GhRun[]) => list.map(r => ({ ...r, jobs: (r.jobs ?? []).map(j => ({ ...j, steps: j.steps ?? [] })) }))
const normInfos = (list: GhRepoInfo[]) =>
  list.map(i => ({
    ...i,
    commits: (i.commits ?? []).map(c => ({ ...c, names: c.names ?? [], fileList: c.fileList ?? [] })),
    pulls: i.pulls ?? [],
    pullsDenied: i.pullsDenied ?? false,
  }))

// What session.start brings back after /reload-plugins: this chat's runs, repositories and
// start time. Shapes saved by older versions are filled in, so a render never meets a hole.
async function restore($: EngineInterface) {
  const { value: saved = [] } = await $.state.get(RUNS)
  runs = saved.map(r => ({ ...r, jobs: (r.jobs ?? []).map(j => ({ ...j, steps: j.steps ?? [] })) }))
  // This chat only: its repositories and its start time live in $.store under its own
  // session id, so they outlive /reload-plugins but never show up in another chat.
  // Repositories an event before session.start already followed in this chat. The global
  // KNOWN state is not read: it may hold another chat's repositories.
  const early = sessionKey ? [] : known
  // No session id: nothing is saved, rather than one "s:none" entry shared by every chat.
  const sid = await $.session.id().catch(() => '')
  sessionKey = sid ? `s:${sid}` : ''
  const now = await $.clock.now()
  const raw = sessionKey ? ((await $.store.get(sessionKey).catch(() => undefined)) as StoredChat | undefined) : undefined
  sessionSince = validSince(raw?.since, now)
  await $.state.set(SINCE, sessionSince)
  known = [...new Set([...early, ...storedKnownOf(raw)])]
  // Runs from before this chat (0.4.2 loaded a repository's history): drop them.
  runs = runs.filter(r => known.includes(r.repo) && (r.startedAt >= sessionSince - SLACK_MS || isLive(r.status)))
  runs.forEach(r => seen.add(r.id))
  const { value: infos = [] } = await $.state.get(REPOS)
  await $.state.set(
    REPOS,
    infos
      .filter(i => known.includes(i.repo))
      .map(i => ({ ...i, commits: (i.commits ?? []).map(c => ({ ...c, names: c.names ?? [], fileList: c.fileList ?? [] })), pulls: i.pulls ?? [], pullsDenied: i.pullsDenied ?? false })),
  )
  await saveKnown($)
  await pruneStore($, now)
  // A problem from before a reload may be fixed; the next request says again.
  await setProblem($, null)
  syncInfoTimer($)
  if (known.length) void refreshRepos($).catch(err => log($, `refresh: ${String(err)}`))
}

let login: string | null = null

// "app", "someone/app" (a misheard owner), a URL: the repository GitHub knows,
// trying the token owner's account when the given owner has no such repository.
async function resolveRepo($: EngineInterface, input: string): Promise<string | null> {
  const text = input.trim().replace(/\/+$/, '').replace(/\.git$/, '')
  const named = REPO_RE.test(text) ? text : repoInText(text)
  const name = named ? named.split('/')[1]! : /^[\w.-]+$/.test(text) ? text : null
  if (!name) return null
  if (named) {
    const hit = await gh($, `/repos/${named}`, true)
    if (hit?.full_name) return String(hit.full_name)
  }
  if (!login) {
    const me = await gh($, '/user', true)
    login = me?.login ? String(me.login) : null
  }
  if (!login) return null
  const mine = await gh($, `/repos/${login}/${name}`, true)
  return mine?.full_name ? String(mine.full_name) : null
}

async function forget($: EngineInterface, repo: string) {
  known = known.filter(r => r !== repo)
  watches.delete(repo)
  runs = runs.filter(r => r.repo !== repo)
  await saveKnown($)
  const { value: cur = [] } = await $.state.get(REPOS)
  await $.state.set(REPOS, cur.filter(r => r.repo !== repo))
  await publish($)
  syncInfoTimer($)
}

// since: when the push happened, for one noticed a little later (a git reflog line, a new
// commit on the next refresh); a run created after it counts. Now when left out.
async function watch($: EngineInterface, given: string, why: string, branch?: string | null, since?: number) {
  await sessionChanged($)
  // "Owner/App" from a remote and "owner/app" from GitHub: one block.
  const repo = known.find(k => k.toLowerCase() === given.toLowerCase()) ?? given
  // A branch: show its commits. '': back to the default branch. null/undefined: keep.
  if (branch) pushedBranch.set(repo, branch)
  else if (branch === '') pushedBranch.delete(repo)
  const now = await $.clock.now()
  const start = since && since < now ? Math.max(since, now - LATE_MS) : now
  const w = watches.get(repo)
  watches.set(repo, { since: w ? Math.min(w.since, start) : start, until: now + GRACE_MS })
  await log($, `watch ${repo} (${why})`)
  await follow($, repo)
  // Like Helper Desk: every push or workflow start brings the pane up, even after it was closed.
  openPane($)
  await publish($)
  // A first look in a few seconds: GitHub needs a moment to create the run.
  $.clock.after(3000, () => {
    void poll($).catch(err => log($, `poll: ${String(err)}`))
  })
}

// --- Reading a command -------------------------------------------------------------

const REPO_RE = /^[\w.-]+\/[\w.-]+$/

const unquote = (s: string) => s.replace(/^["']|["']$/g, '')

// Git Bash spells C:\x as /c/x (and /cygdrive/c/x); ~ is the home folder.
const winPath = (p: string) =>
  unquote(p)
    .replace(/^~(?=[\\/]|$)/, home)
    .replace(/^\/(?:cygdrive\/)?([a-zA-Z])(?=\/|$)/, (_, d: string) => `${d.toUpperCase()}:`)

function repoInText(text: string): string | null {
  // The API form first: api.github.com/repos/owner/name would read as owner "repos".
  const m =
    // `gh api repos/owner/name/...` has no leading slash.
    /(?:^|[\s"'/])repos\/([\w.-]+\/[\w.-]+?)\/(?:actions|dispatches)/.exec(text) ??
    /(?:^|\s)(?:-R|--repo)[\s=]+["']?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?(?=["'`\s]|$)/.exec(text) ??
    // An ssh alias (github.com-work:o/r) and a port (github.com:443/o/r) still name o/r.
    /(?<!api\.)(?<![\w-])github\.com(?:-[\w-]+|:\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?(?=[/\s"'`]|$)/.exec(text)
  return m ? m[1]! : null
}

// git push names the remote it reached: "To https://github.com/owner/name.git" (or git@github.com:owner/name).
// This is the surest answer: it holds when the command has no cd and the chat's root is not the repository.
function repoOfPushOutput(result: unknown): string | null {
  if (result === undefined || result === null) return null
  const text = typeof result === 'string' ? result : JSON.stringify(result)
  const m = /(?:^|[\s"']|\\[nr])To\s+(?:https?:\/\/(?:[^@\s/]+@)?|ssh:\/\/git@|git@)?github\.com(?:-[\w-]+|:\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?(?=\s|\\[nr]|["'`]|$)/.exec(text)
  return m ? m[1]! : null
}

// A tool result as plain text with real line breaks (a JSON result spells them \n).
function outputText(result: unknown): string {
  if (result === undefined || result === null) return ''
  // A shell result { stdout, stderr, ... }: its two streams, not the JSON around them.
  const r = result as { stdout?: unknown; stderr?: unknown }
  if (typeof result === 'object' && (typeof r.stdout === 'string' || typeof r.stderr === 'string')) {
    return `${String(r.stdout ?? '')}\n${String(r.stderr ?? '')}`.replace(/\r/g, '')
  }
  return (typeof result === 'string' ? result : JSON.stringify(result)).replace(/\\r/g, '').replace(/\\n/g, '\n').replace(/\r/g, '')
}

// The branch a git push updated: "   abc..def  main -> main" or " * [new branch]  x -> x".
// Tags, deleted and rejected refs are not a branch to show.
function branchOfPushOutput(result: unknown): string | null {
  const text = outputText(result)
  for (const line of text.split('\n')) {
    if (/\[(?:new tag|deleted|rejected|remote rejected|up to date)\]/.test(line)) continue
    const m = /^\s*[ +*!=-]?\s*(?:\[[^\]]+\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})\s+\S+\s+->\s+([^\s"]+)/.exec(line)
    if (m) return m[1]!.replace(/[',}\\]+$/, '').replace(/^refs\/heads\//, '')
  }
  return null
}

// The command with every quoted span turned into Q's of the same length: "git push"
// inside a message or an echo is not a push, and a quoted path stays one token whose
// place still matches the original text.
const masked = (cmd: string) => cmd.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, q => 'Q'.repeat(q.length))

// git at the start of a command (after ; && || | ( { or a PowerShell &), after env/time
// and VAR=value prefixes (GIT_CONFIG_COUNT=1 ... git push), then its global options, then push.
const PUSH_RE =
  /(?:^|[;&|\n({])\s*(?:&\s*)?(?:(?:env|time|command|then|do)\s+)*(?:[A-Za-z_]\w*=\S*\s+)*(?:\S*[\\/])?git(?:\.exe)?(?:\s+(?:-C\s+\S+|-c\s+\S+|--(?:git-dir|work-tree|namespace)\s+\S+|--\S+))*\s+push\b/

function pushAt(cmd: string): number {
  const m = PUSH_RE.exec(masked(cmd))
  return m ? m.index + m[0].length : -1
}

function isDispatch(cmd: string) {
  // URLs sit in quotes, so this one reads the command as written.
  return /\/actions\/workflows\/[^/\s]+\/dispatches|\/actions\/runs\/\d+\/(?:rerun|rerun-failed-jobs)|\/repos\/[\w.-]+\/[\w.-]+\/dispatches|\bgh(?:\.exe)?\s+workflow\s+run\b|\bgh(?:\.exe)?\s+run\s+rerun\b/.test(cmd)
}

// The folder of the push: the last `git -C <dir>` or `cd <dir>` before it.
function dirOf(cmd: string, upto: number): string | null {
  const text = masked(cmd).slice(0, upto < 0 ? cmd.length : upto)
  const re = /\bgit(?:\.exe)?\s+-C\s+(\S+)|(?:^|[;&|\n(])\s*(?:cd(?:\s+\/d)?|Set-Location|Push-Location|sl|pushd)\s+(?:-Path\s+|-LiteralPath\s+)?([^\s;&|)]+)/gi
  let last: { start: number; length: number } | null = null
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const g = m[1] ?? m[2]!
    last = { start: m.index + m[0].length - g.length, length: g.length }
  }
  if (!last) return null
  const raw = cmd.slice(last.start, last.start + last.length)
  // A variable ($p, $PSScriptRoot) cannot be read from here.
  if (/^\$/.test(raw)) return null
  return winPath(raw)
}

async function repoOfDir($: EngineInterface, dir: string | null): Promise<string | null> {
  let cwd = dir ?? ''
  if (!cwd || !/^([A-Za-z]:|\/)/.test(cwd)) {
    const root = await $.session.root().catch(() => '')
    cwd = cwd ? `${root}/${cwd}` : root
  }
  if (!cwd) return null
  const out = await $.process.run(['git', '-C', cwd, 'remote', 'get-url', 'origin']).catch(() => null)
  if (!out || out.exitCode !== 0) return null
  return repoInText(String(out.stdout).trim())
}

// Push output from anything (a script, a wrapper, a quoted git.exe): a GitHub "To" line and
// a ref it updated. The command text need not say git push.
const PUSHED_REF_RE = /(?:^|\n)\s*[ +*!=-]?\s*(?:\[new (?:branch|tag|reference)\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})\s+\S+\s+->\s+\S+/
const looksPushed = (result: unknown) => repoOfPushOutput(result) !== null && PUSHED_REF_RE.test(outputText(result))

// --- Pushes git itself recorded ----------------------------------------------------
// After a push to a named remote git appends "update by push" to
// <common dir>/logs/refs/remotes/<remote>/<branch>, however the push was started: a script
// that hides its output, -q, a worktree, a background task. The mod looks there after each
// shell command, at the end of a turn and every REFS_MS, with file reads only.

type RefLog = { size: number; mtimeMs: number }
type GitDir = { path: string; since: number; logs: Map<string, RefLog> }
// By common dir, lower case: C:/x and c:/x are one repository.
const gitDirs = new Map<string, GitDir>()
// A folder and the common dir of the repository holding it ('' when none).
const dirRepo = new Map<string, string>()
const MAX_GIT_DIRS = 40
const REFS_MS = 15_000
let refsTimer: { cancel: () => void } | null = null
let checkingRefs = false

const slashed = (p: string) => p.replace(/\\/g, '/').replace(/(?<=.)\/+$/, '')
const isAbs = (p: string) => /^(?:[A-Za-z]:|\/)/.test(p)
function normPath(p: string) {
  const out: string[] = []
  for (const part of slashed(p).split('/')) {
    if (part === '..' && out.length > 1) out.pop()
    else if (part !== '.') out.push(part)
  }
  return out.join('/')
}

// The common dir of the repository that holds `dir`: its .git folder, or for a worktree the
// folder its .git file points at (gitdir: <repo>/.git/worktrees/x, then that one's commondir).
async function commonDirOf($: EngineInterface, dir: string): Promise<string> {
  const walked: string[] = []
  let found = ''
  for (let d = normPath(dir); d; ) {
    const hit = dirRepo.get(d.toLowerCase())
    if (hit !== undefined) {
      found = hit
      break
    }
    walked.push(d.toLowerCase())
    const dotgit = `${d}/.git`
    const st = await $.fs.stat(dotgit).catch(() => null)
    if (st?.kind === 'dir') {
      found = dotgit
      break
    }
    if (st?.kind === 'file') {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(String(await $.fs.read(dotgit).catch(() => '')))
      if (m) {
        const gd = isAbs(m[1]!) ? normPath(m[1]!) : normPath(`${d}/${m[1]}`)
        const cd = String(await $.fs.read(`${gd}/commondir`).catch(() => '')).trim()
        found = cd ? (isAbs(cd) ? normPath(cd) : normPath(`${gd}/${cd}`)) : gd
      }
      break
    }
    const up = d.replace(/\/[^/]*$/, '')
    if (!up || up === d) break
    d = up
  }
  for (const w of walked) dirRepo.set(w, found)
  return found
}

async function refLogs($: EngineInterface, common: string): Promise<Map<string, RefLog>> {
  const out = new Map<string, RefLog>()
  const walk = async (dir: string, depth: number) => {
    for (const f of await $.fs.list(dir).catch(() => [])) {
      const p = `${dir}/${f.name}`
      if (f.kind === 'dir' && depth < 8) await walk(p, depth + 1)
      else if (f.kind === 'file') out.set(p, { size: f.size, mtimeMs: f.mtimeMs })
    }
  }
  await walk(`${common}/logs/refs/remotes`, 0)
  return out
}

// Starts looking at the repository holding `dir`. What its reflogs hold now is old news,
// except lines from `since` on (the call that showed this folder may itself have pushed).
async function addRepoDir($: EngineInterface, dir: string | null | undefined, since?: number) {
  if (!dir) return
  let path = winPath(dir.trim())
  if (!path) return
  if (!isAbs(path)) {
    const root = await $.session.root().catch(() => '')
    if (!root) return
    path = `${root}/${path}`
  }
  const common = await commonDirOf($, path).catch(() => '')
  const key = common.toLowerCase()
  if (!common || gitDirs.has(key) || gitDirs.size >= MAX_GIT_DIRS) return
  const now = await $.clock.now()
  const entry: GitDir = { path: common, since: since ?? now, logs: new Map() }
  gitDirs.set(key, entry)
  for (const [p, s] of await refLogs($, common)) {
    // Touched since `since`: read again from the start; its lines are filtered by time.
    entry.logs.set(p, since !== undefined && s.mtimeMs >= since - 2000 ? { size: 0, mtimeMs: 0 } : s)
  }
  syncRefsTimer($)
}

function syncRefsTimer($: EngineInterface) {
  if (gitDirs.size) {
    refsTimer ??= $.clock.every(REFS_MS, () => {
      void checkRefs($).catch(err => log($, `refs: ${String(err)}`))
    })
  } else {
    refsTimer?.cancel()
    refsTimer = null
  }
}

// The GitHub repository a remote of this repository points at (pushurl first).
async function remoteRepo($: EngineInterface, common: string, remote: string): Promise<string | null> {
  const text = String(await $.fs.read(`${common}/config`).catch(() => ''))
  let inside = false
  let url: string | null = null
  let pushUrl: string | null = null
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([\w.-]+)(?:\s+"([^"]*)")?\s*\]/.exec(line)
    if (sec) {
      inside = sec[1]!.toLowerCase() === 'remote' && sec[2] === remote
      continue
    }
    if (!inside) continue
    const kv = /^\s*(url|pushurl)\s*=\s*(.+?)\s*$/i.exec(line)
    if (kv && kv[1]!.toLowerCase() === 'pushurl') pushUrl ??= kv[2]!
    else if (kv) url ??= kv[2]!
  }
  const u = pushUrl ?? url
  return u ? repoInText(unquote(u)) : null
}

// Reflog line: "<old> <new> Name <mail> 1764400000 +0400\tupdate by push".
const REFLOG_RE = /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) .*? (\d{9,}) [+-]\d{4}\t(.*)$/

async function checkRefs($: EngineInterface) {
  if (checkingRefs || !gitDirs.size) return
  checkingRefs = true
  try {
    for (const g of gitDirs.values()) {
      const now = await refLogs($, g.path)
      // The newest push per GitHub repository in this look.
      const pushed = new Map<string, { branch: string; at: number }>()
      for (const [p, s] of now) {
        const old = g.logs.get(p)
        if (old && old.size === s.size && old.mtimeMs === s.mtimeMs) continue
        g.logs.set(p, s)
        // A file that shrank was rewritten (reflog expire): read it all, the time filter decides.
        const offset = old && old.size <= s.size ? old.size : 0
        if (s.size <= offset) continue
        const added = String(await $.fs.read(p, { offset, length: Math.min(s.size - offset, 1 << 20) }).catch(() => ''))
        const rel = p.slice(`${g.path}/logs/refs/remotes/`.length)
        const cut = rel.indexOf('/')
        if (cut < 0) continue
        const remote = rel.slice(0, cut)
        const branch = rel.slice(cut + 1)
        for (const line of added.split('\n')) {
          const m = REFLOG_RE.exec(line.replace(/\r$/, ''))
          if (!m || !/^update by push/.test(m[3]!) || /^0+$/.test(m[1]!)) continue
          const at = Number(m[2]) * 1000
          if (at < g.since - 2000) continue
          const repo = await remoteRepo($, g.path, remote)
          if (!repo) continue
          const was = pushed.get(repo)
          if (!was || at >= was.at) pushed.set(repo, { branch, at })
        }
      }
      for (const [repo, { branch, at }] of pushed) await watch($, repo, 'git ref', branch, at)
    }
  } finally {
    checkingRefs = false
  }
}

// The chat's folder and the repositories right under it (C:/work/app in a chat at C:/work).
async function seedRepos($: EngineInterface) {
  const root = await $.session.root().catch(() => '')
  const cwd = await $.session.cwd().catch(() => '')
  for (const d of [root, cwd]) if (d) await addRepoDir($, d)
  if (!root) return
  const kids = await $.fs.list(root).catch(() => [])
  for (const k of kids.slice(0, 200)) {
    if (k.kind === 'dir' && !k.name.startsWith('.')) await addRepoDir($, `${root}/${k.name}`)
  }
}

const short = (repo: string) => repo.split('/')[1] ?? repo

function clockTime(msLeft: number) {
  const s = Math.max(0, Math.round(msLeft / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

const cut = (s: string, n: number) => {
  const chars = Array.from(s)
  return chars.length > n ? `${chars.slice(0, Math.max(1, n - 1)).join('')}…` : s
}

function markOf(status: string, conclusion: string | null) {
  if (isLive(status)) return status === 'in_progress' ? '●' : '○'
  if (conclusion === 'success') return '✓'
  if (conclusion === 'skipped') return '–'
  if (conclusion === 'cancelled') return '■'
  return '✗'
}

// Inside a repository's block: its own colour for what runs, plain text (white or black by
// theme) for what went well, red only for failure.
function tintOf(status: string, conclusion: string | null, hue: string) {
  if (isLive(status)) return hue
  if (conclusion === 'skipped' || conclusion === 'cancelled' || conclusion === 'success') return undefined
  return BAD
}

function colorOf(status: string, conclusion: string | null) {
  if (isLive(status)) return status === 'in_progress' ? LIVE : undefined
  if (conclusion === 'success') return GOOD
  if (conclusion === 'skipped' || conclusion === 'cancelled') return undefined
  return BAD
}

function stepCount(r: GhRun) {
  const steps = r.jobs.flatMap(j => j.steps)
  return { done: steps.filter(s => !isLive(s.status)).length, total: steps.length }
}

// --- Hooks -------------------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    home = homeOf($.plugin.root)
    await $.command
      .register({
        name: 'github',
        description: 'GitHub Desk: live GitHub Actions runs. /github owner/repo starts watching a repository',
        immediate: true,
      })
      .catch(err => log($, `register /github: ${String(err)}`))
    await $.tool
      .register({
        name: 'watch',
        description:
          'Show GitHub Actions runs of a repository live in the GitHub pane. Pushes are noticed by themselves ' +
          '(git push, a script that pushes, GitHub MCP writes). Call it right after you start a workflow some other way: ' +
          'a workflow_dispatch or re-run from a script, curl or the web.',
        inputSchema: {
          type: 'object',
          properties: { repo: { type: 'string', description: 'owner/name, e.g. octocat/hello-world' } },
          required: ['repo'],
        },
        isDeferred: false,
      })
      .catch(err => log($, `register watch tool: ${String(err)}`))
    try {
      await restore($)
    } catch (err) {
      // A half-restored mod still answers; the chat must start either way.
      await log($, `session.start: ${String(err)}`)
    }
    await publish($).catch(() => undefined)
    // In the background: the chat must not wait for a folder scan.
    void seedRepos($).catch(err => log($, `seed: ${String(err)}`))
    return next(e)
  })

  // A push from a background task or a subagent lands between tool calls.
  on('turn.complete', async ($, e, next) => {
    void checkRefs($).catch(err => log($, `refs: ${String(err)}`))
    return next(e)
  })

  on('command.run', { command: 'github' }, async ($, e) => {
    const arg = String((e as { args?: string }).args ?? '').trim()
    const repo = arg ? await resolveRepo($, arg) : null
    if (repo) {
      await setProblem($, null)
      // Only show the repository: nothing was started, so no "waiting for a run".
      await sessionChanged($)
      await log($, `show ${repo} (/github)`)
      await follow($, known.find(k => k.toLowerCase() === repo.toLowerCase()) ?? repo)
      await publish($)
    } else void refreshRepos($).catch(err => log($, `refresh: ${String(err)}`))
    await $.ui.open({ id: PANE, title: TITLE })
    if (arg && !repo) return { text: `No repository "${arg}" found on GitHub. Use owner/name, e.g. octocat/hello-world.` }
    return { text: repo ? `Showing ${repo}.` : 'GitHub pane opened.' }
  })

  on('tool.call', async ($, e, next) => {
    const tool = e.tool as string
    const args = e as unknown as Record<string, unknown>

    if (tool === `mcp__${NAME}__watch`) {
      const raw = String(args.repo ?? '').trim()
      const repo = raw ? await resolveRepo($, raw) : null
      if (!repo) return { result: `GitHub has no repository "${raw}" this token can read. Give it as owner/name.` } as never
      await watch($, repo, 'tool').catch(err => log($, `watch: ${String(err)}`))
      return { result: `Watching ${repo}: its runs show in the GitHub pane.` } as never
    }

    const calledAt = await $.clock.now().catch(() => 0)
    const ran = await next(e)
    try {
      if (ran.deny !== undefined) return ran
      // Folders the chat works in: their repositories' reflogs show pushes made by any means.
      for (const k of ['file_path', 'path', 'notebook_path', 'cwd']) {
        const v = args[k]
        if (typeof v === 'string' && v) void addRepoDir($, v.replace(/[\\/][^\\/]*\.[^\\/.]+$/, '')).catch(() => undefined)
      }
      if (tool === 'Bash' || tool === 'PowerShell') {
        const cmd = String(args.command ?? '')
        const at = pushAt(cmd)
        // A push the command text does not show (python deploy.py, a quoted git.exe, an
        // alias): its output still names the repository and the ref.
        const push = at >= 0 || (ran.isError !== true && looksPushed(ran.result))
        const out = push ? outputText(ran.result) : ''
        const branch = push ? branchOfPushOutput(ran.result) : null
        // A push that updated nothing on GitHub: a dry run, every ref rejected (the exit code
        // hidden by a pipe), "Everything up-to-date", or a remote that is not GitHub.
        const idle =
          push &&
          (/\s(?:-n|--dry-run)\b/.test(masked(cmd)) ||
            (!branch && /error: failed to push|!\s*\[(?:remote )?rejected\]|Everything up-to-date/.test(out)) ||
            (/(?:^|\n)To\s+\S+/.test(out) && !repoOfPushOutput(ran.result)))
        // A rejected push or a failed dispatch started nothing on GitHub.
        if ((push || isDispatch(cmd)) && ran.isError !== true && !idle) {
          const repo =
            (push ? repoOfPushOutput(ran.result) : repoInText(cmd)) ??
            (await repoOfDir($, dirOf(cmd, at))) ??
            repoInText(cmd)
          if (repo) await watch($, repo, push ? (at >= 0 ? 'git push' : 'push output') : 'dispatch', branch)
          else await log($, `no repo for a ${push ? 'push' : 'dispatch'} (${cmd.length} chars)`)
        }
        // A push with no output to read (-q, a script that keeps it, a background task):
        // git's own record of it. A folder seen first in this command counts from its start.
        await addRepoDir($, dirOf(cmd, -1), calledAt || undefined)
        await checkRefs($)
      } else if (/^mcp__github__(push_files|create_or_update_file|delete_file|create_branch|merge_pull_request|create_pull_request|update_pull_request_branch)$/.test(tool) && ran.isError !== true) {
        const owner = String(args.owner ?? '')
        const name = String(args.repo ?? '')
        const what = tool.replace('mcp__github__', '')
        // push_files, create_or_update_file and delete_file name the branch they wrote to;
        // a new PR's runs and commits are on its head ("fork:feature" names a fork's branch).
        const raw = what === 'create_pull_request' ? args.head : args.branch
        let branch: string | null = String(raw ?? '').trim().replace(/^refs\/heads\//, '').replace(/^[^:]+:/, '') || null
        // A merge lands on the base branch: '' drops the branch this chat pushed to before.
        if (what === 'merge_pull_request') branch = ''
        if (owner && name) await watch($, `${owner}/${name}`, what, branch)
      }
    } catch (err) {
      await log($, `tool.call: ${String(err)}`)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link, Progress } = $.ui.resolve(e)
    const { value: rawRuns = [] } = await $.state.get(RUNS)
    const list = normRuns(rawRuns)
    const { value: tick = { now: 0 } } = await $.state.get(CLOCK)
    // The 1 s ticker runs only while a run is live: "3 min ago" must not freeze after.
    const clk = { now: Math.max(tick.now, Date.now()) }
    const { value: watching = [] } = await $.state.get(WATCHING)
    const { value: open = [] } = await $.state.get(OPEN)
    const { value: problem = null } = await $.state.get(PROBLEM)
    const { value: rawInfos = [] } = await $.state.get(REPOS)
    const infos = normInfos(rawInfos)
    const { value: openCommits = [] } = await $.state.get(OPEN_COMMITS)
    const { value: sections = {} } = await $.state.get(SECTIONS)
    const { value: knownList = [] } = await $.state.get(KNOWN)
    const { value: since = 0 } = await $.state.get(SINCE)
    const width = Math.max(30, e.props.bodyColumns)
    // A block's border and padding take 4 columns, a card inside it 4 more.
    const bw = width - 4
    const cw = bw - 4

    // One block per repository: those with a run, a watch or commits, the newest activity first.
    const repos: string[] = []
    for (const r of [...list.filter(x => isLive(x.status)).map(x => x.repo), ...watching, ...knownList, ...list.map(x => x.repo), ...infos.map(x => x.repo)]) {
      if (!repos.includes(r)) repos.push(r)
    }
    const lastAt = (repo: string) =>
      Math.max(0, ...list.filter(x => x.repo === repo).map(x => x.startedAt), ...(infos.find(x => x.repo === repo)?.commits.map(c => c.at) ?? []))
    repos.sort((a, b) => {
      const la = list.some(x => x.repo === a && isLive(x.status)) || watching.includes(a) ? 1 : 0
      const lb = list.some(x => x.repo === b && isLive(x.status)) || watching.includes(b) ? 1 : 0
      return lb - la || lastAt(b) - lastAt(a)
    })
    const hues = huesFor(repos)
    const liveCount = list.filter(x => isLive(x.status)).length

    const toggle = (repo: string, key: keyof SectionView, now: boolean) => async () => {
      const { value: cur = {} } = await $.state.get(SECTIONS)
      // The stored value when there is one: a second click before the redraw flips back.
      const shownNow = cur[repo]?.[key] ?? now
      await $.state.set(SECTIONS, { ...cur, [repo]: { ...(cur[repo] ?? {}), [key]: !shownNow } })
    }

    const stepRow = (s: GhStep, key: string, hue: string) => {
      const t = s.startedAt ? clockTime((s.endedAt || clk.now) - s.startedAt) : ''
      const color = tintOf(s.status, s.conclusion, hue)
      return (
        <Box key={key} flexDirection="row" justifyContent="space-between" width={cw}>
          <Box width={cw - t.length - 1}>
            <Text color={color} dimColor={s.status === 'queued' || s.conclusion === 'skipped'} bold={s.status === 'in_progress'} wrap="truncate-end">
              {cut(`${markOf(s.status, s.conclusion)} ${s.name}`, cw - t.length - 1)}
            </Text>
          </Box>
          <Text dimColor>{t}</Text>
        </Box>
      )
    }

    const runCard = (r: GhRun, hue: string) => {
      const isRunLive = isLive(r.status)
      const isOpen = isRunLive || open.includes(r.id)
      const time = clockTime((isRunLive ? Math.max(clk.now, r.startedAt) : r.endedAt) - r.startedAt)
      const { done: d, total } = stepCount(r)
      const color = tintOf(r.status, r.conclusion, hue)
      const meta = [r.event, r.branch, r.sha].filter(Boolean).join(' · ')
      const failed = r.jobs.flatMap(j => j.steps).find(s => s.conclusion === 'failure')
      const lead = isRunLive
        ? r.status === 'in_progress'
          ? `Step ${Math.min(d + 1, total || 1)} of ${total || '?'}`
          : 'Queued'
        : r.conclusion === 'success'
          ? `Done · ${plural(total, 'step', 'steps')}`
          : r.conclusion === 'cancelled'
            ? 'Cancelled'
            : `Failed${failed ? ` · ${failed.name}` : ''}`
      return (
        <Box key={`run-${r.id}`} flexDirection="column" width={bw} marginBottom={1} borderStyle="round" borderColor={hue} paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between" width={cw}>
            <Box width={cw - 2}>
              <Text bold wrap="truncate-end">
                {cut(r.name, cw - 2)}
              </Text>
            </Box>
            <Text bold color={isRunLive ? hue : color}>
              {markOf(r.status, r.conclusion)}
            </Text>
          </Box>
          <Box flexDirection="row" justifyContent="space-between" width={cw}>
            <Text dimColor wrap="truncate-end">
              {cut(meta, Math.max(4, cw - time.length - 1))}
            </Text>
            <Text dimColor>{time}</Text>
          </Box>
          <Text bold={isRunLive} color={isRunLive ? hue : color} wrap="truncate-end">
            {cut(lead, cw)}
          </Text>
          {total > 0 ? (
            <Progress key={`p-${r.id}`} label={`${r.name}: ${d} of ${total} steps`} value={d} max={total} valueText={`${d}/${total}`} color={isRunLive || r.conclusion === 'success' ? hue : color} />
          ) : null}
          {isOpen
            ? r.jobs.map(j => (
                <Box key={`job-${j.id}`} flexDirection="column" width={cw} marginTop={1}>
                  {r.jobs.length > 1 || !j.steps.length ? (
                    <Text dimColor wrap="truncate-end">
                      {cut(`${markOf(j.status, j.conclusion)} job: ${j.name}`, cw)}
                    </Text>
                  ) : null}
                  {j.steps.map((s, i) => stepRow(s, `s-${j.id}-${i}`, hue))}
                </Box>
              ))
            : null}
          <Box flexDirection="row" gap={2}>
            {!isRunLive ? (
              <Button
                key={`toggle-${r.id}`}
                label={isOpen ? 'Hide steps' : 'Steps'}
                onPress={async () => {
                  const { value: cur = [] } = await $.state.get(OPEN)
                  await $.state.set(OPEN, cur.includes(r.id) ? cur.filter(x => x !== r.id) : [...cur, r.id])
                }}
              />
            ) : null}
            {r.url ? <Link key={`link-${r.id}`} href={r.url} label="Open on GitHub" /> : null}
          </Box>
        </Box>
      )
    }

    const FILE_MARK: Record<string, string> = { added: 'A', removed: 'D', renamed: 'R', copied: 'C' }
    const fileRow = (sha: string, f: GhFile, i: number, hue: string) => {
      const letter = FILE_MARK[f.status] ?? 'M'
      const color = f.status === 'removed' ? BAD : hue
      const plus = f.additions > 0 ? `+${f.additions}` : ''
      const minus = f.deletions > 0 ? `−${f.deletions}` : ''
      const sizeW = (plus ? plus.length + 1 : 0) + minus.length
      const nameW = Math.max(6, cw - 2 - sizeW - 1)
      // Keep the file's own name: cut the path from the left.
      const name = f.name.length > nameW ? `…${f.name.slice(-(nameW - 1))}` : f.name
      return (
        <Box key={`f-${sha}-${i}`} flexDirection="row" justifyContent="space-between" width={cw}>
          <Box flexDirection="row" width={cw - sizeW - 1}>
            <Text color={color}>{`${letter} `}</Text>
            <Text dimColor wrap="truncate-start">
              {name}
            </Text>
          </Box>
          <Box flexDirection="row">
            {plus ? <Text color={hue}>{`${plus}${minus ? ' ' : ''}`}</Text> : null}
            {minus ? <Text color={BAD}>{minus}</Text> : null}
          </Box>
        </Box>
      )
    }

    const commitCard = (repo: string, c: GhCommit, hue: string) => {
      const plusC = c.additions > 0 ? `+${c.additions}` : ''
      const minusC = c.deletions > 0 ? `−${c.deletions}` : ''
      const sizes = c.files >= 0 ? [plusC, minusC].filter(Boolean).join(' ') : ''
      const meta = [c.author, ago(clk.now, c.at), c.files >= 0 ? filesWord(c.files) : ''].filter(Boolean).join(' · ')
      // State saved by 0.2.x has names only: draw them as modified files.
      const files: GhFile[] = c.fileList?.length ? c.fileList : c.names.map(name => ({ name, status: 'modified', additions: -1, deletions: -1 }))
      const openKey = `${repo}@${c.sha}`
      const isOpen = openCommits.includes(openKey)
      const shownFiles = isOpen ? files : files.slice(0, SHOW_FILES)
      return (
        <Box key={`c-${repo}-${c.sha}`} flexDirection="column" width={bw} marginBottom={1} borderStyle="round" borderColor={hue} paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between" width={cw}>
            <Box width={cw - 8}>
              <Text bold wrap="truncate-end">
                {cut(c.title, cw - 8)}
              </Text>
            </Box>
            <Text dimColor>{c.sha}</Text>
          </Box>
          <Box flexDirection="row" justifyContent="space-between" width={cw}>
            <Box width={Math.max(4, cw - sizes.length - 1)}>
              <Text dimColor wrap="truncate-end">
                {cut(meta, Math.max(4, cw - sizes.length - 1))}
              </Text>
            </Box>
            {c.files >= 0 ? (
              <Box flexDirection="row">
                {plusC ? <Text color={hue}>{`${plusC}${minusC ? ' ' : ''}`}</Text> : null}
                {minusC ? <Text color={BAD}>{minusC}</Text> : null}
              </Box>
            ) : null}
          </Box>
          {shownFiles.map((f, i) => fileRow(c.sha, f, i, hue))}
          <Box flexDirection="row" gap={2}>
            {files.length > SHOW_FILES ? (
              <Button
                key={`more-${repo}-${c.sha}`}
                label={isOpen ? 'Collapse' : `${filesWord(files.length - SHOW_FILES)} more`}
                onPress={async () => {
                  const { value: cur = [] } = await $.state.get(OPEN_COMMITS)
                  await $.state.set(OPEN_COMMITS, cur.includes(openKey) ? cur.filter(x => x !== openKey) : [...cur, openKey])
                }}
              />
            ) : null}
            {c.url ? <Link key={`cl-${c.sha}`} href={c.url} label="Open commit" /> : null}
          </Box>
          {isOpen && c.files > files.length ? <Text dimColor>{`${filesWord(c.files - files.length)} more on GitHub`}</Text> : null}
        </Box>
      )
    }

    const pullCard = (repo: string, p: GhPull, hue: string) => {
      const mark = p.checks === 'ok' ? '✓ checks' : p.checks === 'fail' ? '✗ checks' : p.checks === 'running' ? '● checks' : ''
      const color = p.checks === 'fail' ? BAD : p.checks === 'none' ? undefined : hue
      const meta = [`${p.head} → ${p.base}`, p.files >= 0 ? filesWord(p.files) : '', ago(clk.now, p.at)].filter(Boolean).join(' · ')
      return (
        <Box key={`p-${repo}-${p.number}`} flexDirection="column" width={bw} marginBottom={1} borderStyle="round" borderColor={hue} paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between" width={cw}>
            <Box width={Math.max(4, cw - mark.length - 1)}>
              <Text bold wrap="truncate-end">
                {cut(`#${p.number} ${p.title}`, Math.max(4, cw - mark.length - 1))}
              </Text>
            </Box>
            {mark ? <Text color={color}>{mark}</Text> : null}
          </Box>
          <Text dimColor wrap="truncate-end">
            {cut(meta, cw)}
          </Text>
          {p.url ? <Link key={`pl-${p.number}`} href={p.url} label="Open PR" /> : null}
        </Box>
      )
    }

    const block = (repo: string, index: number) => {
      const hue = hues.get(repo) ?? LIVE
      const view = sections[repo] ?? {}
      // Runs of this chat only.
      const repoRuns = list.filter(x => x.repo === repo && (isLive(x.status) || x.startedAt >= since - SLACK_MS))
      const liveRuns = repoRuns.filter(x => isLive(x.status))
      const info = infos.find(x => x.repo === repo)
      // Defaults: Actions open while a run is live, commits open on the top block.
      const showActions = view.actions ?? liveRuns.length > 0
      const showCommits = view.commits ?? index === 0
      const showPulls = view.pulls ?? false
      const showAll = view.more ?? false
      const isWaiting = watching.includes(repo) && !liveRuns.length
      const head = liveRuns[0] ?? repoRuns[0]
      const status = head
        ? isLive(head.status)
          ? `● ${head.name} · ${clockTime(Math.max(clk.now, head.startedAt) - head.startedAt)}`
          : `${markOf(head.status, head.conclusion)} ${head.name} · ${ago(clk.now, head.endedAt || head.startedAt)}`
        : isWaiting
          ? '○ waiting for a run…'
          : ''
      const statusColor = head ? tintOf(head.status, head.conclusion, hue) : hue
      const last = info?.commits[0]
      const commits = info ? (showAll ? info.commits : info.commits.slice(0, SHOW_COMMITS)) : []
      const pullsLabel = info?.pullsDenied ? 'PR' : `PR ${info?.pulls.length ?? 0}`
      const tab = (label: string, isOn: boolean, key: keyof SectionView) => (
        <Button key={`tab-${repo}-${key}`} label={isOn ? `▾ ${label}` : `▸ ${label}`} onPress={toggle(repo, key, isOn)} />
      )
      return (
        <Box key={`blk-${repo}`} flexDirection="column" width={width} marginBottom={1} borderStyle="round" borderColor={hue} paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between" width={bw}>
            <Box flexDirection="row">
              <Text color={hue}>{'● '}</Text>
              <Text bold>{cut(short(repo), Math.max(6, Math.floor(bw / 2)))}</Text>
            </Box>
            <Text color={statusColor} wrap="truncate-end">
              {cut(status, Math.max(4, bw - short(repo).length - 4))}
            </Text>
          </Box>
          <Box flexDirection="row" gap={1} marginTop={1}>
            {tab(`Actions ${repoRuns.length}`, showActions, 'actions')}
            {tab(`Commits ${info?.commits.length ?? 0}`, showCommits, 'commits')}
            {tab(pullsLabel, showPulls, 'pulls')}
            <Button
              key={`forget-${repo}`}
              label="Hide"
              onPress={async () => {
                runs = runs.filter(x => x.repo !== repo)
                await forget($, repo)
              }}
            />
          </Box>
          {!showActions && !showCommits && !showPulls && last ? (
            <Text dimColor wrap="truncate-end">
              {cut(`Last commit: ${last.title} · ${last.sha} · ${ago(clk.now, last.at)}`, bw)}
            </Text>
          ) : null}
          {showActions ? (
            <Box key={`a-${repo}`} flexDirection="column" width={bw} marginTop={1}>
              {repoRuns.length === 0 ? <Text dimColor>{isWaiting ? 'Waiting for a run…' : 'No runs in this chat. The repository may have no workflows, or none run on this branch.'}</Text> : null}
              {repoRuns.map(r => runCard(r, hue))}
            </Box>
          ) : null}
          {showCommits ? (
            <Box key={`cm-${repo}`} flexDirection="column" width={bw} marginTop={1}>
              <Box flexDirection="row" justifyContent="space-between" width={bw}>
                <Text dimColor>{info ? `Commits · ${info.branch}` : 'Loading commits…'}</Text>
                {info ? <Link key={`all-${repo}`} href={`https://github.com/${repo}/commits/${info.branch.split('/').map(encodeURIComponent).join('/')}`} label="All commits" /> : null}
              </Box>
              {info && info.commits.length === 0 ? <Text dimColor wrap="wrap">{`No commits on ${info.branch} made in this chat yet (older ones are hidden).`}</Text> : null}
              {commits.map(c => commitCard(repo, c, hue))}
              {info && info.commits.length > SHOW_COMMITS ? (
                <Button
                  key={`morec-${repo}`}
                  label={showAll ? 'Collapse' : `${plural(info.commits.length - SHOW_COMMITS, 'more commit', 'more commits')}`}
                  onPress={toggle(repo, 'more', showAll)}
                />
              ) : null}
            </Box>
          ) : null}
          {showPulls ? (
            <Box key={`pr-${repo}`} flexDirection="column" width={bw} marginTop={1}>
              {!info ? <Text dimColor>Loading pull requests…</Text> : null}
              {info?.pullsDenied ? (
                <Text dimColor wrap="wrap">
                  No access: the GitHub token needs the Pull requests (read) permission.
                </Text>
              ) : info && info.pulls.length === 0 ? (
                <Text dimColor>No pull requests in this chat yet.</Text>
              ) : null}
              {info && !info.pullsDenied ? info.pulls.map(p => pullCard(repo, p, hue)) : null}
            </Box>
          ) : null}
        </Box>
      )
    }

    return (
      <Box flexDirection="column" width={width}>
        <Box flexDirection="row" justifyContent="space-between" width={width} marginBottom={1}>
          <Text bold>GitHub</Text>
          <Text dimColor>{`${plural(repos.length, 'repository', 'repositories')}${liveCount ? ` · ${liveCount} running` : ''}`}</Text>
        </Box>
        {problem ? (
          <Text color={BAD} wrap="wrap">
            {problem}
          </Text>
        ) : null}
        {!problem && infos.some(i => i.pullsDenied) ? (
          <Text dimColor wrap="wrap">
            PRs hidden: the token lacks the Pull requests (read) permission. The mod checks again every 10 minutes.
          </Text>
        ) : null}
        {repos.length === 0 ? (
          <Text dimColor wrap="wrap">
            Nothing yet. After a git push or a workflow run, a block for the repository shows up here. To open one by hand: /github owner/repo
          </Text>
        ) : null}
        {repos.map((repo, i) => block(repo, i))}
      </Box>
    )
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.props.hasSurvey) return next(e)
    const { value: rawRuns = [] } = await $.state.get(RUNS)
    const list = normRuns(rawRuns)
    const { value: tick = { now: 0 } } = await $.state.get(CLOCK)
    // The 1 s ticker runs only while a run is live: "3 min ago" must not freeze after.
    const clk = { now: Math.max(tick.now, Date.now()) }
    const { value: watching = [] } = await $.state.get(WATCHING)
    // Live runs first: a newer finished run must not hide one still going.
    const shown = list
      .filter(r => isLive(r.status) || clk.now - r.endedAt < BAND_HOLD_MS)
      .sort((x, y) => Number(isLive(y.status)) - Number(isLive(x.status)))
    const waiting = watching.filter(repo => !list.some(r => r.repo === repo && isLive(r.status)))
    if (!shown.length && !waiting.length) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const width = Math.max(20, e.props.bodyColumns)
    const r = shown[0]
    let text = ''
    let color: string | undefined
    if (r) {
      const { done: d, total } = stepCount(r)
      const time = clockTime((isLive(r.status) ? Math.max(clk.now, r.startedAt) : r.endedAt) - r.startedAt)
      const what = isLive(r.status) ? (total ? `${d}/${total} steps` : 'queued') : r.conclusion === 'success' ? 'done' : r.conclusion === 'cancelled' ? 'cancelled' : 'failed'
      text = `${markOf(r.status, r.conclusion)} ${short(r.repo)} · ${r.name} · ${what} · ${time}`
      if (shown.length > 1) text += ` · ${shown.length - 1} more`
      // The block's colour, from the same set of repositories the pane draws.
      const { value: knownList = [] } = await $.state.get(KNOWN)
      const { value: infos = [] } = await $.state.get(REPOS)
      const all = [...new Set([...list.map(x => x.repo), ...watching, ...knownList, ...infos.map(x => x.repo)])]
      color = tintOf(r.status, r.conclusion, huesFor(all).get(r.repo) ?? LIVE)
    } else {
      // No token, a rejected token or no Actions access: say so instead of waiting.
      const { value: problem = null } = await $.state.get(PROBLEM)
      text = problem ? `✗ ${short(waiting[0]!)} · ${problem}` : `○ ${short(waiting[0]!)} · waiting for a GitHub Actions run…`
      if (problem) color = BAD
    }
    return (
      <Box flexDirection="row" justifyContent="space-between" width={width}>
        <Box width={width - 10}>
          <Text color={color} wrap="truncate-end">
            {cut(text, width - 10)}
          </Text>
        </Box>
        <Button key="open" label="Pane" onPress={() => $.ui.open({ id: PANE, title: TITLE })} />
      </Box>
    )
  })
}
