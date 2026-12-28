import type { EngineInterface, Register } from 'claude-code'

import type { GhCommit, GhFile, GhJob, GhPull, GhRepoInfo, GhRun, GhStep, SectionView, GhCheck, GhLocal } from '../types'

const NAME = 'gh-desk'
// How often the mod looks for a new chat (/clear, a resume).
const SESSION_MS = 15_000
// Room for the ✕ that hides a block, beside its status: a desktop draws a padded button.
const CLOSE_W = 6
let sessionTimer: { cancel: () => void } | null = null
const PANE = 'github'
const TITLE = 'GitHub'
const RUNS = { plugin: 'gh-desk', key: 'runs' } as const
const CLOCK = { plugin: 'gh-desk', key: 'clock' } as const
const WATCHING = { plugin: 'gh-desk', key: 'watching' } as const
const LOCAL = { plugin: 'gh-desk', key: 'local' } as const
const OPEN = { plugin: 'gh-desk', key: 'open' } as const
const OPEN_COMMITS = { plugin: 'gh-desk', key: 'openCommits' } as const
const SECTIONS = { plugin: 'gh-desk', key: 'sections' } as const
const SINCE = { plugin: 'gh-desk', key: 'since' } as const
// Commits a block lists before "N more commits".
// How many checks a PR card lists.
const MAX_CHECK_ROWS = 6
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
// A [skip ci] push_files may still have made a new branch, and GitHub runs that: look for a moment.
const SKIP_LOOK_MS = 20_000
const KEEP_COMMITS = 5
const KEEP_PULLS = 5
// Asked for more than shown: closed ones come in the same list and must not push out the open.
const ASK_PULLS = 20

const BAD = 'red'
const LIVE = 'blue'

// found: a run of this watch has shown up, so the pane stops saying "waiting for a run".
// branches: the branches pushed to; a run of another branch is not this watch's. None: any branch.
// live: a run that is live counts whatever its age (the watch tool: a run started before the call).
type Watch = { since: number; until: number; quiet?: boolean; found?: boolean; branches?: Set<string>; live?: boolean }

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
type StoredChat = { since?: unknown; known?: unknown; branches?: unknown }

// The branches a saved chat followed, the shown one first: a chat resumed later follows them again.
function branchesFrom(raw: StoredChat | undefined) {
  const all = raw?.branches
  if (!all || typeof all !== 'object') return
  for (const [repo, list] of Object.entries(all)) {
    if (pushedBranch.has(repo) || !Array.isArray(list)) continue
    const names = list.filter((b): b is string => typeof b === 'string' && b !== '')
    if (names[0]) pushedBranch.set(repo, names[0])
    if (names.length > 1) moreBranches.set(repo, names.slice(1, 1 + KEEP_BRANCHES))
  }
}
function branchesToSave(): { branches?: Record<string, string[]> } {
  const out: Record<string, string[]> = {}
  for (const repo of known) {
    const list = [pushedBranch.get(repo), ...(moreBranches.get(repo) ?? [])].filter((b): b is string => !!b)
    if (list.length) out[repo] = list
  }
  return Object.keys(out).length ? { branches: out } : {}
}
// A start time from the store, or now when it is missing or broken (NaN would hide everything).
const validSince = (v: unknown, now: number) => (typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= now ? v : now)
const storedKnownOf = (raw: StoredChat | undefined) =>
  Array.isArray(raw?.known) ? raw.known.filter((x): x is string => typeof x === 'string') : []

// One switch at a time: a caller that arrives while the store is being read waits for that
// switch, so it never goes on with the old chat's lists (the switch would wipe what it added).
let switching: Promise<boolean> | null = null
function sessionChanged($: EngineInterface): Promise<boolean> {
  switching ??= switchSession($).finally(() => {
    switching = null
  })
  return switching
}

// Notices /clear or a resume (no session.start) and loads the new chat's repositories.
async function checkSession($: EngineInterface) {
  if (await sessionChanged($)) void refreshRepos($).catch(err => log($, `refresh: ${String(err)}`))
}

// A chat's entry is written again after this long: a chat left open is not "idle" for pruneStore.
const TOUCH_MS = 3_600_000
let storedAt = 0
// The last save failed (another chat held the store's lock): the session timer tries again,
// or a restart would forget this chat's repositories.
let unsaved = false
let saveSeq = 0
async function touchChat($: EngineInterface) {
  if (sessionKey && (unsaved || (await $.clock.now()) - storedAt > TOUCH_MS)) await saveKnown($)
}

async function switchSession($: EngineInterface): Promise<boolean> {
  const id = await $.session.id().catch(() => '')
  // The id showed up only after restore: adopt it. Its saved entry is merged in, not replaced;
  // when the store cannot be read nothing is written, and the next look tries again.
  if (id && !sessionKey && sessionSince) {
    let unread = false
    const mine = (await $.store.get(`s:${id}`).catch(() => {
      unread = true
      return undefined
    })) as StoredChat | undefined
    if (unread || sessionKey) return false
    sessionKey = `s:${id}`
    const saved = storedKnownOf(mine)
    known = [...new Set([...known, ...saved])]
    branchesFrom(mine)
    sessionSince = Math.min(sessionSince, validSince(mine?.since, sessionSince))
    await $.state.set(SINCE, sessionSince)
    await saveKnown($)
    syncInfoTimer($)
    if (saved.length) void refreshRepos($).catch(err => log($, `refresh: ${String(err)}`))
    return false
  }
  if (!id || !sessionKey || `s:${id}` === sessionKey) return false
  // The old chat's last save failed: one more try before its lists go.
  if (unsaved) await saveKnown($)
  unsaved = false
  sessionKey = `s:${id}`
  // A resumed chat gets its own repositories and start time back; a new one starts empty.
  let unread = false
  const raw = (await $.store.get(sessionKey).catch(async err => {
    unread = true
    await log($, `store: ${String(err)}`)
    return undefined
  })) as StoredChat | undefined
  // The entry could not be read: write none (it would replace the saved one). With no key, the
  // next look adopts this chat and merges its saved entry in, as after a late session id.
  if (unread) sessionKey = ''
  sessionSince = validSince(raw?.since, await $.clock.now())
  known = storedKnownOf(raw)
  runs = []
  // What the old chat ran is not the new one's; a task still running goes on.
  spans = spans.filter(s => s.end === Infinity)
  watches.clear()
  pushedBranch.clear()
  moreBranches.clear()
  pushedFrom.clear()
  ownPulls.clear()
  toldMerges.clear()
  branchesFrom(raw)
  branchHead.clear()
  staleJobs.clear()
  seen.clear()
  pendingRefresh.clear()
  pollFails.clear()
  pollPause.clear()
  localDirs.clear()
  askedPulls.clear()
  await $.state.set(SINCE, sessionSince)
  await $.state.set(REPOS, [])
  await $.state.set(LOCAL, {})
  await saveKnown($)
  await publish($)
  syncInfoTimer($)
  return true
}

async function saveKnown($: EngineInterface) {
  await $.state.set(KNOWN, known)
  if (!sessionKey) return
  const at = await $.clock.now()
  const key = sessionKey
  const seq = ++saveSeq
  try {
    await $.store.set(key, { since: sessionSince, known, at, ...branchesToSave() })
    // An older save that ends late must not hide that a newer one failed.
    if (seq === saveSeq) {
      storedAt = at
      unsaved = false
    }
  } catch (err) {
    // One line per streak: the retries come every few seconds.
    const first = !unsaved
    if (key === sessionKey) unsaved = true
    if (first) await log($, `store: ${String(err)}`)
  }
}

async function pruneStore($: EngineInterface, now: number) {
  try {
    for (const key of await $.store.keys()) {
      // 0.4.4 kept one list for every chat: gone.
      if (key === 'known') await $.store.delete(key)
      if (key.startsWith('p:')) {
        const c = (await $.store.get(key)) as { at?: number } | undefined
        if (typeof c?.at !== 'number' || now - c.at > CLAIM_TTL_MS) await $.store.delete(key)
        continue
      }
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

// The profile folder ~ and $HOME mean: the environment says (the mod may sit anywhere, for
// example --plugin-dir C:\dev\gh-desk); else where the mod is.
async function homeFolder($: EngineInterface): Promise<string> {
  const named = [await $.env.get('USERPROFILE').catch(() => undefined), await $.env.get('HOME').catch(() => undefined)]
  for (const raw of named) {
    const v = String(raw ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
    // Git Bash spells C:\x as /c/x.
    const p = v.replace(/^\/(?:cygdrive\/)?([a-zA-Z])(?=\/)/, (_, d: string) => `${d.toUpperCase()}:`)
    if (/^(?:[A-Za-z]:)?\/[^/]/.test(p)) return p
  }
  return homeOf($.plugin.root)
}

// Log writes wait for each other: two read-modify-writes at once would drop a line.
let logQueue: Promise<void> = Promise.resolve()

async function log($: EngineInterface, line: string) {
  const stamp = new Date().toISOString()
  const job = logQueue.then(() => writeLog($, `${stamp} ${redact(line)}`))
  logQueue = job
  await job
}

// Never throws, so the queue never breaks.
async function writeLog($: EngineInterface, entry: string) {
  try {
    const path = `${home}/.claude/mods-logs/${NAME}.log`
    let old = ''
    if (await $.fs.exists(path).catch(() => false)) old = String(await $.fs.read(path))
    // Keep the log short: the last ~200 lines.
    const kept = old.split('\n').slice(-200).join('\n')
    await $.fs.write(path, `${kept}${kept && !kept.endsWith('\n') ? '\n' : ''}${entry}\n`)
  } catch {
    // Logging must never break the session.
  }
}

// The token: GITHUB_TOKEN or GH_TOKEN, else the github MCP server's Authorization header in
// ~/.claude.json: this project's server first, then the one for every project. A token found
// anywhere else in that file (another project, another server, old prompts) is not ours to use. It is read into memory only and never written anywhere.
// After a 401, or with no token found, the sources are read again only after this long: ~/.claude.json
// can be megabytes, and every poll and refresh asks for the token.
const TOKEN_REJECTED_MS = 2 * 60_000
const TOKEN_MISSING_MS = 20_000
let tokenLookAt = 0
// True from a 401 until a token is found again: with no token at hand, the line says why.
let tokenRejected = false

async function readToken($: EngineInterface): Promise<string | null> {
  if (token) return token
  if ((await $.clock.now()) < tokenLookAt) return null
  // A token in the environment wins: GITHUB_TOKEN or GH_TOKEN, as gh reads them.
  const fromEnv =
    (await $.env.get('GITHUB_TOKEN').catch(() => undefined))?.trim() ||
    (await $.env.get('GH_TOKEN').catch(() => undefined))?.trim()
  if (fromEnv) {
    token = fromEnv
    tokenRejected = false
    return token
  }
  try {
    const conf = JSON.parse(String(await $.fs.read(`${home}/.claude.json`)))
    const tidy = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
    const root = tidy(String(await $.session.root().catch(() => '')))
    const project = root ? Object.entries(conf?.projects ?? {}).find(([dir]) => tidy(dir) === root)?.[1] : undefined
    token = null
    for (const at of [project, conf] as Array<{ mcpServers?: { github?: { headers?: { Authorization?: unknown } } } } | undefined>) {
      token ??= /(?:github_pat_|gh[pousr]_)[A-Za-z0-9_.-]{20,}/.exec(String(at?.mcpServers?.github?.headers?.Authorization ?? ''))?.[0] ?? null
    }
  } catch {
    // No file, or not JSON right now (being rewritten): looked at again after TOKEN_MISSING_MS.
    token = null
  }
  if (token) tokenRejected = false
  else tokenLookAt = (await $.clock.now()) + TOKEN_MISSING_MS
  return token
}

// Never let a token or an auth header reach the log.
const redact = (s: string) => s.replace(/github_pat_[\w.-]+|gh[pousr]_[\w.-]+|\b(bearer|basic|token)\s+\S+/gi, '[hidden]').replace(/\/\/[^\s/@]+@/g, '//[hidden]@')

type GhResult = { status: number; data: any | null }

// Until this clock time GitHub's rate limit is spent: no requests, one problem line.
let rateUntil = 0
const FETCH_TIMEOUT_MS = 20_000
const NO_TOKEN = 'No GitHub token: set GITHUB_TOKEN, or connect the github MCP server with a token'
const TOKEN_REJECTED = 'GitHub rejected the token (401)'

// One GitHub GET: its status with the data, never a throw. The status travels with the
// answer (no shared variable): poll and refresh run at once and would mix them up.
// quiet: a 403 or 404 here (no access to checks, a PR gone) is not worth a red line.
async function ghr($: EngineInterface, path: string, quiet = false): Promise<GhResult> {
  const t = await readToken($)
  if (!t) {
    await setProblem($, tokenRejected ? TOKEN_REJECTED : NO_TOKEN)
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
    tokenRejected = true
    tokenLookAt = now + TOKEN_REJECTED_MS
    // A new token may read PRs: ask again.
    pullsForbidden.clear()
    await setProblem($, TOKEN_REJECTED)
    return { status, data: null }
  }
  // A secondary rate limit is a 403 with retry-after: a pause, not a missing permission.
  // Some secondary limits come with no header at all: the body then says so.
  if (status === 429 || (status === 403 && (res.headers['x-ratelimit-remaining'] === '0' || res.headers['retry-after'] || /rate limit/i.test(String(res.text ?? '').slice(0, 2000))))) {
    // The hourly reset counts only when that quota is spent: a secondary limit leaves it far away.
    const spent = res.headers['x-ratelimit-remaining'] === '0'
    // A header that is not a number (a proxy, junk) counts as absent: NaN would end the pause for good.
    const num = (v: string | undefined) => (Number.isFinite(Number(v)) ? Number(v) : 0)
    const reset = spent ? num(res.headers['x-ratelimit-reset']) * 1000 : 0
    const retry = num(res.headers['retry-after']) * 1000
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
const pullChecks = new Map<string, { checks: GhPull['checks']; list: GhCheck[]; at: number }>()
// A settled PR check is asked again after this long (the minute refresh skips one round).
const PULL_CHECKS_TTL_MS = 90_000
const defaultBranch = new Map<string, string>()
// The branch this chat last pushed to, per repository: its commits are the ones to show,
// even when it is not the default branch.
const pushedBranch = new Map<string, string>()
// The branches pushed before that one, newest first. The default branch is always listed too:
// a merge lands there while the chat still follows its feature branch.
const moreBranches = new Map<string, string[]>()
const KEEP_BRANCHES = 2
function showBranch(repo: string, branch: string) {
  const old = pushedBranch.get(repo)
  if (old && old !== branch) alsoBranch(repo, old)
  pushedBranch.set(repo, branch)
}
function alsoBranch(repo: string, branch: string) {
  moreBranches.set(repo, [branch, ...(moreBranches.get(repo) ?? []).filter(b => b !== branch)].slice(0, KEEP_BRANCHES))
}
function dropBranch(repo: string, branch: string) {
  if (pushedBranch.get(repo) === branch) pushedBranch.delete(repo)
  moreBranches.set(repo, (moreBranches.get(repo) ?? []).filter(b => b !== branch))
}
// "owner/name@branch" and the commit it was at before this chat's first push there ('' for a
// new branch): the pushed commits show even when they were made before the chat began.
const pushedFrom = new Map<string, string>()
// "owner/name#12": PRs this chat opened or merged, and merges the pane was already told of.
const ownPulls = new Set<string>()
// PRs this chat asked about with `gh pr checks` (owner/name#7, or owner/name@branch when no number
// was typed): shown whatever their date.
const askedPulls = new Set<string>()
const toldMerges = new Set<string>()
// "owner/name@branch": the newest commit the last refresh saw there.
const branchHead = new Map<string, string>()
// Repository → until when a new head commit is no push to wait for (a write marked [skip ci]).
const quietUntil = new Map<string, number>()

// A repository that is hidden forgets its heads: when it comes back, a commit made meanwhile
// is not "a push this chat did not see".
function dropHeads(repo: string) {
  moreBranches.delete(repo)
  for (const key of [...branchHead.keys()]) if (key.startsWith(`${repo}@`)) branchHead.delete(key)
}

// A commit a workflow or an app pushed: "github-actions[bot]", or a git name such as
// "release-bot" (its e-mail may belong to a person's account, so the account type is not enough).
// The committer, not the author: a person who merges a bot's PR on GitHub did push.
const byBot = (c: any) => c.committer?.type === 'Bot' || /(?:\[bot\]|(?:^|[-_. ])bot)$/i.test(String(c.commit?.committer?.name ?? '').trim())

async function loadRepo($: EngineInterface, repo: string): Promise<GhRepoInfo | null> {
  // Per-commit and per-PR caches live as long as the chat: start over rather than grow for ever.
  if (commitDetails.size > 300) commitDetails.clear()
  if (pullFiles.size > 500) pullFiles.clear()
  if (pullChecks.size > 500) pullChecks.clear()
  let main = defaultBranch.get(repo)
  if (!main) {
    const { status, data: info } = await ghr($, `/repos/${repo}`, true)
    if (!info) {
      // No such repository for this token (a misheard name): stop following it.
      if (status === 404) {
        await forget($, repo)
        // Say why the block went: the poll never sees this repository again.
        try {
          $.ui.toast(`Repository ${repo} not found on GitHub (or the token cannot read it)`)
        } catch {
          // The toast is only a hint.
        }
      }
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
    dropBranch(repo, branch)
    branch = main
    lr = await ghr($, url(main), true)
  }
  // The default branch was renamed: look it up again next time.
  if (lr.status === 404 || lr.status === 422) defaultBranch.delete(repo)
  // A failed call (rate limit, timeout, 5xx) keeps what the pane already shows; 409 is an empty repository.
  // A 403 is the token lacking Contents (read): say so on the block, and still ask for the PRs.
  const commitsDenied = !lr.data && lr.status === 403
  if (!lr.data && !commitsDenied && ![404, 409, 422].includes(lr.status)) return null
  if (lr.data) await setProblem($, null)
  const list = lr.data
  const { value: shownInfos = [] } = await $.state.get(REPOS)
  const shownInfo = shownInfos.find(r => r.repo === repo)
  // The other branches: the default one, and those pushed before. One that is gone is dropped.
  const lists: Array<{ branch: string; list: any[] }> = [{ branch, list: Array.isArray(list) ? list : [] }]
  const kept: GhCommit[] = []
  if (Array.isArray(list)) {
    for (const b of new Set([main, ...(moreBranches.get(repo) ?? [])])) {
      if (b === branch) continue
      const r = await ghr($, url(b), true)
      if (Array.isArray(r.data)) lists.push({ branch: b, list: r.data })
      else if (r.status === 404 || r.status === 422) {
        if (b !== main) dropBranch(repo, b)
      } else kept.push(...(shownInfo?.commits ?? []).filter(c => c.branch === b))
    }
  }
  // The default branch moved on while another one is shown: listed, but only this chat's own
  // work (a branch it follows was merged there) brings the pane up; colleagues' merges do not.
  const mainList = lists.find(l => l.branch === main && main !== branch)?.list
  if (mainList?.length) {
    const key = `${repo}@${main}`
    const was = branchHead.get(key)
    branchHead.set(key, String(mainList[0].sha ?? ''))
    const cut = was ? mainList.findIndex(c => String(c.sha ?? '') === was) : 0
    const landed = mainList.slice(0, cut < 0 ? undefined : cut)
    const heads = new Set(lists.filter(l => l.branch !== main && l.list[0]).map(l => String(l.list[0].sha ?? '')))
    const mine = landed.some(c => heads.has(String(c.sha ?? '')) || (Array.isArray(c.parents) && c.parents.slice(1).some((p: any) => heads.has(String(p?.sha ?? '')))))
    const w = watches.get(repo)
    const now = await $.clock.now()
    if (mine && (!w || w.branches) && !SKIP_CI_RE.test(String(landed[0]?.commit?.message ?? '')) && (quietUntil.get(repo) ?? 0) < now) {
      $.clock.after(0, () => {
        void watch($, repo, 'merged', null, now - INFO_MS - SLACK_MS, false, { show: main }).catch(err => log($, `watch: ${String(err)}`))
      })
    }
  }
  // A new head on a followed branch since the last refresh: a push this chat did not see
  // (another chat, a terminal, the web). Its runs started within the last refresh or so.
  const head = Array.isArray(list) && list[0] ? String(list[0].sha ?? '') : ''
  const headKey = `${repo}@${branch}`
  const before = branchHead.get(headKey)
  if (head) branchHead.set(headKey, head)
  // The commits since then; a bot's and those marked [skip ci] are no push to wait for.
  const seenAt = before ? (Array.isArray(list) ? list : []).findIndex(c => String(c.sha ?? '') === before) : -1
  const added: any[] = Array.isArray(list) ? list.slice(0, seenAt < 0 ? undefined : seenAt) : []
  const awaited = added.some(c => !byBot(c) && !SKIP_CI_RE.test(String(c.commit?.message ?? '')))
  if (head && before && before !== head && awaited && !watches.has(repo) && (quietUntil.get(repo) ?? 0) < (await $.clock.now())) {
    const at = (await $.clock.now()) - INFO_MS - SLACK_MS
    $.clock.after(0, () => {
      void watch($, repo, 'new commit', null, at).catch(err => log($, `watch: ${String(err)}`))
    })
  }
  const commits: GhCommit[] = []
  // Only commits made since this chat began, or pushed by it: what the person is doing now.
  const madeAt = (c: any) => ms(c.commit?.committer?.date) || ms(c.commit?.author?.date)
  const mainShas = new Set((lists.find(l => l.branch === main)?.list ?? []).map(c => String(c.sha ?? '')))
  const picked = new Map<string, { c: any; from: string }>()
  for (const l of lists) {
    const old = pushedFrom.get(`${repo}@${l.branch}`)
    // How many commits from the top this chat pushed. A new branch: those the default one lacks.
    let pushed = 0
    if (old) {
      const at = l.list.findIndex(c => String(c.sha ?? '').startsWith(old))
      pushed = at >= 0 ? at : l.list.length >= KEEP_COMMITS ? l.list.length : 0
    } else if (old === '') pushed = l.branch === main ? l.list.length : Math.max(0, l.list.findIndex(c => mainShas.has(String(c.sha ?? ''))))
    l.list.forEach((c, i) => {
      const sha = String(c.sha ?? '')
      if ((i < pushed || madeAt(c) >= sessionSince - SLACK_MS) && !picked.has(sha)) picked.set(sha, { c, from: l.branch })
    })
  }
  const fresh = [...picked.values()]
  if (lists.length > 1) fresh.sort((a, b) => madeAt(b.c) - madeAt(a.c))
  for (const { c, from } of fresh.slice(0, KEEP_COMMITS * 2)) {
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
      ...(from === branch ? {} : { branch: from }),
    })
  }
  for (const c of kept) if (!commits.some(x => x.sha === c.sha)) commits.push(c)
  // A 403 here means the token lacks Pull requests: read; ask again only after a reload.
  const deniedAt = pullsForbidden.get(repo)
  const askPulls = deniedAt === undefined || (await $.clock.now()) - deniedAt > PULLS_RETRY_MS
  const pr = askPulls ? await ghr($, `/repos/${repo}/pulls?state=all&sort=updated&direction=desc&per_page=${ASK_PULLS}`, true) : { status: 403, data: null }
  if (askPulls && pr.status === 403) pullsForbidden.set(repo, await $.clock.now())
  else if (pr.data) pullsForbidden.delete(repo)
  // A failed call (rate limit, timeout, 5xx) keeps what the pane already shows.
  // The commits are fresh, so the block shows them with the PRs it had (none yet when this is the first look).
  if (!pr.data && pr.status !== 403) {
    const { value: cur = [] } = await $.state.get(REPOS)
    const prev = cur.find(r => r.repo === repo)
    return { repo, branch, commits, pulls: prev?.pulls ?? [], pullsDenied: prev?.pullsDenied ?? false, ...(commitsDenied ? { commitsDenied } : {}), fetchedAt: await $.clock.now() }
  }
  const pullsRaw: any[] = Array.isArray(pr.data) ? [...pr.data] : []
  const pulls: GhPull[] = []
  const pullKey = (p: any) => `${repo}#${Number(p.number)}`
  const isAsked = (p: any) => askedPulls.has(pullKey(p)) || (p.state !== 'closed' && askedPulls.has(`${repo}@${String(p.head?.ref ?? '')}`))
  // An older PR is not among the latest ones: fetched by its number.
  for (const key of pr.data ? askedPulls : []) {
    const num = key.startsWith(`${repo}#`) ? Number(key.slice(repo.length + 1)) : 0
    if (!num || pullsRaw.some(p => Number(p.number) === num)) continue
    const one = await gh($, `/repos/${repo}/pulls/${num}`, true)
    if (one?.number) pullsRaw.push(one)
  }
  const followed = new Set([branch, pushedBranch.get(repo), ...(moreBranches.get(repo) ?? [])])
  const isOwn = (p: any) =>
    ownPulls.has(pullKey(p)) ||
    (followed.has(String(p.head?.ref ?? '')) && p.head?.ref !== main && String(p.head?.repo?.full_name ?? repo).toLowerCase() === repo.toLowerCase())
  const wasShown = (p: any) => shownInfo?.pulls.find(x => x.number === Number(p.number))
  const isOpen = (p: any) => p.state !== 'closed' && !p.merged_at
  // This chat only: open PRs updated since it began, and its own or shown ones that were merged or closed since.
  const freshPulls = pullsRaw
    .filter(p => isAsked(p) || (isOpen(p) ? ms(p.updated_at) : isOwn(p) || wasShown(p) ? ms(p.merged_at) || ms(p.closed_at) : 0) >= sessionSince - SLACK_MS)
    // Its own first: five busy PRs of others must not hide them.
    .sort((a, b) => Number(isAsked(b)) - Number(isAsked(a)) || Number(isOpen(b)) - Number(isOpen(a)) || Number(isOwn(b)) - Number(isOwn(a)))
    .slice(0, KEEP_PULLS)
  for (const p of freshPulls) {
    // Merged on the website, by auto-merge or a queue: the merge commit and its runs are on the base branch.
    const mergedAt = ms(p.merged_at)
    const now = await $.clock.now()
    if (!mergedAt || !isOwn(p) || toldMerges.has(pullKey(p))) continue
    toldMerges.add(pullKey(p))
    if (now - mergedAt > LATE_MS || (wasShown(p)?.state ?? 'open') !== 'open' && wasShown(p)?.state !== 'draft') continue
    const base = String(p.base?.ref ?? '')
    const skip = SKIP_CI_RE.test(String(p.title ?? ''))
    $.clock.after(0, () => {
      void watch($, repo, 'merged', null, mergedAt - 5000, skip, base ? { show: base } : {}).catch(err => log($, `watch: ${String(err)}`))
    })
  }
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
    // A settled result is kept for a while, not for good: a re-run of the same head commit
    // turns red to green (or the first look came before every workflow had started).
    const cached = pullChecks.get(key)
    let checks: GhPull['checks'] = cached?.checks ?? 'none'
    let checkList: GhCheck[] = cached?.list ?? []
    if ((!cached || (await $.clock.now()) - cached.at >= PULL_CHECKS_TTL_MS) && headSha && isOpen(p)) {
      const ar = await gh($, `/repos/${repo}/actions/runs?head_sha=${headSha}&per_page=20`, true)
      const items: any[] = Array.isArray(ar?.workflow_runs) ? ar.workflow_runs : []
      if (items.length) {
        // One line per workflow, its newest run (GitHub lists the newest first).
        const names = new Set<string>()
        checkList = []
        for (const x of items) {
          const name = String(x.name ?? '')
          if (!name || names.has(name)) continue
          names.add(name)
          checkList.push({ name, status: String(x.status ?? '') as GhCheck['status'], conclusion: (x.conclusion ?? null) as GhCheck['conclusion'], url: String(x.html_url ?? '') })
        }
        if (items.some(x => x.status !== 'completed')) checks = 'running'
        else if (items.some(x => ['failure', 'timed_out', 'cancelled', 'startup_failure'].includes(String(x.conclusion)))) checks = 'fail'
        // A fork's PR waits for a maintainer: nothing failed.
        else if (items.some(x => x.conclusion === 'action_required')) checks = 'approval'
        else checks = 'ok'
      }
      // "No runs" right after a PR opens may only mean GitHub has not started them yet.
      if (ar && checks !== 'running' && (items.length || (await $.clock.now()) - ms(p.updated_at) > 120_000)) pullChecks.set(key, { checks, list: checkList, at: await $.clock.now() })
    }
    pulls.push({
      number,
      title: String(p.title ?? ''),
      head: String(p.head?.ref ?? ''),
      base: String(p.base?.ref ?? ''),
      at: ms(p.merged_at) || ms(p.closed_at) || ms(p.created_at),
      url: String(p.html_url ?? ''),
      files: files ?? -1,
      checks: isOpen(p) ? checks : 'none',
      ...(isOpen(p) && checkList.length ? { checkList } : {}),
      state: p.merged_at ? 'merged' : !isOpen(p) ? 'closed' : p.draft === true ? 'draft' : 'open',
    })
  }
  return { repo, branch, commits, pulls, pullsDenied: pr.status === 403, ...(commitsDenied ? { commitsDenied } : {}), fetchedAt: await $.clock.now() }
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
      if (!known.includes(repo)) dropHeads(repo)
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

// Newest first, at most KEEP_RUNS_PER_REPO a repository, plus the live ones and every workflow
// whose latest run failed: seven green runs must not push the red one off the pane.
function trimRuns() {
  const count = new Map<string, number>()
  const failed = failedNow(runs)
  runs = runs
    .sort((a, b) => b.startedAt - a.startedAt)
    .filter(r => {
      const n = (count.get(r.repo) ?? 0) + 1
      count.set(r.repo, n)
      return n <= KEEP_RUNS_PER_REPO || isLive(r.status) || failed.has(r.id)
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

// GitHub answered the runs list: a line about the token, the rate limit or this repository's Actions is over.
// Other problems (a 404 on another repository) are not this call's to clear.
async function clearStaleProblem($: EngineInterface, repo: string) {
  const { value } = await $.state.get(PROBLEM)
  if (typeof value !== 'string') return
  if (value === TOKEN_REJECTED || value === NO_TOKEN || value.startsWith('GitHub rate limit') || value.startsWith(`No access to Actions of ${repo} `)) await $.state.set(PROBLEM, null)
}

const ms = (s: unknown) => (typeof s === 'string' ? Date.parse(s) || 0 : 0)
const isLive = (status: string) => status !== 'completed'

const FAILED = ['failure', 'timed_out', 'startup_failure']

/** The runs that failed and are the newest of their workflow on their branch; a later good run clears one. */
function failedNow(runs: GhRun[]): Set<number> {
  const latest = new Set<string>()
  const failed = new Set<number>()
  for (const r of [...runs].sort((a, b) => b.startedAt - a.startedAt)) {
    const key = `${r.repo} ${r.name}@${r.branch}`
    if (latest.has(key)) continue
    latest.add(key)
    if (FAILED.includes(String(r.conclusion))) failed.add(r.id)
  }
  return failed
}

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
      const now = await $.clock.now()
      // Only stuck runs: the slow poll redraws once a minute, no need for a redraw every second.
      if (allStuck(now) && now - lastTick < SLOW_POLL_MS) return
      lastTick = now
      await $.state.set(CLOCK, { now }).catch(() => undefined)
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
  const word = NEUTRAL_WORDS[String(r.conclusion)]
  if (word) return `${markOf(r.status, r.conclusion)} ${who}: ${word}`
  const failed = r.jobs.flatMap(j => j.steps).find(s => s.conclusion === 'failure')
  return `✗ ${who}: failed${failed ? ` at step "${failed.name}"` : ''}`
}

// Conclusions that are neither a success nor a failure (a fork's run waiting for approval).
const NEUTRAL_WORDS: Record<string, string> = { action_required: 'waiting for approval', neutral: 'neutral', stale: 'stale', skipped: 'skipped' }
// Live runs that sit in a queue (waiting for an environment approval) for this long are
// asked about once a minute, not every 5 s: nothing happens until someone approves.
const STUCK_MS = 5 * 60_000
const SLOW_POLL_MS = 60_000
let lastSlowPoll = 0
let lastTick = 0

// Only stuck runs are live and no watch waits for a first run.
function allStuck(now: number) {
  const live = runs.filter(r => isLive(r.status))
  return live.length > 0 && live.every(r => r.status !== 'in_progress' && now - r.startedAt > STUCK_MS) && [...watches.values()].every(w => w.found)
}

async function poll($: EngineInterface) {
  if (polling) return
  polling = true
  try {
    const at = await $.clock.now()
    if (allStuck(at)) {
      if (at - lastSlowPoll < SLOW_POLL_MS) return
      lastSlowPoll = at
    }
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

// Repository → polls in a row that failed, and until when it is left alone after FAIL_LIMIT of them:
// a revoked token or a dead network would otherwise cost a request every 5 s for as long as a run is live.
const pollFails = new Map<string, number>()
const pollPause = new Map<string, number>()
const FAIL_LIMIT = 6

async function pollRepo($: EngineInterface, repo: string) {
  const now = await $.clock.now()
  if ((pollPause.get(repo) ?? 0) > now) {
    // Left alone for now: a watch still ends when its grace time is over.
    const w = watches.get(repo)
    if (w && now > w.until && !runs.some(x => x.repo === repo && isLive(x.status))) watches.delete(repo)
    return
  }
  // 30: one push can start more than ten workflows.
  const { status, data } = await ghr($, `/repos/${repo}/actions/runs?per_page=30`, true)
  if (data) {
    pollFails.delete(repo)
    pollPause.delete(repo)
    await clearStaleProblem($, repo)
  } else if (status !== 429 && status !== 404) {
    const n = (pollFails.get(repo) ?? 0) + 1
    pollFails.set(repo, n)
    if (n >= FAIL_LIMIT) pollPause.set(repo, now + SLOW_POLL_MS)
  }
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
    // One that finished before the poll saw it live says so by its attempt number.
    const isRerun = old !== undefined && !isLive(old.status) && (r.status !== 'completed' || Number(r.run_attempt) > 1) && started > old.startedAt
    // A seen run trimmed off the pane is not new, unless it is live again: a re-run of it.
    // A schedule run is never this chat's doing.
    const isNew =
      !old &&
      // A re-run of a trimmed run is already done when first seen: its attempt number says so.
      (!seen.has(id) || r.status !== 'completed' || (w !== undefined && started >= w.since - SLACK_MS && Number(r.run_attempt) > 1)) &&
      w !== undefined &&
      (started >= w.since - SLACK_MS || (w.live === true && r.status !== 'completed')) &&
      String(r.event ?? '') !== 'schedule' &&
      (!w.branches || w.branches.has(String(r.head_branch ?? '')))
    if (!old && !isNew) continue
    if (old && !isLive(old.status) && !isRerun) {
      // Its jobs failed to load when it completed: try again, the steps are stale.
      if (staleJobs.has(id)) await updateJobs($, old)
      continue
    }
    const wasLive = old && !isRerun ? isLive(old.status) : true
    const run = runOf(r, repo, isRerun ? undefined : old)
    await updateJobs($, run)
    // "Hide" while the jobs were fetched: the block must not come back with this run.
    if (gone(repo)) return
    seen.add(id)
    if (old) runs = runs.map(x => (x.id === id ? run : x))
    else runs = [run, ...runs]
    if (!old || isRerun) {
      await log($, `run ${repo} ${run.name} #${id}${isRerun ? ' (re-run)' : ''}`)
      if (w) w.found = true
      // A new run showed up: show it, unless it belongs to a commit made elsewhere.
      if (!w?.quiet) openPane($)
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
    // "Hide" while the jobs were fetched: the run is gone with its block.
    if (!runs.some(x => x.id === old.id)) continue
    runs = runs.map(x => (x.id === old.id ? run : x))
    if (!isLive(run.status)) finished($, run, now)
  }
  const w = watches.get(repo)
  if (w && now > w.until && !runs.some(x => x.repo === repo && isLive(x.status))) watches.delete(repo)
}

// Nobody is following this repository any more (Hide): no watch and no live run.
const gone = (repo: string) => !watches.has(repo) && !runs.some(x => x.repo === repo && isLive(x.status))

// A big matrix has more jobs than one page holds: 100 is GitHub's page size, 5 pages the cap.
const JOBS_PAGE = 100
const MAX_JOB_PAGES = 5
// Completed runs whose jobs could not be loaded: asked again on the next poll.
const staleJobs = new Set<number>()

async function updateJobs($: EngineInterface, run: GhRun) {
  const all: any[] = []
  for (let page = 1; page <= MAX_JOB_PAGES; page++) {
    const res = await gh($, `/repos/${run.repo}/actions/runs/${run.id}/jobs?per_page=${JOBS_PAGE}${page > 1 ? `&page=${page}` : ''}`, true)
    if (!res || !Array.isArray(res.jobs)) {
      // A failed call keeps the jobs the card has; a completed run is asked again later.
      if (!isLive(run.status)) staleJobs.add(run.id)
      return
    }
    all.push(...res.jobs)
    if (!res.jobs.length || all.length >= Number(res.total_count ?? 0)) break
  }
  staleJobs.delete(run.id)
  run.jobs = all.map(jobOf)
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
    // Older versions saved no branch: the default one is drawn until the next refresh.
    branch: i.branch || 'main',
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
  let unread = false
  const raw = sessionKey
    ? ((await $.store.get(sessionKey).catch(() => {
        unread = true
        return undefined
      })) as StoredChat | undefined)
    : undefined
  // The entry could not be read: write none (it would replace the saved one); the id is adopted later.
  if (unread) sessionKey = ''
  sessionSince = validSince(raw?.since, now)
  await $.state.set(SINCE, sessionSince)
  known = [...new Set([...early, ...storedKnownOf(raw)])]
  // Runs from before this chat (0.4.2 loaded a repository's history): drop them.
  runs = runs.filter(r => known.includes(r.repo) && (r.startedAt >= sessionSince - SLACK_MS || isLive(r.status)))
  runs.forEach(r => seen.add(r.id))
  const { value: infos = [] } = await $.state.get(REPOS)
  const savedInfos = normInfos(infos.filter(i => known.includes(i.repo)))
  await $.state.set(REPOS, savedInfos)
  // The branch this chat pushed to is the one it showed: keep showing it after a reload.
  for (const i of savedInfos) if (i.branch) pushedBranch.set(i.repo, i.branch)
  branchesFrom(raw)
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
// trouble: set when GitHub could not answer (no token, no network, a rate limit), so "no such
// repository" would be a wrong guess.
type Resolved = { repo: string | null; trouble?: string }

// What a failed GitHub call says about GitHub itself; null for a plain 403 or 404.
async function troubleOf($: EngineInterface, status: number): Promise<string | null> {
  if (status === 429) return 'GitHub rate limit reached, try again in a minute'
  if (status === 401) return TOKEN_REJECTED
  if (status === 0 && !(await readToken($))) return tokenRejected ? TOKEN_REJECTED : NO_TOKEN
  if (status === 0 || status >= 500) return 'GitHub could not be reached'
  return null
}

// The repository a typed or pasted spelling means: quotes, a closing dot or comma, the API
// address, owner/name#12, owner/name:branch and owner/name/tree/main all name owner/name.
function tidyRepoInput(input: string): string {
  const t = input.trim().replace(/^["'`<(\[]+|["'`>)\],;!?]+$/g, '').replace(/([^.])\.$/, '$1')
  const api = /^(?:https?:\/\/)?api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)(?:\/\S*)?$/i.exec(t)
  if (api) return api[1]!
  const m = /^([\w.-]+\/[\w.-]+?)(?:[#:]\S*|\/(?:tree|blob|pull|pulls|issues|actions|commit|commits|releases|tags|branches|compare|wiki)(?:\/\S*)?)$/i.exec(t)
  return m ? m[1]! : t
}

// exact: the name comes from the model (the watch tool), not from a person's voice: an
// owner/name that GitHub does not show is not swapped for the token owner's namesake.
async function resolveRepo($: EngineInterface, input: string, exact = false): Promise<Resolved> {
  const text = tidyRepoInput(input).replace(/\/+$/, '').replace(/\.git$/, '')
  const named = REPO_RE.test(text) ? text : repoInText(text)
  const name = named ? named.split('/')[1]! : /^[\w.-]+$/.test(text) ? text : null
  if (!name) return { repo: null }
  let trouble: string | null = null
  if (named) {
    const { status, data: hit } = await ghr($, `/repos/${named}`, true)
    if (hit?.full_name) return { repo: String(hit.full_name) }
    trouble = await troubleOf($, status)
    if (exact) return { repo: null, trouble: trouble ?? undefined }
  }
  if (!login) {
    const { status, data: me } = await ghr($, '/user', true)
    login = me?.login ? String(me.login) : null
    trouble ??= await troubleOf($, status)
  }
  if (!login) return { repo: null, trouble: trouble ?? undefined }
  const { status, data: mine } = await ghr($, `/repos/${login}/${name}`, true)
  if (mine?.full_name) return { repo: String(mine.full_name) }
  trouble ??= await troubleOf($, status)
  return { repo: null, trouble: trouble ?? undefined }
}

async function forget($: EngineInterface, repo: string) {
  known = known.filter(r => r !== repo)
  watches.delete(repo)
  await dropLocal($, repo)
  dropHeads(repo)
  runs = runs.filter(r => r.repo !== repo)
  await saveKnown($)
  const { value: cur = [] } = await $.state.get(REPOS)
  await $.state.set(REPOS, cur.filter(r => r.repo !== repo))
  await publish($)
  syncInfoTimer($)
}

// since: when the push happened, for one noticed a little later (a git reflog line, a new
// commit on the next refresh); a run created after it counts. Now when left out.
// skipCi: the write's message says no workflow runs for it: follow the repository, wait for nothing.
// wide: the push updated several refs (branches, a tag): runs of any ref count, not one branch's.
// quick: the push's commit says "[skip ci]" (read from the command): look briefly, not the grace.
async function watch($: EngineInterface, given: string, why: string, branch?: string | null, since?: number, skipCi = false, opts: { wide?: boolean; quick?: boolean; show?: string; also?: string[] } = {}) {
  await sessionChanged($)
  // "Owner/App" from a remote and "owner/app" from GitHub: one block.
  const repo = known.find(k => k.toLowerCase() === given.toLowerCase()) ?? given
  // Taken at once, before any await: a parallel call spelling the name differently finds it.
  const isNewRepo = !known.includes(repo)
  if (isNewRepo) known = [repo, ...known]
  // A new push or workflow: ask again at once, whatever the earlier polls met.
  pollFails.delete(repo)
  pollPause.delete(repo)
  // A branch: show its commits. '': back to the default branch. null/undefined: keep.
  const shownBefore = pushedBranch.get(repo)
  for (const b of opts.also ?? []) if (b !== branch) alsoBranch(repo, b)
  if (branch) showBranch(repo, branch)
  else if (branch === '' && shownBefore) {
    alsoBranch(repo, shownBefore)
    pushedBranch.delete(repo)
  }
  // show: list the commits of this branch without listening to it only (a merge base).
  if (opts.show) showBranch(repo, opts.show)
  const now = await $.clock.now()
  const start = since && since < now ? Math.max(since, now - LATE_MS) : now
  const w = watches.get(repo)
  if (skipCi) {
    // The refresh must not take the new commit for a push of someone else and wait for its runs.
    quietUntil.set(repo, now + INFO_MS * 2)
    // push_files makes a missing branch from the default one first: that creation starts a run.
    if (why === 'push_files' && !w) watches.set(repo, { since: start, until: now + SKIP_LOOK_MS, branches: branch ? new Set([branch]) : undefined })
  } else {
    // A push to a branch listens to that branch; a dispatch, a merge or an unknown ref to any.
    const branches = branch && !opts.wide && (!w || w.branches) ? new Set([...(w?.branches ?? []), branch]) : undefined
    // A watch already waiting a full grace keeps it: a [skip ci] text must not cut a real wait short.
    const until = now + (opts.quick ? SKIP_LOOK_MS : GRACE_MS)
    // The watch tool asks again for what it already follows: the run it found stays found, or the pane waits for another.
    // `gh run watch` follows a run that may have started long before.
    const byTool = why === 'tool' || why === 'gh run watch'
    watches.set(repo, {
      since: w ? Math.min(w.since, start) : start,
      until: opts.quick && w ? Math.max(w.until, until) : until,
      branches,
      found: byTool && w?.found ? true : undefined,
      live: byTool || w?.live ? true : undefined,
      quiet: why === 'new commit' && (!w || w.quiet) ? true : undefined,
    })
  }
  await log($, `watch ${repo} (${why}${skipCi ? ', skip ci' : ''})`)
  if (isNewRepo || pushedBranch.get(repo) !== shownBefore) await saveKnown($)
  await follow($, repo)
  // Every push or workflow start of this chat brings the pane up, even after it was closed. A
  // commit found on GitHub came from elsewhere (another chat, a terminal): listed, no pane.
  if (why !== 'new commit') openPane($)
  await publish($)
  // A first look in a few seconds: GitHub needs a moment to create the run.
  $.clock.after(3000, () => {
    void poll($).catch(err => log($, `poll: ${String(err)}`))
  })
}

// --- The clone on this computer: what git status, git diff and git log of unpushed commits say ---

// The git commands that show Claude works in a clone.
const LOCAL_GIT = new Set(['status', 'log', 'diff', 'show', 'add', 'rm', 'mv', 'commit', 'checkout', 'switch', 'restore', 'reset', 'stash', 'merge', 'rebase', 'cherry-pick', 'revert', 'pull', 'fetch', 'push'])
const MAX_LOCAL = 5
const LOCAL_WAIT_MS = 1000
const LOCAL_TIMEOUT_MS = 15_000
const KEEP_LOCAL_FILES = 50
const KEEP_UNPUSHED = 20
// owner/name -> the top folder of the clone used last.
const localDirs = new Map<string, string>()
let localTimer: { cancel: () => void } | null = null
let localQueue: Promise<void> = Promise.resolve()

// Reads git status --porcelain=v2 --branch -z and git diff HEAD --numstat -z.
function readLocal(status: string, numstat: string): Pick<GhLocal, 'branch' | 'upstream' | 'ahead' | 'behind' | 'files'> {
  const sizes = new Map<string, [number, number]>()
  const n = numstat.split('\0')
  for (let i = 0; i < n.length; i += 1) {
    const m = /^(\d+|-)\t(\d+|-)\t([\s\S]*)$/.exec(n[i]!)
    if (!m) continue
    // A rename: the name is empty and the old and the new one follow.
    const name = m[3] || n[(i += 2)] || ''
    // A binary file has no line counts ("-").
    sizes.set(name, [Number(m[1]) || 0, Number(m[2]) || 0])
  }
  const res = { branch: '', upstream: '', ahead: 0, behind: 0, files: [] as GhFile[] }
  const add = (name: string, st: string) => {
    const [additions, deletions] = sizes.get(name) ?? [0, 0]
    res.files.push({ name, status: st, additions, deletions })
  }
  const s = status.split('\0')
  for (let i = 0; i < s.length; i += 1) {
    const l = s[i]!
    if (l.startsWith('# branch.head ')) res.branch = l.slice(14)
    else if (l.startsWith('# branch.upstream ')) res.upstream = l.slice(18)
    else if (l.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(l)
      if (m) [res.ahead, res.behind] = [Number(m[1]), Number(m[2])]
    } else if (l.startsWith('? ')) add(l.slice(2), 'untracked')
    else if (l.startsWith('u ')) add(l.split(' ').slice(10).join(' '), 'conflict')
    else if (l.startsWith('1 ')) {
      const xy = l.slice(2, 4)
      add(l.split(' ').slice(8).join(' '), xy.includes('D') ? 'removed' : xy.includes('A') ? 'added' : 'modified')
    } else if (l.startsWith('2 ')) {
      add(l.split(' ').slice(9).join(' '), 'renamed')
      // The old name follows.
      i += 1
    }
  }
  return res
}

async function loadLocal($: EngineInterface, repo: string, top: string) {
  // No optional locks: a look must not get in the way of Claude's own git commands.
  const run = (args: string[]) => $.process.run(['git', '--no-optional-locks', '-C', top, ...args], { timeoutMs: LOCAL_TIMEOUT_MS }).catch(() => null)
  const st = await run(['status', '--porcelain=v2', '--branch', '-z'])
  // The folder is gone or git is busy: what the pane shows stays.
  if (!st || st.exitCode !== 0) return
  // No commit yet: these two fail and stay empty.
  const diff = await run(['diff', 'HEAD', '--numstat', '-z', '--no-ext-diff', '--no-textconv'])
  const log = await run(['log', '-n', String(KEEP_UNPUSHED), '--format=%h%x09%s', 'HEAD', '--not', '--remotes'])
  const got = readLocal(String(st.stdout), diff?.exitCode === 0 ? String(diff.stdout) : '')
  const unpushed = log?.exitCode === 0
    ? String(log.stdout).split('\n').filter(l => l.includes('\t')).map(l => ({ sha: l.slice(0, l.indexOf('\t')), title: l.slice(l.indexOf('\t') + 1).trim() }))
    : []
  // Hidden, or another clone taken, while git answered.
  if (localDirs.get(repo) !== top) return
  const { value: cur = {} } = await $.state.get(LOCAL)
  await $.state.set(LOCAL, { ...cur, [repo]: { ...got, dir: top, files: got.files.slice(0, KEEP_LOCAL_FILES), total: got.files.length, unpushed, at: await $.clock.now() } })
}

// The clone in `dir` was used: its state shows in the pane. The pane does not open for it.
async function lookLocal($: EngineInterface, dir: string) {
  const root = isAbs(dir) ? '' : await $.session.root().catch(() => '')
  const cwd = isAbs(dir) ? dir : dir ? normPath(`${root}/${dir}`) : root
  const git = (args: string[]) => $.process.run(['git', '-C', cwd, ...args]).catch(() => null)
  const remotes = await git(['remote', '-v'])
  if (!remotes || remotes.exitCode !== 0) return
  // origin first, else the first remote on GitHub.
  const lines = String(remotes.stdout).split('\n').map(l => /^(\S+)\t(\S+) \(fetch\)/.exec(l)).filter(m => m !== null)
  lines.sort((x, y) => Number(y[1] === 'origin') - Number(x[1] === 'origin'))
  let given: string | null = null
  for (const m of lines) given ??= repoInText(await githubUrl($, m[2]!))
  if (!given) return
  const out = await git(['rev-parse', '--show-toplevel'])
  const top = out?.exitCode === 0 ? String(out.stdout).trim() : ''
  if (!top) return
  const repo = known.find(k => k.toLowerCase() === given.toLowerCase()) ?? [...localDirs.keys()].find(k => k.toLowerCase() === given.toLowerCase()) ?? given
  localDirs.delete(repo)
  localDirs.set(repo, top)
  while (localDirs.size > MAX_LOCAL) await dropLocal($, localDirs.keys().next().value!)
}

async function dropLocal($: EngineInterface, repo: string) {
  localDirs.delete(repo)
  const { value: cur = {} } = await $.state.get(LOCAL)
  if (!(repo in cur)) return
  const { [repo]: _gone, ...rest } = cur
  await $.state.set(LOCAL, rest)
}

// Files or commits may have changed. Several calls in a row make one look, and looks never overlap.
function localSoon($: EngineInterface) {
  if (!localDirs.size || localTimer) return
  localTimer = $.clock.after(LOCAL_WAIT_MS, () => {
    localTimer = null
    localQueue = localQueue
      .then(async () => {
        for (const [repo, top] of [...localDirs]) await loadLocal($, repo, top)
      })
      .catch(err => log($, `local: ${String(err)}`))
  })
}

// `gh pr checks`: the PR shows with its checks as they are now.
async function checksCalled($: EngineInterface, repo: string, c: WriteCmd) {
  let head = c.head
  if (!c.num && !head) {
    // No PR named: the one of the branch checked out.
    const root = isAbs(c.dir) ? '' : await $.session.root().catch(() => '')
    const cwd = isAbs(c.dir) ? c.dir : c.dir ? normPath(`${root}/${c.dir}`) : root
    const out = await $.process.run(['git', '-C', cwd, 'symbolic-ref', '--short', '-q', 'HEAD']).catch(() => null)
    head = out?.exitCode === 0 ? String(out.stdout).trim() : ''
  }
  if (!c.num && !head) return
  askedPulls.add(c.num ? `${repo}#${c.num}` : `${repo}@${head}`)
  // Asked now: the answer kept from before is not good enough.
  for (const k of [...pullChecks.keys()]) if (k.startsWith(`${repo}#`)) pullChecks.delete(k)
  await follow($, repo)
}

// Looks at a followed repository again in a moment: a PR was closed or edited, a branch deleted.
function refreshSoon($: EngineInterface, given: string) {
  const repo = known.find(k => k.toLowerCase() === given.toLowerCase())
  if (!repo) return
  $.clock.after(1000, () => {
    void refreshRepos($, repo).catch(err => log($, `refresh: ${String(err)}`))
  })
}

// `gh pr merge` or the API's merge ran. GitHub says whether the PR is merged: the command may
// have failed behind `|| true`, or only asked for a merge later (--auto, a merge queue).
// sure: the command itself reported no problem.
async function mergeCalled($: EngineInterface, given: string, pr: { num: number; head: string }, calledAt: number, sure: boolean, skipCi: boolean, again = true): Promise<void> {
  const repo = known.find(k => k.toLowerCase() === given.toLowerCase()) ?? given
  const r = await ghr($, pr.num ? `/repos/${repo}/pulls/${pr.num}` : `/repos/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=10`, true)
  const found: any[] = Array.isArray(r.data) ? r.data : r.data ? [r.data] : []
  const hit = found.find(p => ms(p.merged_at) >= calledAt - SLACK_MS && (!pr.head || p.head?.ref === pr.head))
  if (hit) {
    ownPulls.add(`${repo}#${Number(hit.number)}`)
    toldMerges.add(`${repo}#${Number(hit.number)}`)
    const base = String(hit.base?.ref ?? '')
    await watch($, repo, 'merge', null, calledAt, skipCi || SKIP_CI_RE.test(String(hit.title ?? '')), base ? { show: base } : {})
    return
  }
  // The token cannot read PRs, or GitHub did not answer: believe the command.
  if (!r.data) {
    if (sure && r.status !== 404) await watch($, repo, 'merge', '', calledAt, skipCi)
    return
  }
  if (again) {
    $.clock.after(3000, () => {
      void mergeCalled($, given, pr, calledAt, sure, skipCi, false).catch(err => log($, `merge: ${String(err)}`))
    })
    return
  }
  // Not merged yet (--auto): follow it, the refresh notices the merge when it happens.
  if (!sure || !found.some(p => p.state === 'open')) return
  if (pr.num) ownPulls.add(`${repo}#${pr.num}`)
  await follow($, repo)
  await saveKnown($)
  await publish($)
}

// --- Reading a command -------------------------------------------------------------

const REPO_RE = /^[\w.-]+\/[\w.-]+$/

const unquote = (s: string) => s.replace(/^["']|["']$/g, '')

// Git Bash spells C:\x as /c/x (and /cygdrive/c/x, WSL /mnt/c/x); ~ is the home folder.
const winPath = (p: string) =>
  unquote(p)
    .replace(/^~(?=[\\/]|$)/, home)
    .replace(/^\/(?:cygdrive\/|mnt\/)?([a-zA-Z])(?=\/|$)/, (_, d: string) => `${d.toUpperCase()}:`)

// bare: a github.com address anywhere in the text names the repository (a remote's URL); a
// command's arguments (-f source=https://github.com/o/lib) are not that, only -R and the API form.
function repoInText(text: string, bare = true): string | null {
  // The API form first: api.github.com/repos/owner/name would read as owner "repos".
  const m =
    // `gh api repos/owner/name/...` has no leading slash.
    /(?:^|[\s"'/])repos\/([\w.-]+\/[\w.-]+?)\/(?:actions|dispatches)/.exec(text) ??
    // A host name is case-insensitive (GitHub.com), -R is not (-r is another program's flag).
    /(?:^|\s)(?:-R|--repo)[\s=]+["']?(?:https?:\/\/)?(?:[Gg][Ii][Tt][Hh][Uu][Bb]\.[Cc][Oo][Mm]\/)?([\w.-]+\/[\w.-]+?)(?:\.git)?\/?(?=["'`\s]|$)/.exec(text) ??
    // An ssh alias (github.com-work:o/r) and a port (github.com:443/o/r) still name o/r.
    (bare
      ? /(?<!api\.)(?<![\w-])github\.com(?:-[\w-]+|:\d+)?[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?(?=[/\s"'`]|$)/i.exec(text)
      : null)
  // A wiki (o/r.wiki.git) has no runs of its own.
  return m && !/\.wiki$/i.test(m[1]!) ? m[1]! : null
}

// git push names the remote it reached: "To https://github.com/owner/name.git" (or git@github.com:owner/name).
// This is the surest answer: it holds when the command has no cd and the chat's root is not the repository.
function repoOfPushOutput(result: unknown): string | null {
  return reposOfPushOutput(result)[0] ?? null
}

// Every repository a command pushed to (a loop over folders prints one "To" line each).
function reposOfPushOutput(result: unknown): string[] {
  if (result === undefined || result === null) return []
  const text = typeof result === 'string' ? result : JSON.stringify(result)
  const out: string[] = []
  for (const b of pushedRemotes(text)) if (!out.includes(b.repo)) out.push(b.repo)
  return out
}

// Every "To <GitHub remote>" block of a push output, with the text up to the next one: a
// command may push several repositories.
function pushedRemotes(text: string): Array<{ repo: string; text: string }> {
  const host = /(?:[Ww]{3}\.|[Ss]{2}[Hh]\.)?[Gg][Ii][Tt][Hh][Uu][Bb]\.[Cc][Oo][Mm](?:-[\w-]+|:\d+)?/.source
  const re = new RegExp(`${TO_START}To\\s+(?:(?:https?|ssh|git):\\/\\/)?(?:[^@\\s/]+@)?${host}[/:]([\\w.-]+\\/[\\w.-]+?)(?:\\.git)?\\/?(?=\\s|\\\\[nr]|["'\`]|$)`, 'g')
  // A wiki (o/r.wiki.git) has no runs of its own.
  const hits = [...text.matchAll(re)].filter(m => !/\.wiki$/i.test(m[1]!))
  return hits.map((m, k) => {
    const block = text.slice(m.index ?? 0, hits[k + 1]?.index ?? text.length)
    // A fetch or pull after a push (`git push || git pull`) prints its own ref lines: not the push's.
    const from = block.search(/(?:\n|\\n)From\s+\S/)
    return { repo: m[1]!, text: from < 0 ? block : block.slice(0, from) }
  })
}

// What may stand before the "To" of a push's remote line: the start of a line, a quote (a JSON
// result), a literal \n, or PowerShell's "git : To ..." error wrapper. A commit subject that
// says "... To github.com/x/y" is none of these.
const TO_START = '(?:^|\\n|["\']|\\\\[nr]| : )'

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

// The branch one line of push output says was updated: "   abc..def  main -> main",
// " * [new branch]  x -> x" or --porcelain "*\trefs/heads/x:refs/heads/x\t[new branch]".
// Tags, deleted, rejected and failed refs are not a branch to show.
function branchOfLine(line: string): string | null {
  const p = /^[ +*]\t[^:\t]*:([^\t]+)\t/.exec(line)
  if (p) return /^refs\/heads\/(.+)$/.exec(p[1]!)?.[1] ?? null
  if (/\[(?:new tag|tag update|new reference|deleted|rejected|remote rejected|remote failure|up to date)\]/.test(line)) return null
  const m = /^[ \t]*(?:[+*!=t-][ \t]*)?(?:\[[^\]]+\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})\s+\S+\s+->\s+([^\s"]+)/.exec(line)
  const name = m ? m[1]!.replace(/[',}\\]+$/, '').replace(/^refs\/heads\//, '') : null
  // refs/notes/x, refs/pull/1/head: a ref, not a branch.
  return name && !name.startsWith('refs/') ? name : null
}

// What a push printed per "To <url>" block: the GitHub repository, the first branch it
// updated, and whether it pushed more than that one branch (a second branch, a tag, another
// ref): GitHub starts a run per ref then. Lines before the first To line (a fetch or pull
// ahead of the push) are not the push.
function pushBlocks(result: unknown): { repo: string | null; branch: string | null; more: boolean }[] {
  const blocks: { repo: string | null; branch: string | null; more: boolean }[] = []
  for (const line of outputText(result).split('\n')) {
    // "git : To <url>" (PowerShell 5.1 decorates the first stderr record): a GitHub address after To counts too.
    if (/^["']?To\s+\S/.test(line) || repoOfPushOutput(line)) {
      blocks.push({ repo: repoOfPushOutput(line), branch: null, more: false })
      continue
    }
    const last = blocks[blocks.length - 1]
    if (!last) continue
    const b = branchOfLine(line)
    if (b === null) {
      if (PUSHED_REF_RE.test(line)) last.more = true
    } else if (last.branch === null) last.branch = b
    else if (b !== last.branch) last.more = true
  }
  return blocks
}

// A push that updated several refs: the runs of all of them are this push's, not one branch's.
function pushedMoreThanOne(result: unknown): boolean {
  return pushBlocks(result).some(b => b.repo && b.more)
}

function branchOfPushOutput(result: unknown): string | null {
  const blocks = pushBlocks(result)
  if (blocks.length) return blocks.find(b => b.repo && b.branch)?.branch ?? null
  for (const line of outputText(result).split('\n')) {
    const b = branchOfLine(line)
    if (b) return b
  }
  return null
}

// A command is read with a small reader, not a regex: one walk over the text (a big heredoc
// costs nothing) that knows quotes, comments, heredocs, $( ), ( ), function bodies and the
// folder every cd and `git -C` leads to. Text that only mentions git push is not a push.

// A folder the command computes ($d, $(pwd), cd -): not the chat's root.
const NO_DIR = '\0'
// Pushes and workflow starts read from one command: each costs a git remote get-url.
const MAX_CMDS = 50

// subs: the commands of the $( ) and backticks inside its double quotes.
type Word = { v: string; q: boolean; x: boolean; subs?: string[] }
type Tok = Word | { op: string }
// branch: what a push by URL names as its target (such a push leaves no reflog).
type PushCmd = { dir: string; remote: string | null; stop: boolean; branch: string | null }
// seq: its place among the commands read (see cmdSeq).
type StartCmd = { dir: string; text: string; repo: string | null; seq: number }
// What a gh command or an API call changes on GitHub besides a push and a workflow start.
// merge: a PR is merged. create: a PR is opened. runs: something that can start runs.
// refresh: only what the pane lists changes.
// watch and checks change nothing: `gh run watch` and `gh pr checks` ask for a live look.
type WriteKind = 'merge' | 'create' | 'runs' | 'refresh' | 'watch' | 'checks'
type WriteCmd = StartCmd & { kind: WriteKind; num: number; head: string; auto: boolean }
type Reading = { pushes: PushCmd[]; dispatches: StartCmd[]; writes: WriteCmd[]; dirs: string[]; looks: string[]; end: string }
// Counts the commands read: one with a later command after it may have worked although the
// whole call failed (`gh workflow run ci.yml && npm test`).
let cmdSeq = 0

// The HTTP method a gh api, curl or Invoke-RestMethod line names; '' when it names none.
function apiMethod(args: Word[]): string {
  for (let i = 0; i < args.length; i += 1) {
    const v = args[i]!.v
    if (/^(?:-X|--method|--request)$/.test(v) || /^-method$/i.test(v)) return String(args[i + 1]?.v ?? '').toUpperCase()
    const m = /^(?:-X|--method=|--request=)([A-Za-z]+)$/.exec(v)
    if (m) return m[1]!.toUpperCase()
  }
  return ''
}

const API_PROGRAMS = new Set(['gh', 'curl', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod'])
// repo: null for gh's own {owner}/{repo}, NO_DIR for a name the command computes.
function apiWrite(prog: string, args: Word[]): { kind: WriteKind; num: number; repo: string | null } | null {
  const data = prog === 'gh' ? /^(?:-[fF]|--field|--raw-field|--input)(?:$|=)/ : prog === 'curl' ? /^(?:-d|--data(?:-\w+)?|--json)(?:$|=)/ : null
  const method = apiMethod(args) || (data && args.some(w => data.test(w.v)) ? 'POST' : 'GET')
  if (!/^(?:POST|PUT|PATCH|DELETE)$/.test(method)) return null
  for (const w of args) {
    const m = /^(?:https?:\/\/api\.github\.com)?\/?repos\/([^/\s]+\/[^/\s]+)\/([^?\s]+)/.exec(w.v)
    if (!m) continue
    const repo = REPO_RE.test(m[1]!) ? m[1]! : /^(?:\{owner\}\/\{repo\}|:owner\/:repo)$/.test(m[1]!) ? null : NO_DIR
    const path = m[2]!
    const merge = /^pulls\/([^/]+)\/merge$/.exec(path)
    if (merge) return method === 'PUT' ? { kind: 'merge', num: Number(merge[1]) || 0, repo } : null
    if (/^pulls\/[^/]+$/.test(path) || (method === 'DELETE' && path.startsWith('git/refs/'))) return { kind: 'refresh', num: 0, repo }
    if (path === 'pulls') return { kind: 'create', num: 0, repo }
    if (/^(?:contents\/|merges$|git\/refs|releases$|merge-upstream$|pulls\/[^/]+\/update-branch$)/.test(path)) return { kind: 'runs', num: 0, repo }
    return null
  }
  return null
}

// Options of gh pr merge, close, reopen, ready and update-branch that take a value: it is not the PR.
const PR_VALUED = new Set(['-b', '--body', '-F', '--body-file', '-t', '--subject', '--match-head-commit', '-A', '--author-email', '-c', '--comment'])
// args: without -R and its value. target: the PR as typed (a number, a URL or its branch).
function ghWrite(args: Word[]): { kind: WriteKind; target: Word | null; auto: boolean; head: string; repo: string | null } | null {
  const a0 = args[0]?.v
  const a1 = args[1]?.v
  const has = (...names: string[]) => args.some(w => !w.q && names.includes(w.v))
  const out = (kind: WriteKind, more: { target?: Word | null; auto?: boolean; head?: string; repo?: string | null } = {}) => ({ kind, target: null, auto: false, head: '', repo: null, ...more })
  let target: Word | null = null
  for (let i = 2; i < args.length && !target; i += 1) {
    if (!args[i]!.q && args[i]!.v.startsWith('-')) {
      if (PR_VALUED.has(args[i]!.v)) i += 1
    } else target = args[i]!
  }
  if (a0 === 'run' && a1 === 'watch') return out('watch')
  if (a0 === 'pr') {
    if (a1 === 'checks') {
      // Its own options with a value: the word after them is not the PR.
      let pr: Word | null = null
      for (let i = 2; i < args.length && !pr; i += 1) {
        if (args[i]!.q || !args[i]!.v.startsWith('-')) pr = args[i]!
        else if (/^(?:-i|--interval|--json|-q|--jq|-t|--template)$/.test(args[i]!.v)) i += 1
      }
      return out('checks', { target: pr, auto: has('--watch') })
    }
    if (a1 === 'merge') return has('--disable-auto') ? out('refresh') : out('merge', { target, auto: has('--auto') })
    if (a1 === 'create' || a1 === 'new') {
      if (has('--dry-run', '--web', '-w')) return null
      const i = args.findIndex(w => w.v === '--head' || w.v === '-H')
      const head = i >= 0 ? args[i + 1] : undefined
      return out('create', { head: head && !head.x ? head.v.replace(/^[^:]+:/, '') : '' })
    }
    if (a1 === 'ready') return out(has('--undo') ? 'refresh' : 'runs', { target })
    if (a1 === 'reopen' || a1 === 'update-branch' || a1 === 'revert') return out('runs', { target })
    if (a1 === 'close' || a1 === 'edit') return out('refresh', { target: a1 === 'close' ? target : null })
  }
  if (a0 === 'release') {
    if (a1 === 'create') return has('--draft', '-d') ? null : out('runs')
    if (a1 === 'edit') return has('--draft=false') ? out('runs') : null
  }
  // With no repository named it updates the clone, not GitHub.
  if (a0 === 'repo' && a1 === 'sync' && target && !target.x && REPO_RE.test(target.v)) return out('runs', { repo: target.v })
  return null
}
const PR_URL = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i

// The index after the } that closes a PowerShell hashtable whose { came just before `from`;
// quoted text may hold braces.
function hashEnd(cmd: string, from: number): number {
  let depth = 1
  let j = from
  while (j < cmd.length && depth) {
    const ch = cmd[j]!
    if (ch === "'" || ch === '"') {
      j += 1
      while (j < cmd.length && cmd[j] !== ch) j += ch === '"' && cmd[j] === '`' ? 2 : 1
    } else if (ch === '{') depth += 1
    else if (ch === '}') depth -= 1
    j += 1
  }
  return j
}

// Interpreters that run a script given on their standard input.
const SCRIPT_RUNNERS = new Set(['python', 'python3', 'py', 'node', 'ruby', 'perl', 'php', 'deno', 'bun'])

// The command being read (the words since the last op) names an interpreter: a heredoc to it is a script.
function runsScript(out: Tok[]): boolean {
  let k = out.length
  while (k > 0 && !('op' in out[k - 1]!)) k -= 1
  return out.slice(k).some(t => !('op' in t) && !t.q && SCRIPT_RUNNERS.has(t.v.replace(/^.*[\\/]/, '').toLowerCase().replace(/\.exe$/, '')))
}

// The index after the "))" of a shell arithmetic expression ($((1<<4)) or ((n++))) whose "((" starts
// at `open`; -1 when it is a subshell in a subshell, a command in it (cd a; ...), or never closes.
function arithEnd(cmd: string, open: number): number {
  let depth = 0
  // A real expression is short and shallow: a run of "(((" or a long text with no ")" would
  // cost a walk to the end of the command for every "((" in it.
  const stop = Math.min(cmd.length, open + 1000)
  for (let j = open; j < stop; j += 1) {
    const c = cmd[j]
    if (c === '(') {
      depth += 1
      if (depth > 16) return -1
    } else if (c === ')') {
      depth -= 1
      if (depth === 1) {
        // The inner "(" closed: the outer one must close right after it.
        if (cmd[j + 1] !== ')') return -1
        // (The lookbehind keeps the word match from restarting inside a long identifier.)
        return /[;\n`]|\$\(|(?<![\w.-])[A-Za-z_][\w.-]*[ \t]+[A-Za-z.\/~_-]/.test(cmd.slice(open + 2, j)) ? -1 : j + 2
      }
    }
  }
  return -1
}

// The index after the body of a heredoc that starts at `i`: the line holding only its end word.
function heredocEnd(cmd: string, i: number, h: { end: string; tabs: boolean }): number {
  while (i < cmd.length) {
    const e = cmd.indexOf('\n', i)
    const line = cmd.slice(i, e < 0 ? cmd.length : e).replace(/\r$/, '')
    i = e < 0 ? cmd.length : e + 1
    if ((h.tabs ? line.replace(/^\t+/, '') : line) === h.end) break
  }
  return i
}

// The index after the ")" that closes a $( ) whose "(" came just before `from`, or -1. Quotes,
// comments and heredoc bodies inside it may hold parentheses and quotes of their own.
function substEnd(cmd: string, from: number, ps: boolean): number {
  const n = cmd.length
  if (!ps && cmd[from] === '(') {
    const a = arithEnd(cmd, from - 1)
    if (a >= 0) return a
  }
  const heredocs: Array<{ end: string; tabs: boolean }> = []
  let depth = 1
  let i = from
  while (i < n) {
    const c = cmd[i]!
    if (c === '\n') {
      i += 1
      for (const h of heredocs.splice(0)) i = heredocEnd(cmd, i, h)
    } else if (c === "'") {
      const j = cmd.indexOf("'", i + 1)
      i = j < 0 ? n : j + 1
    } else if (c === '"') {
      i += 1
      while (i < n && cmd[i] !== '"') {
        if (cmd[i] === (ps ? '`' : '\\')) i += 2
        else if (cmd[i] === '$' && cmd[i + 1] === '(') {
          i = substEnd(cmd, i + 2, ps)
          if (i < 0) return -1
        } else i += 1
      }
      i += 1
    } else if (c === (ps ? '`' : '\\')) i += 2
    else if (c === '#' && (i === from || /[\s;&|()]/.test(cmd[i - 1]!))) {
      while (i < n && cmd[i] !== '\n') i += 1
    } else if (!ps && c === '<' && cmd[i + 1] === '<') {
      // <<< is a here-string; << starts a heredoc whose body is text.
      const m = cmd[i + 2] === '<' ? null : /^<<(-?)[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|\\?([^\s;|&()<>'"]+))/.exec(cmd.slice(i, i + 200))
      if (m) heredocs.push({ end: m[2] ?? m[3] ?? m[4]!, tabs: m[1] === '-' })
      i += m ? m[0].length : cmd[i + 2] === '<' ? 3 : 2
    } else if (c === '(') {
      depth += 1
      i += 1
    } else if (c === ')') {
      depth -= 1
      i += 1
      if (!depth) return i
    } else i += 1
  }
  return -1
}

// The words of a command, in order, with ops (; && || | & newline ( ) $( ` { } and a function
// header "()") between them. v has its quotes and escapes removed; q: some part was quoted;
// x: a variable or $( ) in it, so its value is not known here.
function shellTokens(cmd: string, ps: boolean, depth = 0): Tok[] {
  // PowerShell takes curly quotes as quotes and a no-break space as a blank (same length, same positions).
  if (ps && /[ ‘-„]/.test(cmd)) {
    cmd = cmd.replace(/[“-„]/g, '"').replace(/[‘-‛]/g, "'").replace(/ /g, ' ')
  }
  const out: Tok[] = []
  const n = cmd.length
  const heredocs: Array<{ end: string; tabs: boolean; script: boolean }> = []
  let i = 0
  let closes = true
  const word = (): Word => {
    let v = ''
    let q = false
    let x = false
    const subs: string[] = []
    while (i < n) {
      const c = cmd[i]!
      if (' \t\r\n;|&()<>'.includes(c)) break
      if (ps && (c === '{' || c === '}')) break
      if (c === '$' && cmd[i + 1] === '(') break
      if (c === '`' && !ps) break
      if (c === '\\' && !ps) {
        const e = cmd[i + 1]
        if (e === '\n') i += 2
        // Only these escapes: a Windows path (C:\Users\x) keeps its backslashes.
        else if (e !== undefined && ' "\'$`\\;&|()<>#'.includes(e)) {
          v += e
          q = true
          i += 2
        } else {
          v += c
          i += 1
        }
      } else if (c === '`') {
        // PowerShell's escape character.
        v += cmd[i + 1] ?? ''
        q = true
        i += 2
      } else if (c === "'") {
        const j = cmd.indexOf("'", i + 1)
        const end = j < 0 ? n : j
        v += cmd.slice(i + 1, end)
        q = true
        i = end + 1
      } else if (c === '"') {
        let j = i + 1
        let s = ''
        while (j < n && cmd[j] !== '"') {
          const d = cmd[j]!
          const e = cmd[j + 1]
          if (!ps && d === '\\' && e !== undefined && '"\\$`\n'.includes(e)) {
            if (e !== '\n') s += e
            j += 2
            continue
          }
          if (ps && d === '`' && e !== undefined) {
            s += e
            j += 2
            continue
          }
          // "$(cat <<'EOF' ... EOF)": the command inside has quotes and a heredoc of its own.
          if (d === '$' && e === '(' && closes) {
            const k = substEnd(cmd, j + 2, ps)
            if (k >= 0) {
              s += cmd.slice(j, k)
              // The command inside runs: it is read after this word.
              subs.push(cmd.slice(j + 2, k - 1))
              j = k
              x = true
              continue
            }
            // One that never closes: the others after it will not either (no walk to the end for each).
            closes = false
          }
          // "`git push`": the same, closed by the next backtick that is not escaped.
          if (!ps && d === '`') {
            let k = j + 1
            while (k < n && cmd[k] !== '`') k += cmd[k] === '\\' ? 2 : 1
            if (k < n) {
              s += cmd.slice(j, k + 1)
              subs.push(cmd.slice(j + 1, k).replace(/\\([`$\\])/g, '$1'))
              j = k + 1
              x = true
              continue
            }
          }
          if ((d === '$' && e !== undefined && /[\w({?@*#!$-]/.test(e)) || (!ps && d === '`')) x = true
          s += d
          j += 1
        }
        v += s
        q = true
        i = j + 1
      } else if (!ps && c === '$' && cmd[i + 1] === "'") {
        // ANSI-C quoting $'it\'s': a backslash escapes the quote.
        let j = i + 2
        while (j < n && cmd[j] !== "'") {
          const e = cmd[j + 1]
          if (cmd[j] === '\\' && e !== undefined) {
            v += '\'"\\'.includes(e) ? e : cmd[j] + e
            j += 2
          } else {
            v += cmd[j]
            j += 1
          }
        }
        q = true
        i = j + 1
      } else if (c === '$') {
        const e = cmd[i + 1]
        if (e === '{') {
          const k = cmd.indexOf('}', i)
          // ${name} is $name with braces: keep the name so a variable set earlier is replaced.
          const braced = k < 0 || k - i > 80 ? '' : cmd.slice(i, k + 1)
          v += /^\$\{(?:env:)?\w+\}$/.test(braced) ? braced : '$'
          i = k < 0 ? n : k + 1
          x = true
        } else {
          if (e !== undefined && /[\w?@*#!$-]/.test(e)) x = true
          i += 1
          v += '$'
        }
      } else {
        v += c
        i += 1
      }
    }
    return subs.length ? { v, q, x, subs } : { v, q, x }
  }
  while (i < n) {
    const c = cmd[i]!
    if (c === '\n') {
      const at = out.length
      out.push({ op: '\n' })
      i += 1
      // Heredoc bodies start on the next line: a script written to a file is not run.
      const scripts: string[] = []
      for (const h of heredocs.splice(0)) {
        const from = i
        let stop = n
        while (i < n) {
          const e = cmd.indexOf('\n', i)
          const line = cmd.slice(i, e < 0 ? n : e).replace(/\r$/, '')
          const here = i
          i = e < 0 ? n : e + 1
          if ((h.tabs ? line.replace(/^\t+/, '') : line) === h.end) {
            stop = here
            break
          }
        }
        if (h.script) scripts.push(cmd.slice(from, stop))
      }
      // A script given to an interpreter on its input (python - <<EOF) runs: it is read as an argument.
      if (scripts.length) out.splice(at, 0, { v: scripts.join('\n'), q: true, x: false })
      continue
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      i += 1
      continue
    }
    // A line continuation.
    if (!ps && c === '\\' && cmd[i + 1] === '\n') {
      i += 2
      continue
    }
    if (ps && c === '`' && (cmd[i + 1] === '\n' || (cmd[i + 1] === '\r' && cmd[i + 2] === '\n'))) {
      i += cmd[i + 1] === '\n' ? 2 : 3
      continue
    }
    // A PowerShell block comment <# ... #>: an apostrophe in it opens no quote, git push in it runs nothing.
    if (ps && c === '<' && cmd[i + 1] === '#') {
      const e = cmd.indexOf('#>', i + 2)
      i = e < 0 ? n : e + 2
      continue
    }
    if (c === '#') {
      while (i < n && cmd[i] !== '\n') i += 1
      continue
    }
    // A PowerShell hashtable @{ ... } is data (-Headers @{...} before -Uri), not blocks to run.
    if (ps && c === '@' && cmd[i + 1] === '{') {
      i = hashEnd(cmd, i + 2)
      out.push({ v: '@{}', q: true, x: false })
      continue
    }
    // A PowerShell here-string: its body is text.
    if (ps && c === '@' && (cmd[i + 1] === "'" || cmd[i + 1] === '"') && /^[ \t]*\r?\n/.test(cmd.slice(i + 2, i + 40))) {
      const close = cmd.indexOf(`\n${cmd[i + 1]}@`, i + 2)
      i = close < 0 ? n : close + 3
      out.push({ v: '', q: true, x: false })
      continue
    }
    // PowerShell's *> redirects every stream like >.
    if (ps && c === '*' && cmd[i + 1] === '>') {
      i += 1
      continue
    }
    // A redirection takes the word after it (2>&1 and >&2 carry their target).
    const r =/^(?:\d+|&)?(?:<<<|<<-|<<|>>|>&|>\||<&|>|<)/.exec(cmd.slice(i, i + 8))
    if (r) {
      i += r[0].length
      const op = r[0].replace(/^(?:\d+|&)/, '')
      if (op === '>&' || op === '<&') {
        while (i < n && !' \t\r\n;|&()'.includes(cmd[i]!)) i += 1
        continue
      }
      while (i < n && (cmd[i] === ' ' || cmd[i] === '\t')) i += 1
      const target = word()
      if ((op === '<<' || op === '<<-') && target.v) heredocs.push({ end: target.v, tabs: op === '<<-', script: runsScript(out) })
      continue
    }
    if (c === '&' || c === '|') {
      const two = cmd[i + 1] === c
      out.push({ op: two ? c + c : c })
      i += two ? 2 : 1
      continue
    }
    if (c === ';') {
      out.push({ op: ';' })
      i += 1
      continue
    }
    // ((n = 1<<4)): arithmetic, not a heredoc or commands.
    if (!ps && c === '(' && cmd[i + 1] === '(' && (!out.length || 'op' in out[out.length - 1]!)) {
      const a = arithEnd(cmd, i)
      if (a >= 0) {
        i = a
        continue
      }
    }
    if (c === '(') {
      const m = /^\(\s*\)/.exec(cmd.slice(i, i + 40))
      out.push({ op: m ? 'fn' : '(' })
      i += m ? m[0].length : 1
      continue
    }
    if (c === ')') {
      out.push({ op: ')' })
      i += 1
      continue
    }
    if (c === '$' && cmd[i + 1] === '(') {
      out.push({ op: '$(' })
      // $((1<<4)): arithmetic, a value of unknown content like any $( ).
      const a = !ps && cmd[i + 2] === '(' ? arithEnd(cmd, i + 1) : -1
      if (a >= 0) out.push({ op: ')' })
      i = a >= 0 ? a : i + 2
      continue
    }
    if (c === '`' && !ps) {
      out.push({ op: '`' })
      i += 1
      continue
    }
    if (ps && (c === '{' || c === '}')) {
      out.push({ op: c })
      i += 1
      continue
    }
    const before = i
    const w = word()
    if (!w.q && (w.v === '{' || w.v === '}')) out.push({ op: w.v })
    else if (i > before) {
      out.push(w)
      // out="$(git push)": the command inside the quotes is read like an unquoted $( ). Nested
      // ones are read to a few levels, so a long chain of them costs no quadratic walk.
      if (depth < 4) {
        for (const s of w.subs ?? []) out.push({ op: '$(' }, ...shellTokens(s, ps, depth + 1), { op: ')' })
      }
    } else i += 1
  }
  return out
}

// Folds . and .. ("web/.." is the folder itself; the drive or the leading / stays).
function foldDots(p: string, abs: boolean): string {
  const out: string[] = []
  // A UNC path (//srv/share) keeps its two leading slashes.
  const s = slashed(p)
  const unc = /^\/\/[^/]/.test(s)
  for (const part of (unc ? s.slice(1) : s).split('/')) {
    if (part === '.' || (part === '' && out.length)) continue
    if (part === '..' && out.length > (abs ? 1 : 0) && out[out.length - 1] !== '..') out.pop()
    else out.push(part)
  }
  return (unc ? '/' : '') + (out.join('/') || (abs ? '/' : ''))
}

// Where `cd to` leads from base: '' is the chat's root, a relative path is relative to it.
function joinDir(base: string, to: string): string {
  // A path this long is no folder: stop growing it (a thousand "-C a" would cost a quadratic walk).
  if (base === NO_DIR || base.length + to.length > 2048) return NO_DIR
  const p = winPath(to)
  if (!p) return base
  if (isAbs(p)) return foldDots(p, true)
  return foldDots(base ? `${base}/${p}` : p, isAbs(base))
}

// Words a command may start with that only wrap the real one: the options (and counted
// positionals) they take are skipped.
const WRAPPERS: Record<string, { args: string[]; pos: number }> = {
  env: { args: ['-u', '-C', '-S'], pos: 0 },
  time: { args: [], pos: 0 },
  command: { args: [], pos: 0 },
  builtin: { args: [], pos: 0 },
  exec: { args: ['-a'], pos: 0 },
  nohup: { args: [], pos: 0 },
  setsid: { args: [], pos: 0 },
  stdbuf: { args: [], pos: 0 },
  nice: { args: ['-n'], pos: 0 },
  sudo: { args: ['-u', '-g', '-C', '-p', '-h', '-r', '-t'], pos: 0 },
  doas: { args: ['-u', '-C'], pos: 0 },
  timeout: { args: ['-s', '-k'], pos: 1 },
  xargs: { args: ['-I', '-n', '-L', '-P', '-d', '-E', '-s', '-a'], pos: 0 },
}
const SHELL_KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!'])
// Builtins that set variables: export d=sub, declare -x d=sub, local d=sub.
const DECLARE_WORDS = new Set(['export', 'declare', 'typeset', 'local', 'readonly'])
// Common parameters of a PowerShell cmdlet that take a value (-ErrorAction Stop): the value is not the folder.
const PS_VALUED = /^-(?:erroraction|ea|warningaction|wa|informationaction|ia|errorvariable|ev|warningvariable|wv|informationvariable|iv|outvariable|ov|outbuffer|ob|pipelinevariable|pv|stackname)$/i

// gh given a GitHub Enterprise host (GH_HOST, -R host/owner/name, a URL): api.github.com knows
// nothing of it, and the chat's own repository is not the one it starts a run in.
function otherHost(text: string, ghHost?: string, ghRepo?: string): boolean {
  const github = (h: string) => /^(?:www\.)?github\.com$/i.test(h)
  if (ghHost && !github(ghHost)) return true
  // -R is case-sensitive: gh workflow run takes -r for a branch (feature/a/b).
  const flag = /(?:^|\s)(?:-R|--repo)[\s=]+["']?(\S+)/.exec(text)?.[1]
  for (const r of [flag, ghRepo]) {
    const host = r ? /^(?:https?:\/\/)?(?:([^/]+)\/)?[^/]+\/[^/]+/i.exec(r)?.[1] : undefined
    if (host && !github(host)) return true
  }
  return false
}
const CD_WORDS = new Set(['cd', 'chdir', 'set-location', 'sl', 'pushd', 'push-location', 'popd', 'pop-location'])
// Programs that carry a URL to GitHub's API on their command line.
const URL_PROGRAMS = new Set(['gh', 'curl', 'wget', 'http', 'https', 'xh', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod', 'python', 'python3', 'py', 'node', 'ruby', 'perl', 'php', 'deno', 'bun'])
// A run or job id may be a variable ($id, ${RUN}, {} of xargs, $(gh run list ...)): not only digits.
// The three id alternatives start with different characters, so nothing is tried twice.
const ANY_ID = String.raw`(?:[^/\s$]|\$(?!\()|\$\([^)]*\))+`
const DISPATCH_URL = new RegExp(String.raw`(?:^|[\s"'/])(?:actions/workflows/[^/\s]+/dispatches|actions/runs/${ANY_ID}/(?:rerun|rerun-failed-jobs)|actions/jobs/${ANY_ID}/rerun|repos/[\w.-]+/[\w.-]+/dispatches)`)

// The words of a command line a program was given, back as text to read again (one word is
// the whole line already: cmd /c "cd x && git push").
const rejoin = (ws: Word[]) =>
  ws.length === 1 ? ws[0]!.v : ws.map(w => (w.q ? `"${w.v.replace(w.x ? /[`"]/g : /[`"$]/g, '`$&')}"` : w.v)).join(' ')

// Parameters of Start-Process: those that take a value, and the switches (-Wait ...).
const START_VALUED = ['filepath', 'argumentlist', 'workingdirectory', 'verb', 'windowstyle', 'redirectstandardinput', 'redirectstandardoutput', 'redirectstandarderror', 'credential', 'environment']
const START_PARAMS = [...START_VALUED, 'wait', 'nonewwindow', 'passthru', 'usenewenvironment', 'loaduserprofile']

// The name of a Start-Process parameter, whole or shortened (-Work), as one of START_PARAMS.
function startParam(w: Word, names: string[]): string | undefined {
  const n = !w.q && w.v.startsWith('-') ? w.v.slice(1).toLowerCase() : ''
  if (n === 'args') return 'argumentlist'
  // One or two letters (-q, -C) are more likely the options of the program started.
  const hits = n.length >= 3 ? names.filter(f => f.startsWith(n)) : []
  return hits.length === 1 ? hits[0] : undefined
}

// What `start` (cmd) or Start-Process runs, and in which folder (null: the same one).
function launched(args: Word[]): { text: string; dir: string | null } {
  let dir: string | null = null
  if (args.some(w => startParam(w, START_PARAMS))) {
    // Start-Process: a file path, its -ArgumentList (a list "push","-q" or one string), -WorkingDirectory.
    let file = ''
    let list = ''
    for (let k = 0; k < args.length; k += 1) {
      const w = args[k]!
      const p = startParam(w, START_VALUED)
      const next = args[k + 1]
      if (p && next) {
        k += 1
        if (p === 'filepath') file = next.q && /\s/.test(next.v) ? `"${next.v}"` : next.v
        else if (p === 'argumentlist') list = next.x ? '$' : /\s/.test(next.v) ? next.v : next.v.split(',').join(' ')
        else if (p === 'workingdirectory') dir = next.x ? NO_DIR : next.v
      } else if (!file && !w.v.startsWith('-')) file = w.q && /\s/.test(w.v) ? `"${w.v}"` : w.v
    }
    return { text: `${file} ${list}`, dir }
  }
  // cmd: start ["title"] [/d folder] [/wait ...] command
  let k = args[0]?.q ? 1 : 0
  for (; k < args.length; k += 1) {
    const w = args[k]!
    if (w.q || !/^\/{1,2}[A-Za-z]/.test(w.v)) break
    const v = w.v.replace(/^\/{1,2}/, '')
    if (/^d$/i.test(v)) {
      const next = args[++k]
      dir = !next || next.x ? NO_DIR : next.v
    } else if (/^d./i.test(v)) dir = v.slice(1)
    else if (/^(?:node|affinity)$/i.test(v)) k += 1
  }
  return { text: rejoin(args.slice(k)), dir }
}

// `$deploy = {` or `$deploy={`: the block is stored in a variable, not run here.
function storesBlock(words: Word[]): boolean {
  const [a, b] = words
  if (!a) return false
  if (words.length === 1) return /^\$\w+=$/.test(a.v)
  return words.length === 2 && !!b && !b.q && b.v === '=' && /^\$\w+$/.test(a.v)
}

// A dry run (--dry-run, or -n of git push) named in text the reader cannot unwrap (a script, a
// variable holding git): git prints the same ref lines as for a real push, so the flag is the
// only sign. --dry-run counts anywhere (a script takes it too), -n only after "push" when git is named.
function dryRunText(cmd: string, ps: boolean): boolean {
  let pushed = false
  let git = false
  const toks = shellTokens(cmd, ps)
  for (const t of toks) if (!('op' in t) && t.v.split(/[\s,]+/).some(p => /^git(?:\.exe)?$/i.test(p.replace(/^.*[\\/]/, '')))) git = true
  // A script run with --dry-run (or -WhatIf, -DryRun) is a dry run whatever it calls inside; DRY_RUN=1
  // only counts when the command does not name git, which ignores it and pushes for real.
  let soft = false
  let gitHere = false
  for (const t of toks) {
    if ('op' in t) {
      if (soft && !gitHere) return true
      pushed = soft = gitHere = false
      continue
    }
    for (const p of t.v.split(/[\s,]+/)) {
      if (/^git(?:\.exe)?$/i.test(p.replace(/^.*[\\/]/, ''))) gitHere = true
      if (p === 'push') pushed = true
      // A script's own flag (deploy.py --dry-run, ship.ps1 -DryRun) passes it on to git push.
      else if (/^(?:--dry-run|-dry-?run)$/i.test(p) || (ps && /^-whatif$/i.test(p))) return true
      else if (/^DRY_?RUN=(?:1|true|yes)$/i.test(p)) soft = true
      else if (pushed && git && /^-[a-z]*n[a-z]*$/.test(p)) return true
    }
  }
  return soft && !gitHere
}

// Programs that only print or search text: what they show may be a push transcript (a README,
// test source) with no push behind it.
const VIEWERS = new Set(['cat', 'bat', 'type', 'head', 'tail', 'less', 'more', 'nl', 'tac', 'wc', 'sort', 'uniq', 'cut', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'findstr', 'sed', 'echo', 'printf', 'ls', 'dir', 'cd', 'pushd', 'popd', 'pwd', 'true', 'get-content', 'gc', 'select-string', 'sls', 'select-object', 'select', 'where-object', 'write-output', 'write-host', 'out-string', 'get-childitem', 'gci', 'set-location', 'sl',
  // More printers: a program that only prints a file or a web page, or filters text. The commands
  // inside a pipeline or a { } block are read on their own (a push there still counts).
  'awk', 'gawk', 'mawk', 'jq', 'yq', 'tee', 'tr', 'rev', 'fold', 'fmt', 'column', 'paste', 'diff', 'cmp', 'od', 'xxd', 'hexdump', 'strings', 'base64', 'zcat', 'bzcat', 'xzcat', 'unzip', 'curl', 'wget', 'http', 'xh',
  'foreach-object', 'foreach', '%', '?', 'format-list', 'fl', 'format-table', 'ft', 'out-host', 'tee-object', 'measure-object', 'sort-object', 'convertfrom-json', 'convertto-json', 'invoke-webrequest', 'iwr', 'invoke-restmethod', 'irm', 'get-clipboard'])
const GIT_VIEWS = new Set(['show', 'log', 'diff', 'blame', 'grep', 'reflog', 'cat-file', 'status', 'ls-files', 'shortlog', 'stash', 'notes', 'format-patch', 'rev-parse', 'rev-list', 'describe', 'ls-tree', 'show-ref', 'branch', 'tag', 'config'])

// True when every command of the text is one of those: it cannot have pushed anything. Any
// word not known leaves it false.
function readsOnly(cmd: string, ps: boolean): boolean {
  let mode: '' | 'git' | 'ok' = ''
  let skip = false
  let seen = false
  for (const t of shellTokens(cmd, ps)) {
    if ('op' in t) {
      if (mode === 'git') return false
      mode = ''
      skip = false
      continue
    }
    if (mode === 'ok') continue
    if (mode === 'git') {
      // git -C <dir> log: the options before the subcommand, and what they take.
      if (skip) skip = false
      else if (/^-[Cc]$|^--(?:git-dir|work-tree|namespace)$/.test(t.v)) skip = true
      else if (!t.v.startsWith('-')) {
        if (!GIT_VIEWS.has(t.v)) return false
        mode = 'ok'
      }
      continue
    }
    if (!ps && /^[A-Za-z_]\w*=/.test(t.v)) continue
    const w = t.v.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase()
    // { $_ } in a pipeline just prints the item (a word after it, as in `$_ = git push`, is read on).
    if (ps && /^\$(?:_|psitem)(?:\.\w+)*$/.test(w)) {
      seen = true
      continue
    }
    if (w === 'git') mode = 'git'
    else if (VIEWERS.has(w)) mode = 'ok'
    else return false
    seen = true
  }
  return seen && mode !== 'git'
}

// Every git push and every workflow start of a command, each with the folder it runs in.
// start: the folder the command begins in.
function readShell(cmd: string, ps: boolean, depth = 0, start = ''): Reading {
  const res: Reading = { pushes: [], dispatches: [], writes: [], dirs: [], looks: [], end: start }
  // for r in a b: what $r stands for in the loop's body.
  const loops = new Map<string, string[]>()
  let cwd = start
  let words: Word[] = []
  const stack: Array<{ op: string; saved: string; words: Word[] }> = []
  const dirStack: string[] = []
  // A function header was read: its body is defined here, not run.
  let func = false
  let skip = 0
  const note = (d: string) => {
    if (d && d !== NO_DIR && res.dirs.length < 8 && !res.dirs.includes(d)) res.dirs.push(d)
  }
  const look = (d: string) => {
    if (d !== NO_DIR && res.looks.length < MAX_LOCAL && !res.looks.includes(d)) res.looks.push(d)
  }
  const merge = (r: Reading) => {
    res.pushes.push(...r.pushes.slice(0, Math.max(0, MAX_CMDS - res.pushes.length)))
    res.dispatches.push(...r.dispatches.slice(0, Math.max(0, MAX_CMDS - res.dispatches.length)))
    res.writes.push(...r.writes.slice(0, Math.max(0, MAX_CMDS - res.writes.length)))
    for (const d of r.dirs) note(d)
    for (const d of r.looks) look(d)
  }

  const gitCmd = (args: Word[], env: Map<string, string>) => {
    let dir = cwd
    let gd = env.get('GIT_DIR')
    let wt = env.get('GIT_WORK_TREE')
    const val = (w: Word | undefined) => (!w || w.x ? NO_DIR : w.v)
    let j = 0
    for (; j < args.length; j += 1) {
      const v = args[j]!.v
      if (v === '-C') {
        const t = args[++j]
        dir = !t || t.x ? NO_DIR : joinDir(dir, t.v)
      } else if (v === '-c' || v === '--namespace' || v === '--exec-path') j += 1
      else if (v === '--git-dir') gd = val(args[++j])
      else if (v === '--work-tree') wt = val(args[++j])
      else if (v.startsWith('--git-dir=')) gd = args[j]!.x ? NO_DIR : v.slice(10)
      else if (v.startsWith('--work-tree=')) wt = args[j]!.x ? NO_DIR : v.slice(12)
      else if (!v.startsWith('-') || v === '-') break
    }
    if (wt !== undefined) dir = wt === NO_DIR ? NO_DIR : joinDir(dir, wt)
    else if (gd !== undefined) dir = gd === NO_DIR ? NO_DIR : joinDir(dir, gd.replace(/(?:^|[\\/])\.git[\\/]*$/, ''))
    const sub = args[j]
    if (sub && !sub.x && LOCAL_GIT.has(sub.v)) look(dir)
    if (sub?.v !== 'push' || sub.x) return
    // Flags of the push itself: -n / --dry-run and --help send nothing to GitHub.
    let stop = false
    let remote: string | null = null
    let rest = false
    // Deleting a branch starts no run: --delete, -d, or only :ref refspecs.
    let del = false
    const refs: string[] = []
    let computed = false
    for (let m = j + 1; m < args.length; m += 1) {
      const w = args[m]!
      const v = w.v
      if (!rest && v === '--') rest = true
      else if (!rest && v.startsWith('--')) {
        const eq = v.indexOf('=')
        const name = eq < 0 ? v : v.slice(0, eq)
        if (name === '--dry-run' || name === '--help') stop = true
        else if (name === '--delete') del = true
        else if (name === '--repo') remote = eq < 0 ? val(args[++m]) : w.x ? NO_DIR : v.slice(eq + 1)
        else if (eq < 0 && (name === '--push-option' || name === '--receive-pack' || name === '--exec' || name === '--recurse-submodules')) m += 1
      } else if (!rest && v.length > 1 && v.startsWith('-')) {
        // Short flags may be glued (-vn); -o takes a value.
        for (let q = 1; q < v.length && /[A-Za-z]/.test(v[q]!); q += 1) {
          if (v[q] === 'n' || v[q] === 'h') stop = true
          else if (v[q] === 'd') del = true
          else if (v[q] === 'o') {
            if (q === v.length - 1) m += 1
            break
          }
        }
      } else if (remote === null) remote = w.x ? NO_DIR : v
      else {
        refs.push(v)
        if (w.x) computed = true
      }
    }
    if (del || (refs.length && refs.every(r => r.startsWith(':')))) stop = true
    // A command with thousands of pushes is no real command: read the first ones only.
    // One plain target of a push by URL: `git push <url> feat`, `git push <url> HEAD:main`.
    const to = refs.length === 1 && !computed && remote && /:\/\/|@/.test(remote) ? refs[0]!.replace(/^\+/, '').replace(/^.*:/, '').replace(/^refs\/heads\//, '') : ''
    const branch = to && to !== 'HEAD' && !/^refs\/|^v?\d+\.|[*~^]/.test(to) ? to : null
    if (res.pushes.length < MAX_CMDS) res.pushes.push({ dir, remote, stop, branch })
    note(dir)
  }

  const moveDir = (prog: string, args: Word[]) => {
    if (prog === 'popd' || prog === 'pop-location') {
      cwd = dirStack.pop() ?? NO_DIR
      note(cwd)
      return
    }
    if (prog === 'pushd' || prog === 'push-location') dirStack.push(cwd)
    // In PowerShell any -Switch (-PassThru, -Path, -LiteralPath) is a parameter, not the folder.
    // -ErrorAction Stop skips its value; -Path:C:\x names the folder in one word.
    let t: Word | undefined
    for (let m = 0; m < args.length && !t; m += 1) {
      const a = args[m]!
      const glued = ps ? /^-(?:path|literalpath|lp):([\s\S]*)$/i.exec(a.v) : null
      if (glued) t = { v: glued[1]!, q: true, x: a.x }
      else if (ps && !a.q && PS_VALUED.test(a.v)) m += 1
      else if (a.q || !(/^(?:-p|-l|-e|-@|--|\/d|-path|-literalpath)$/i.test(a.v) || (ps && /^-[a-z]\w*$/i.test(a.v)))) t = a
    }
    // A bare cd goes home in a shell; in PowerShell it stays.
    if (!t) cwd = ps ? cwd : joinDir(cwd, '~')
    else cwd = t.x || t.v === '-' ? NO_DIR : joinDir(cwd, t.v)
    note(cwd)
  }

  // Variables the command set earlier ($d = "C:\x" in PowerShell, d=/c/x in a shell): a word
  // that is just that variable has its value.
  const vars = new Map<string, string>()
  const varKey = (name: string) => (ps ? name.toLowerCase() : name)
  // The home folder is known without being set here ($HOME, $env:USERPROFILE); winPath expands ~.
  for (const name of ps ? ['home', 'env:home', 'env:userprofile'] : ['HOME', 'USERPROFILE']) vars.set(name, '~')
  // What the commands after `export X=1` or `$env:X = 1` get in their environment (PowerShell names are upper-cased).
  const exported = new Map<string, string>()
  const setEnv = (name: string, val: string | null) => {
    const m = ps ? /^env:(\w+)$/i.exec(name) : null
    if (!m) return
    if (val === null) exported.delete(m[1]!.toUpperCase())
    else exported.set(m[1]!.toUpperCase(), val)
  }
  // PowerShell names a variable of the environment $env:NAME.
  // ${name} is $name with braces.
  const varOne = ps ? /^\$(?:\{((?:env:)?\w+)\}|((?:env:)?\w+))$/i : /^\$(?:\{(\w+)\}|(\w+))$/
  const varAll = ps ? /\$(?:\{((?:env:)?\w+)\}|((?:env:)?\w+))/gi : /\$(?:\{(\w+)\}|(\w+))/g
  const subst = (w: Word): Word => {
    const m = w.x ? varOne.exec(w.v) : null
    const val = m ? vars.get(varKey((m[1] ?? m[2])!)) : undefined
    if (w.x && !m) {
      // "…/repos/$repo/…": a word with variables inside has a value when every one is known.
      let known = true
      const v = w.v.replace(varAll, (s, braced: string | undefined, bare: string | undefined) => {
        const k = vars.get(varKey((braced ?? bare)!))
        if (k === undefined) known = false
        return k ?? s
      })
      return known && v !== w.v && !/\$[\w({?@*#!$-]/.test(v) ? { v, q: w.q, x: false } : w
    }
    return val === undefined ? w : { v: val, q: w.q, x: false }
  }
  // export d=sub, declare -x d=sub, local d=sub: the variable is set; export (or -x) also hands it
  // to the commands that follow (GH_REPO for gh).
  const declare = (kind: string, args: Word[]) => {
    let out = kind === 'export'
    for (const w of args) {
      if (!w.q && /^[-+]\w+$/.test(w.v)) {
        if (w.v.startsWith('-') && w.v.includes('x')) out = true
        continue
      }
      const a = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.v)
      if (!a) continue
      if (w.x) vars.delete(a[1]!)
      else vars.set(a[1]!, a[2]!)
      if (out) exported.set(a[1]!, w.x ? NO_DIR : a[2]!)
    }
  }
  const simple = (all: Word[]) => {
    // PowerShell: $v = value, $v=value, $v += more, $v = command args.
    // $env:NAME is a variable too (kept as "env:name"): the programs started later see it.
    const head = ps ? /^\$((?:env:)?\w+)(?:([+\-*/%]?=)([\s\S]*))?$/i.exec(all[0]!.v) : null
    const spaced = head && !head[2] && all[1] && !all[1].q ? /^[+\-*/%]?=$/.exec(all[1].v) : null
    if (head && (head[2] || spaced)) {
      const op = head[2] ?? spaced![0]
      const rest = head[2] ? (head[3] ? [{ v: head[3], q: all[0]!.q, x: head[3].includes('$') }, ...all.slice(1)] : all.slice(1)) : all.slice(2)
      const one = rest.length === 1 ? subst(rest[0]!) : null
      // One plain value ("C:\x", a path) is remembered; a command name (Get-Location), a
      // longer expression or += leaves the value unknown, never the old one.
      if (op === '=' && one && !one.x && (one.q || !/^[A-Za-z][\w-]*$/.test(one.v))) {
        vars.set(varKey(head[1]!), one.v)
        setEnv(head[1]!, one.v)
      } else {
        vars.delete(varKey(head[1]!))
        setEnv(head[1]!, null)
        // $r = git push ...: what follows = is a command that runs here.
        if (op === '=' && rest.length) simple(rest)
      }
      return
    }
    const ws = all.map(subst)
    if (!ps && ws[0]!.v === 'for' && ws[2]?.v === 'in') {
      const vals = ws.slice(3)
      vars.delete(ws[1]!.v)
      loops.delete(ws[1]!.v)
      if (vals.length && vals.every(w => !w.x)) loops.set(ws[1]!.v, vals.map(w => w.v))
      return
    }
    if (!/^(?:done|fi|esac|\}|\))$/.test(ws[0]!.v)) cmdSeq += 1
    const env = new Map<string, string>(exported)
    const assigned: Array<[string, string | null]> = []
    // env -C dir / --chdir=dir: the folder the wrapped command runs in.
    let wd: string | null = null
    let k = 0
    for (; k < ws.length; k += 1) {
      const w = ws[k]!
      const a = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.v)
      if (a) {
        env.set(a[1]!, w.x ? NO_DIR : a[2]!)
        assigned.push([a[1]!, w.x ? null : a[2]!])
        continue
      }
      if (w.q || w.x) break
      if (!ps && DECLARE_WORDS.has(w.v)) {
        declare(w.v, ws.slice(k + 1))
        return
      }
      const f = w.v.toLowerCase()
      if (SHELL_KEYWORDS.has(f)) continue
      const spec = WRAPPERS[f]
      if (!spec) break
      let j = k + 1
      while (j < ws.length && !ws[j]!.q && ws[j]!.v.startsWith('-')) {
        const o = ws[j]!
        const dir = f === 'env' ? (/^(?:-C|--chdir)$/.test(o.v) ? ws[j + 1] : o.v.startsWith('--chdir=') ? { ...o, v: o.v.slice(8) } : undefined) : undefined
        if (dir) wd = dir.x ? NO_DIR : joinDir(wd ?? cwd, dir.v)
        j += spec.args.includes(o.v) || (f === 'env' && o.v === '--chdir') ? 2 : 1
      }
      k = j + spec.pos - 1
    }
    const p = ws[k]
    // A line of assignments only (d=/c/x): the variables stay for the next commands.
    if (!p && !ps) for (const [name, val] of assigned) val === null ? vars.delete(name) : vars.set(name, val)
    if (!p || p.x) return
    const prog = p.v.replace(/^.*[\\/]/, '').toLowerCase().replace(/\.exe$/, '')
    const args = ws.slice(k + 1)
    // The wrapped command runs in the folder of env -C; the next one does not.
    const outer = cwd
    if (wd !== null) cwd = wd
    if (CD_WORDS.has(prog)) moveDir(prog, args)
    else if (prog === 'git') gitCmd(args, env)
    else if (prog === 'export' && !ps) {
      // export NAME=value: the programs started later see it (gh reads GH_REPO).
      for (const w of args) {
        const a = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(w.v)
        if (a) w.x ? exported.delete(a[1]!) : exported.set(a[1]!, a[2]!)
      }
    } else {
      const text = args.map(w => w.v).join(' ')
      // gh takes -R / --repo before the subcommand too (gh workflow -R o/n run ci.yml).
      const repoFlag = (w: Word | undefined) => !!w && !w.q && /^(?:-R|--repo)$/.test(w.v)
      // -Ro/r and --repo=o/r carry the value in the same word.
      const glued = (w: Word) => (w.q ? null : (/^(?:--repo=|-R=?)(.+)$/.exec(w.v)?.[1] ?? null))
      const sub = prog === 'gh' ? args.filter((w, m) => !(repoFlag(w) || repoFlag(args[m - 1]) || glued(w))) : args
      // A word as it stands, or once per value of the loop variable in it; [] when it cannot be known.
      const spell = (w: Word): string[] => {
        if (!w.x) return [w.v]
        for (const [name, vals] of loops) {
          const re = new RegExp(`\\$(?:\\{${name}\\}|${name}\\b)`, 'g')
          if (re.test(w.v)) return vals.map(v => w.v.replace(re, () => v)).filter(v => !v.includes('$'))
        }
        return []
      }
      // The repositories -R names. Null: no -R. A value that cannot be read ({}, $_, $(...)) is
      // NO_DIR: the chat's own repository would be a wrong guess.
      const flagged = (): string[] | null => {
        if (prog !== 'gh') return null
        const i = args.findIndex(w => repoFlag(w) || glued(w))
        if (i < 0) return null
        const at = args[i]!
        const word = repoFlag(at) ? args[i + 1] : { ...at, v: glued(at)! }
        const names = (word ? spell(word) : []).map(v => v.replace(/^(?:https?:\/\/)?(?:www\.)?github\.com\//i, '').replace(/(?:\.git)?\/?$/, '')).filter(v => REPO_RE.test(v))
        return names.length ? names : [NO_DIR]
      }
      const a0 = sub[0]?.v
      const a1 = sub[1]?.v
      // gh workflow run --help only prints the usage.
      const help = args.some(w => !w.q && (w.v === '--help' || w.v === '-h'))
      const reads = API_PROGRAMS.has(prog) && apiMethod(args) === 'GET'
      if ((prog === 'gh' && !help && ((a0 === 'workflow' && a1 === 'run') || (a0 === 'run' && a1 === 'rerun'))) || (URL_PROGRAMS.has(prog) && !reads && !(prog === 'gh' && help) && DISPATCH_URL.test(text))) {
        const gh = env.get('GH_REPO') ?? (ps ? vars.get('env:gh_repo') : exported.get('GH_REPO'))
        // A repository the URL spells with a variable ($repo) that is not known: not the chat's.
        const dir = args.some(w => w.x && /repos\/\S*\$/.test(w.v)) ? NO_DIR : cwd
        if (res.dispatches.length < MAX_CMDS && !(prog === 'gh' && otherHost(text, env.get('GH_HOST'), gh))) {
          const names = flagged()
          if (!names) res.dispatches.push({ dir, text, repo: gh && REPO_RE.test(gh) ? gh : null, seq: cmdSeq })
          else for (const r of names) res.dispatches.push({ dir: r === NO_DIR ? NO_DIR : dir, text, repo: r === NO_DIR ? null : r, seq: cmdSeq })
        }
        note(cwd)
      } else if (API_PROGRAMS.has(prog) && !(prog === 'gh' && help) && res.writes.length < MAX_CMDS) {
        const gh = env.get('GH_REPO') ?? (ps ? vars.get('env:gh_repo') : exported.get('GH_REPO'))
        const own = gh && REPO_RE.test(gh) ? gh : gh ? NO_DIR : null
        const add = (kind: WriteKind, repo: string | null, more: { num?: number; head?: string; auto?: boolean } = {}) =>
          res.writes.push({ dir: repo === NO_DIR ? NO_DIR : cwd, text, repo: repo === NO_DIR ? null : repo, seq: cmdSeq, kind, num: more.num ?? 0, head: more.head ?? '', auto: more.auto ?? false })
        const api = prog !== 'gh' || a0 === 'api' ? apiWrite(prog, args) : null
        const cmd = prog === 'gh' && a0 !== 'api' ? ghWrite(sub) : null
        if (api) add(api.kind, api.repo ?? own, { num: api.num })
        else if (cmd && !otherHost(text, env.get('GH_HOST'), gh)) {
          for (const repo of cmd.repo ? [cmd.repo] : (flagged() ?? [own])) {
            // The PR: a number, a URL, a branch, or none (the branch checked out). A loop names several.
            for (const t of cmd.target ? (cmd.target.x && !spell(cmd.target).length ? [''] : spell(cmd.target)) : ['']) {
              const at = PR_URL.exec(t)
              if (/^https?:/i.test(t) && !at) continue
              const num = at ? Number(at[2]) : /^#?\d+$/.test(t) ? Number(t.replace('#', '')) : 0
              if (res.writes.length < MAX_CMDS) add(cmd.kind, at ? at[1]! : repo, { num, head: cmd.head || (num ? '' : t.replace(/^[^:]+:/, '')), auto: cmd.auto })
            }
          }
        }
        if (api || cmd) note(cwd)
      }
      // A shell given a script on its command line: read the script.
      if (depth < 3) {
        if (['bash', 'sh', 'zsh', 'dash', 'ksh'].includes(prog)) {
          const c = args.findIndex(w => /^-[a-z]*c[a-z]*$/.test(w.v))
          if (c >= 0 && args[c + 1]) merge(readShell(args[c + 1]!.v, false, depth + 1, cwd))
        } else if (prog === 'powershell' || prog === 'pwsh') {
          const c = args.findIndex(w => /^-c(?:ommand)?$/i.test(w.v))
          // pwsh -WorkingDirectory dir (-wd) starts the command in that folder.
          const wd = c >= 0 ? args.findIndex((w, j) => j < c && /^-(?:wd|work\w*)$/i.test(w.v)) : -1
          const at = wd >= 0 && args[wd + 1] ? (args[wd + 1]!.x ? NO_DIR : joinDir(cwd, args[wd + 1]!.v)) : cwd
          if (c >= 0) merge(readShell(args.slice(c + 1).map(w => w.v).join(' '), true, depth + 1, at))
        } else if (prog === 'eval') merge(readShell(text, false, depth + 1, cwd))
        // Programs that run a command line given to them: cmd /c, start, Start-Process, iex.
        else if (ps && (prog === 'invoke-expression' || prog === 'iex')) merge(readShell(rejoin(args), true, depth + 1, cwd))
        else if (prog === 'cmd') {
          const c = args.findIndex(w => !w.q && /^\/{1,2}[ck]$/i.test(w.v))
          if (c >= 0) merge(readShell(rejoin(args.slice(c + 1)), true, depth + 1, cwd))
        } else if (prog === 'wsl') {
          // wsl [-d distro] [-u user] [--cd dir] [-e] command ...
          let j = 0
          // --cd dir starts the command in that folder (/mnt/c/x is C:/x).
          let at = cwd
          while (j < args.length && !args[j]!.q && args[j]!.v.startsWith('-')) {
            const f = args[j]!.v
            if (f === '--cd' && args[j + 1]) at = args[j + 1]!.x ? NO_DIR : joinDir(cwd, args[j + 1]!.v)
            j += /^(?:-d|--distribution|-u|--user|--cd)$/.test(f) ? 2 : 1
            if (f === '-e' || f === '--exec' || f === '--') break
          }
          // Quoted words stay quoted (bash -c "cd x && git push" is one word, not three).
          const line = args.length - j === 1 ? args[j]!.v : args.slice(j).map(w => (!w.q ? w.v : w.x ? `"${w.v.replace(/["\\`]/g, '\\$&')}"` : `'${w.v.replace(/'/g, `'\\''`)}'`)).join(' ')
          if (j < args.length) merge(readShell(line, false, depth + 1, at))
        } else if (prog === 'start' || prog === 'start-process' || prog === 'saps') {
          const l = launched(args)
          merge(readShell(l.text, true, depth + 1, l.dir === null ? cwd : l.dir === NO_DIR ? NO_DIR : joinDir(cwd, l.dir)))
        }
      }
    }
    if (wd !== null) cwd = outer
  }
  const run = () => {
    if (words.length) simple(words)
    words = []
  }

  for (const t of shellTokens(cmd, ps)) {
    if (skip) {
      if ('op' in t) {
        if (t.op === '{' || t.op === '(' || t.op === '$(') skip += 1
        else if (t.op === '}' || t.op === ')') skip -= 1
      }
      continue
    }
    if (!('op' in t)) {
      func = false
      words.push(t)
      continue
    }
    const op = t.op
    const open = op === '$(' || op === '(' || (op === '`' && stack[stack.length - 1]?.op !== '`')
    if (op === 'fn') {
      if (words.length === 1 || (words.length === 2 && words[0]!.v === 'function')) {
        func = true
        words = []
      }
    } else if ((op === '{' || op === '(') && (func || words[0]?.v === 'function' || (op === '{' && storesBlock(words)))) {
      func = false
      words = []
      skip = 1
    } else if (open) {
      // A command inside: its cd does not move the outer one.
      stack.push({ op, saved: cwd, words })
      words = []
    } else if (op === ')' || op === '`') {
      const top = stack[stack.length - 1]
      // A ")" with nothing open ends a case pattern.
      if (!top) words = []
      else if (!(op === ')' && top.op === '`')) {
        // -Uri ("https://..."): a lone quoted text in parentheses is the argument itself.
        const lone = ps && top.op === '(' && top.words.length && words.length === 1 && words[0]!.q && !words[0]!.x ? words[0] : undefined
        run()
        stack.pop()
        cwd = top.saved
        words = top.words
        // The inner command's output stands in the outer one as a word of unknown value.
        const last = words[words.length - 1]
        if (lone) words.push(lone)
        else if ((top.op !== '(' || words.length) && !(last && /^[A-Za-z_]\w*=/.test(last.v))) words.push({ v: '$', q: false, x: true })
      }
    } else run()
  }
  run()
  note(cwd)
  res.end = cwd
  return res
}

// The GitHub repository a remote of the repository in `dir` points at.
// `push`: where a push goes (its pushurl, else its url), not where a fetch comes from. A null
// remote is the one a push with no name goes to.
async function repoOfDir($: EngineInterface, dir: string | null, remote: string | null = 'origin', push = false): Promise<string | null> {
  // A folder or a remote the command computes: guessing the chat's repository would be wrong.
  if (dir === NO_DIR || remote === NO_DIR) return null
  let cwd = dir ?? ''
  if (!cwd || !isAbs(cwd)) {
    const root = await $.session.root().catch(() => '')
    cwd = cwd ? normPath(`${root}/${cwd}`) : root
  }
  if (!cwd) return null
  const name = remote ?? (await pushRemoteOf($, cwd)) ?? 'origin'
  const out = await $.process.run(['git', '-C', cwd, 'remote', 'get-url', ...(push ? ['--push'] : []), name]).catch(() => null)
  if (!out || out.exitCode !== 0) return null
  // A remote with several push urls prints one per line: the first one on GitHub.
  for (const line of String(out.stdout).split('\n')) {
    const repo = repoInText(await githubUrl($, line.trim()))
    if (repo) return repo
  }
  return null
}

// The repository gh works on in a folder: the one `gh repo set-default` or `gh repo fork` chose
// (in a fork's clone that is the parent, not origin), else origin's.
async function repoOfGh($: EngineInterface, dir: string): Promise<string | null> {
  if (dir === NO_DIR) return null
  const root = isAbs(dir) ? '' : await $.session.root().catch(() => '')
  const cwd = isAbs(dir) ? dir : dir ? normPath(`${root}/${dir}`) : root
  const cfg = cwd ? await $.process.run(['git', '-C', cwd, 'config', '--get-regexp', '^remote\\..*\\.gh-resolved$']).catch(() => null) : null
  const m = cfg && cfg.exitCode === 0 ? /^remote\.(\S+)\.gh-resolved (\S+)/m.exec(String(cfg.stdout)) : null
  if (m && m[2] !== 'base' && REPO_RE.test(m[2]!)) return m[2]!
  return repoOfDir($, dir, m && m[2] === 'base' ? m[1]! : 'origin')
}

// The remote a push with no name goes to: branch.<b>.pushRemote, remote.pushDefault, then the
// branch's own remote (git's order). Null: origin.
async function pushRemoteOf($: EngineInterface, cwd: string): Promise<string | null> {
  const run = (args: string[]) => $.process.run(['git', '-C', cwd, ...args]).catch(() => null)
  const cfg = await run(['config', '--get-regexp', '^(remote\\.pushdefault|branch\\..*\\.(pushremote|remote))$'])
  if (!cfg || cfg.exitCode !== 0) return null
  const conf = new Map<string, string>()
  for (const line of String(cfg.stdout).split('\n')) {
    const m = /^(\S+)\s+(\S+)\s*$/.exec(line)
    if (m && !conf.has(m[1]!)) conf.set(m[1]!, m[2]!)
  }
  let branch = ''
  if ([...conf.keys()].some(k => k.startsWith('branch.'))) {
    const head = await run(['symbolic-ref', '--short', '-q', 'HEAD'])
    branch = head && head.exitCode === 0 ? String(head.stdout).trim() : ''
  }
  const ok = (v: string | undefined) => (v && /^\w[\w./-]*$/.test(v) ? v : null)
  return ok(branch ? conf.get(`branch.${branch}.pushremote`) : undefined) ?? ok(conf.get('remote.pushdefault')) ?? ok(branch ? conf.get(`branch.${branch}.remote`) : undefined)
}

// An ssh Host alias for GitHub (git@github-work:o/r.git, with HostName github.com in
// ~/.ssh/config) names no GitHub in the URL: `ssh -G` says where the alias really goes.
const sshGithub = new Set<string>()
async function isGithubHost($: EngineInterface, host: string): Promise<boolean> {
  if (!/^\w[\w.-]*$/.test(host)) return false
  if (sshGithub.has(host.toLowerCase())) return true
  const out = await $.process.run(['ssh', '-G', host]).catch(() => null)
  const name = out && out.exitCode === 0 ? /^hostname[ \t]+(\S+)/im.exec(String(out.stdout))?.[1] : undefined
  if (!name || !/^(?:ssh\.)?github\.com$/i.test(name)) return false
  if (sshGithub.size > 100) sshGithub.clear()
  sshGithub.add(host.toLowerCase())
  return true
}

// The host of an ssh or scp-style URL; a http(s) URL has none here.
const SSH_HOST = /^(?:ssh:\/\/)?(?:[^@\s/]+@)?(\w[\w.-]*)(?::(?!\/\/)|\/)/

// `u` with an ssh alias for GitHub spelled github.com, so repoInText reads it.
async function githubUrl($: EngineInterface, u: string): Promise<string> {
  if (!u || repoInText(u)) return u
  const host = SSH_HOST.exec(u)?.[1]
  return host && (await isGithubHost($, host)) ? u.replace(host, 'github.com') : u
}

// A push output with the ssh aliases of its "To" lines spelled github.com.
async function unaliasOutput($: EngineInterface, result: unknown): Promise<unknown> {
  const text = outputText(result)
  if (!new RegExp(`${TO_START}To\\s`).test(text)) return result
  const hosts = new Set<string>()
  for (const m of text.matchAll(new RegExp(`${TO_START}To\\s+(?:ssh:\\/\\/)?(?:[^@\\s/]+@)?(\\w[\\w.-]*)(?::(?!\\/\\/)|\\/)`, 'g'))) {
    if (!/github\.com/i.test(m[1]!) && hosts.size < 3) hosts.add(m[1]!)
  }
  const yes = new Set<string>()
  for (const h of hosts) if (await isGithubHost($, h)) yes.add(h)
  if (!yes.size) return result
  const stdout = text.replace(new RegExp(`(${TO_START}To\\s+(?:ssh:\\/\\/)?(?:[^@\\s/]+@)?)(\\w[\\w.-]*)(?=:(?!\\/\\/)|\\/)`, 'g'), (all, pre: string, h: string) => (yes.has(h) ? `${pre}github.com` : all))
  return { stdout, stderr: '' }
}

// The repository one push command reached when its output shows nothing (-q): the URL it
// names, else the remote it names (not always origin), in the folder it runs in.
async function repoOfPush($: EngineInterface, p: PushCmd): Promise<string | null> {
  const r = p.remote
  if (r && /^[a-z+]+:\/\/|^[\w.-]+@[\w.-]+:|github\.com/i.test(r)) return repoInText(await githubUrl($, r))
  return repoOfDir($, p.dir, r ?? null, true)
}

// Push output from anything (a script, a wrapper, a quoted git.exe): a GitHub "To" line and
// a ref it updated. The command text need not say git push.
const PUSHED_REF_RE = /(?:^|\n)[ \t]*(?:[+*!=t-][ \t]*)?(?:\[(?:new (?:branch|tag|reference)|tag update)\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})\s+\S+\s+->\s+\S+|(?:^|\n)[ +*t]\t[^\t\n]*\t(?:\[(?:new (?:branch|tag|reference)|tag update)\]|[0-9a-f]{7,}\.\.\.?[0-9a-f]{7,})/
const looksPushed = (result: unknown) => repoOfPushOutput(result) !== null && PUSHED_REF_RE.test(outputText(result))
// Output of a push that reached nothing (the exit code may be hidden by a pipe, `; echo` or
// `|| true`): rejected refs, "Everything up-to-date", an error from git or the remote, or the
// usage text of `git push --help`. Per line (the m flag), so a long output stays linear.
const PUSH_FAILED = /error: failed to push|!\s*\[(?:remote )?rejected\]|\[(?:remote failure|remote rejected|rejected|deleted|up to date)\]|^=\t|Everything up-to-date|^[ \t]*(?:fatal|error): |remote: (?:Permission|error|fatal)|Permission denied|Authentication failed|^usage: git push/m
// Output of a workflow start or re-run that GitHub refused while the exit code stayed 0 (curl
// without -f, `|| true`, a pipe): GitHub's error body, a 4xx or 5xx status line (curl -i,
// Invoke-WebRequest -SkipHttpErrorCheck), gh's own error text, or just the code (-w "%{http_code}").
// A started dispatch answers 204 with no body. Per line (the m flag), so a long output stays linear.
const DISPATCH_FAILED = /"status"\s*:\s*"[45]\d\d"|^HTTP\/[\d.]+ [45]\d\d|^StatusCode[ \t]*:[ \t]*[45]\d\d|could not create workflow dispatch event|could not find any workflows named|failed to rerun|\(HTTP [45]\d\d\)|HTTP [45]\d\d:|^[ \t]*[45]\d\d[ \t]*\r?$/m

// gh's own words for a command that did nothing.
const GH_REFUSED = /^\s*(?:GraphQL: |failed to |gh: |could not |unknown (?:flag|command|shorthand)|no (?:open )?pull requests? found|none of the git remotes|error connecting to|accepts )|is not mergeable|gh auth login|command not found|is not recognized|a pull request for branch .* already exists|"message"\s*:\s*"(?:Not Found|Bad credentials|Validation Failed)/im

// How many lines of an output say GitHub refused a dispatch.
const refusals = (text: string) => text.split('\n').filter(line => DISPATCH_FAILED.test(line)).length

// --- Pushes git itself recorded ----------------------------------------------------
// After a push to a named remote git appends "update by push" to
// <common dir>/logs/refs/remotes/<remote>/<branch>, however the push was started: a script
// that hides its output, -q, a worktree, a background task. The mod looks there after each
// shell command, at the end of a turn and every REFS_MS, with file reads only.

type RefLog = { size: number; mtimeMs: number }
// pinned: the chat's own folder, never dropped to make room for another repository.
type GitDir = { path: string; since: number; logs: Map<string, RefLog>; pinned?: boolean }
// By common dir, lower case: C:/x and c:/x are one repository. Oldest look first.
const gitDirs = new Map<string, GitDir>()
// A folder and the common dir of the repository holding it ('' when none).
const dirRepo = new Map<string, string>()
// Folders that took their repository from a parent folder: a repository may be made inside
// one later, so it is looked at again each time (a stat per level).
const dirVia = new Set<string>()
const MAX_GIT_DIRS = 40
// The most of one reflog file read at a time: its end, where the new lines are.
const READ_MAX = 1 << 20
const REFS_MS = 15_000
// A folder with no repository is not remembered for good: git init may come later in the chat.
const dirNone = new Map<string, number>()
const NONE_MS = REFS_MS - 1000
// Folders the chat looked at that were no repository then, looked at again on the refs timer.
const bareDirs = new Map<string, { path: string; since: number }>()
const MAX_BARE_DIRS = 20
let refsTimer: { cancel: () => void } | null = null
let checkingRefs = false

// Several chats may share a folder, and git does not record which one pushed. A push found in
// git's log is this chat's only when a command or a background task of this chat ran then.
// end: Infinity while it runs. task: the id of a background task.
// text: the command and its folder, to weigh it against the commands of other chats.
// sure: its output showed the push.
type Span = { start: number; end: number; task?: string; text?: string; sure?: boolean }
let spans: Span[] = []
const MAX_SPANS = 500
// A background command that never ends (a dev server) must not claim the pushes of other chats all day.
const TASK_MAX_MS = 60 * 60_000
// A command that leaves a process behind (nohup, &, Start-Process): nothing tells when that one ends.
const DETACHED_MS = 10 * 60_000
const detaches = (cmd: string, ps: boolean) =>
  ps ? /(?:^|[\s;{(|])(?:Start-Process|saps|start|Start-Job)\s(?![^\n;|]*\s-Wait\b)/i.test(cmd) : /\b(?:nohup|setsid|disown)\b|(?:^|[\s)])&(?=\s|$)/.test(cmd)

function openSpan(start: number, text = ''): Span {
  const s: Span = { start, end: Infinity, text: text.slice(0, 20_000).toLowerCase() }
  // Full: the oldest finished one goes, a running one stays.
  if (spans.length >= MAX_SPANS) {
    const i = spans.findIndex(x => x.end !== Infinity)
    spans.splice(i < 0 ? 0 : i, 1)
  }
  spans.push(s)
  return s
}

// git writes whole seconds, so a push may look up to a second older than its command.
const spansAt = (at: number) => spans.filter(s => at >= s.start - 1000 && at <= (s.task ? Math.min(s.end, s.start + TASK_MAX_MS) : s.end))

// When commands of several chats ran at the moment of a push, each chat writes to the store how
// much its own command looks like that push ("p:<sha>:<second>:<chat>"), and the best one shows it.
// SURE needs no comparing: a push command in that repository, or output that showed the push.
const SURE = 3
type Push = { repo: string; branch: string; at: number; id: string; score: number }
type Claim = { score: number; at: number }
const PUSH_WORD_RE = /\bpush\b|\bsend-pack\b|\bpr\s+merge\b/
// The other chats look at git's log every REFS_MS: their claims are there by then.
const CLAIM_MS = REFS_MS + 5000
const CLAIM_TTL_MS = 10 * 60_000
let myClaims: Array<{ key: string; at: number; score: number }> = []

function scoreOf(at: number, gitDir: string): number {
  const dir = normPath(gitDir).toLowerCase().replace(/\/\.git$/, '')
  const name = dir.split('/').pop() ?? ''
  return spansAt(at).reduce((best, s) => {
    if (s.sure) return SURE
    const text = slashed(s.text ?? '')
    return Math.max(best, (PUSH_WORD_RE.test(text) ? 2 : 0) + (name && text.includes(name) ? 1 : 0))
  }, 0)
}

// Another chat that wrote to the store lately may be running now.
async function otherChats($: EngineInterface, now: number): Promise<boolean> {
  for (const key of await $.store.keys()) {
    if (!key.startsWith('s:') || key === sessionKey) continue
    const v = (await $.store.get(key)) as { at?: number } | undefined
    if (typeof v?.at === 'number' && now - v.at < TOUCH_MS * 2) return true
  }
  return false
}

async function claim($: EngineInterface, p: Push, now: number) {
  const key = `p:${p.id}:${sessionKey.slice(2)}`
  myClaims = [...myClaims.filter(c => c.key !== key && now - c.at < CLAIM_TTL_MS), { key, at: p.at, score: p.score }]
  await $.store.set(key, { score: p.score, at: now } satisfies Claim)
  $.clock.after(CLAIM_TTL_MS, () => {
    void $.store.delete(key).catch(() => undefined)
  })
}

// The output of a command showed its push, maybe after this chat claimed it with a guess.
async function claimSure($: EngineInterface, span: Span) {
  span.sure = true
  for (const c of myClaims) {
    if (c.score >= SURE || c.at < span.start - 1000 || c.at > span.end) continue
    c.score = SURE
    await $.store.set(c.key, { score: SURE, at: await $.clock.now() } satisfies Claim)
  }
}

// Whether this chat's claim beats every other one. Equal ones: nobody can tell, so no.
async function wins($: EngineInterface, p: Push): Promise<boolean> {
  const own = `p:${p.id}:${sessionKey.slice(2)}`
  const score = Math.max(p.score, myClaims.find(c => c.key === own)?.score ?? 0)
  if (score >= SURE) return true
  for (const key of await $.store.keys()) {
    if (!key.startsWith(`p:${p.id}:`) || key === own) continue
    const v = (await $.store.get(key)) as Claim | undefined
    if (typeof v?.score === 'number' && v.score >= score) return false
  }
  return true
}

async function showPushes($: EngineInterface, found: Push[]) {
  // The newest push per GitHub repository in this look.
  const pushed = new Map<string, { branch: string; at: number; first: number; wide: boolean; all: Set<string> }>()
  for (const { repo, branch, at } of found) {
    const was = pushed.get(repo)
    // Another branch of the same repository in this look (a script that pushes two): the runs of both count.
    const wide = !!was && (was.wide || was.branch !== branch)
    if (was) {
      was.wide = wide
      was.first = Math.min(was.first, at)
    }
    const all = (was?.all ?? new Set<string>()).add(branch)
    if (!was || at >= was.at) pushed.set(repo, { branch, at, first: was ? was.first : at, wide, all })
  }
  // A wide watch counts from the first push of the look: the run of the earlier branch came before the later push.
  for (const [repo, p] of pushed) await watch($, repo, 'git ref', p.branch, p.wide ? p.first : p.at, false, { wide: p.wide, also: [...p.all] })
}

// Pushes made while a command of this chat ran: shown at once when they are surely its own or
// no other chat runs, else after the other chats had time to claim them.
async function sortPushes($: EngineInterface, found: Push[]) {
  if (!found.length) return
  try {
    const now = await $.clock.now()
    if (sessionKey && (await otherChats($, now))) {
      for (const p of found) await claim($, p, now)
      const unsure = found.filter(p => p.score < SURE)
      if (unsure.length) {
        const chat = sessionKey
        $.clock.after(CLAIM_MS, () => {
          void (async () => {
            if (sessionKey !== chat) return
            const own: Push[] = []
            for (const p of unsure) if (await wins($, p).catch(() => true)) own.push(p)
            await showPushes($, own)
          })().catch(err => log($, `claims: ${String(err)}`))
        })
      }
      found = found.filter(p => p.score >= SURE)
    }
  } catch (err) {
    // No store, no comparing: every push of that moment is shown, as for a single chat.
    await log($, `claims: ${String(err)}`)
  }
  await showPushes($, found)
}

// The id of the background task a shell call left running (asked for, timed out or sent there by the person).
function taskIdOf(result: unknown): string | undefined {
  const r = result as { backgroundTaskId?: unknown } | null | undefined
  return r && typeof r === 'object' && typeof r.backgroundTaskId === 'string' && r.backgroundTaskId ? r.backgroundTaskId : undefined
}

// \\?\C:\x and \\?\UNC\srv\share are the long-path spellings of C:\x and \\srv\share.
const slashed = (p: string) =>
  p
    .replace(/\\/g, '/')
    .replace(/^\/\/\?\/UNC\//i, '//')
    .replace(/^\/\/[?.]\/(?=[A-Za-z]:)/, '')
    .replace(/(?<=.)\/+$/, '')
// A leading backslash is absolute too: \\srv\share (UNC) and \\?\C:\x.
const isAbs = (p: string) => /^(?:[A-Za-z]:|[\\/])/.test(p)
function normPath(p: string) {
  const out: string[] = []
  for (const part of slashed(p).split('/')) {
    if (part === '..' && out.length > 1) out.pop()
    else if (part !== '.') out.push(part)
  }
  return out.join('/')
}

// Forgets "no repository" for a folder and its parents (a repository may be made there now).
function forgetNone(dir: string) {
  for (let d = normPath(dir); d; ) {
    dirNone.delete(d.toLowerCase())
    const up = d.replace(/\/[^/]*$/, '')
    if (!up || up === d) break
    d = up
  }
}

// The common dir of the repository that holds `dir`: its .git folder, or for a worktree the
// folder its .git file points at (gitdir: <repo>/.git/worktrees/x, then that one's commondir).
async function commonDirOf($: EngineInterface, dir: string): Promise<string> {
  const walked: string[] = []
  let found = ''
  // The folder that holds the .git itself: its answer stays, the ones below it expire.
  let own = ''
  const now = await $.clock.now().catch(() => 0)
  for (let d = normPath(dir); d; ) {
    const hit = dirRepo.get(d.toLowerCase())
    if (hit !== undefined && !dirVia.has(d.toLowerCase())) {
      found = hit
      break
    }
    const miss = dirNone.get(d.toLowerCase())
    if (miss !== undefined && now - miss < NONE_MS) break
    walked.push(d.toLowerCase())
    const dotgit = `${d}/.git`
    const st = await $.fs.stat(dotgit).catch(() => null)
    if (st?.kind === 'dir') {
      found = dotgit
      own = d.toLowerCase()
      break
    }
    if (st?.kind === 'file') {
      own = d.toLowerCase()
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
  if (dirNone.size > 500) dirNone.clear()
  if (dirRepo.size > 2000) {
    dirRepo.clear()
    dirVia.clear()
  }
  for (const w of walked) {
    if (!found) dirNone.set(w, now)
    else {
      dirRepo.set(w, found)
      if (w === own) dirVia.delete(w)
      else dirVia.add(w)
    }
  }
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

// How a path of a command text starts: a drive, /c/, ~, $HOME, $env:USERPROFILE, %USERPROFILE%, ../
const PATH_HEAD = String.raw`(?:[A-Za-z]:[\\/]|\/(?:cygdrive\/)?[A-Za-z]\/|~[\\/]|\$\{?HOME\}?[\\/]|\$env:(?:USERPROFILE|HOME)[\\/]|%USERPROFILE%[\\/]|\.\.[\\/])`

// The folders of the paths a command text names (C:\x\y, C:/x/y, /c/x/y, ~/x, ../x), the first
// few. A quoted path may hold spaces ("C:\my work\app\push.py").
function pathsIn(cmd: string): string[] {
  const out: string[] = []
  const found = (raw: string) => {
    let p = raw.replace(/[\\/]+/g, '/')
    const h = /^(?:~|\$\{?HOME\}?|\$env:(?:USERPROFILE|HOME)|%USERPROFILE%)(?=\/)/i.exec(p)
    if (h) {
      if (!home) return true
      p = home + p.slice(h[0].length)
    }
    // A file name goes: its folder is what holds the repository.
    p = p.replace(/[.,:]+$/, '').replace(/\/[^/]*\.[^/.]+$/, '')
    return !(p.includes('/') && !out.includes(p) && out.push(p) >= 8)
  }
  // A quoted text that starts with a path is one path, spaces and all; the rest is read word by word.
  const head = new RegExp(`^${PATH_HEAD}`, 'i')
  let rest = cmd
  for (const m of cmd.matchAll(/"([^"\n]{3,300})"|'([^'\n]{3,300})'/g)) {
    const q = m[1] ?? m[2]!
    if (!head.test(q)) continue
    rest = rest.replace(m[0], ' ')
    if (!found(q)) return out
  }
  for (const m of rest.matchAll(new RegExp(`(?<![\\w.:/\\\\-])${PATH_HEAD}[^\\s"'\`|&;<>()$*?]+`, 'gi'))) {
    if (!found(m[0])) break
  }
  return out
}

// Starts looking at the repository holding `dir`. What its reflogs hold now is old news,
// except lines from `since` on (the call that showed this folder may itself have pushed).
// A folder the chat names makes room for itself when MAX_GIT_DIRS repositories are watched
// (the one looked at longest ago goes); 'seed' (the folders found at the start) never does,
// and 'pin' (the chat's own folder) is never the one to go.
async function addRepoDir($: EngineInterface, dir: string | null | undefined, since?: number, how?: 'seed' | 'pin', mentioned = false, fresh = false) {
  if (!dir) return
  let path = winPath(dir.trim())
  if (!path) return
  if (!isAbs(path)) {
    const root = await $.session.root().catch(() => '')
    if (!root) return
    path = `${root}/${path}`
  }
  // A folder the command itself names may have become a repository a moment ago.
  if (fresh) forgetNone(path)
  const common = await commonDirOf($, path).catch(() => '')
  const key = common.toLowerCase()
  const now = await $.clock.now()
  if (!common) {
    // A path only named in a command text may be no folder at all: not worth a look on the timer.
    if (mentioned) return
    // No repository here yet: look again on the timer (a git init may follow).
    const bare = path.toLowerCase()
    const prev = bareDirs.get(bare)
    // Named again it becomes the newest; when the list is full the one named longest ago goes.
    bareDirs.delete(bare)
    if (!prev && bareDirs.size >= MAX_BARE_DIRS) bareDirs.delete(bareDirs.keys().next().value!)
    bareDirs.set(bare, { path, since: prev?.since ?? since ?? now })
    syncRefsTimer($)
    return
  }
  bareDirs.delete(path.toLowerCase())
  const old = gitDirs.get(key)
  if (old) {
    // Named again: it is now the one looked at last.
    gitDirs.delete(key)
    gitDirs.set(key, old)
    if (how === 'pin') old.pinned = true
    return
  }
  if (gitDirs.size >= MAX_GIT_DIRS) {
    const gone = how === 'seed' ? undefined : [...gitDirs].find(([, g]) => !g.pinned)?.[0]
    if (gone === undefined) return
    gitDirs.delete(gone)
  }
  const entry: GitDir = { path: common, since: since ?? now, logs: new Map(), pinned: how === 'pin' }
  gitDirs.set(key, entry)
  for (const [p, s] of await refLogs($, common)) {
    // Touched since `since`: read again from the start; its lines are filtered by time.
    entry.logs.set(p, since !== undefined && s.mtimeMs >= since - 2000 ? { size: 0, mtimeMs: 0 } : s)
  }
  syncRefsTimer($)
}

function syncRefsTimer($: EngineInterface) {
  if (gitDirs.size || bareDirs.size) {
    refsTimer ??= $.clock.every(REFS_MS, () => {
      void checkRefs($).catch(err => log($, `refs: ${String(err)}`))
    })
  } else {
    refsTimer?.cancel()
    refsTimer = null
  }
}

// [url "<base>"] insteadOf = <prefix>: a short alias (gh:o/r) that git reads as <base>o/r.
function urlAliases(text: string): { base: string; prefix: string; push: boolean }[] {
  const out: { base: string; prefix: string; push: boolean }[] = []
  let base: string | null = null
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([\w.-]+)(?:\s+"([^"]*)")?\s*\]/.exec(line)
    if (sec) {
      base = sec[1]!.toLowerCase() === 'url' ? (sec[2] ?? null) : null
      continue
    }
    const kv = base === null ? null : /^\s*(insteadof|pushinsteadof)\s*=\s*(.+?)\s*$/i.exec(line)
    if (kv) out.push({ base: base!, prefix: unquote(kv[2]!), push: kv[1]!.toLowerCase() === 'pushinsteadof' })
  }
  return out
}

// A git config file with the files it includes ([include] and [includeIf] path = ...) after
// it. An includeIf condition is not evaluated: an alias of a file that does not apply only
// matters when a remote's url starts with it.
async function configText($: EngineInterface, file: string, depth = 0): Promise<string> {
  const text = String(await $.fs.read(file).catch(() => ''))
  if (depth >= 4 || !/\[\s*include/i.test(text)) return text
  const folder = file.replace(/\/[^/]*$/, '')
  let out = text
  let inc = false
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([\w.-]+)/.exec(line)
    if (sec) {
      inc = /^include(?:if)?$/i.test(sec[1]!)
      continue
    }
    const kv = inc ? /^\s*path\s*=\s*(.+?)\s*$/i.exec(line) : null
    if (!kv || out.length > 1 << 20) continue
    const p = winPath(kv[1]!)
    // [x]: the included file starts outside any section of this one.
    out += `\n[x]\n${await configText($, isAbs(p) ? slashed(p) : `${folder}/${p}`, depth + 1)}`
  }
  return out
}

// The GitHub repositories a remote of this repository pushes to: every pushurl (git pushes to
// all of them), else every url.
async function remoteRepos($: EngineInterface, common: string, remote: string): Promise<string[]> {
  const text = await configText($, `${common}/config`)
  let inside = false
  const urls: string[] = []
  const pushUrls: string[] = []
  for (const line of text.split(/\r?\n/)) {
    const sec = /^\s*\[\s*([\w.-]+)(?:\s+"([^"]*)")?\s*\]/.exec(line)
    if (sec) {
      inside = sec[1]!.toLowerCase() === 'remote' && sec[2] === remote
      continue
    }
    if (!inside) continue
    const kv = /^\s*(url|pushurl)\s*=\s*(.+?)\s*$/i.exec(line)
    if (kv) (kv[1]!.toLowerCase() === 'pushurl' ? pushUrls : urls).push(kv[2]!)
  }
  const list = pushUrls.length ? pushUrls : urls
  if (!list.length) return []
  // The longest matching alias of the repository's config and of the user's own (pushInsteadOf first).
  let global = ''
  if (home) for (const f of [`${home}/.gitconfig`, `${home}/.config/git/config`]) global += `\n[x]\n${await configText($, f)}`
  for (const f of ['C:/ProgramData/Git/config', 'C:/Program Files/Git/etc/gitconfig']) global += `\n[x]\n${await configText($, f)}`
  const all = [...urlAliases(text), ...urlAliases(global)]
  const out: string[] = []
  for (const raw of list) {
    const u = unquote(raw)
    const aliases = all.filter(a => a.prefix && u.startsWith(a.prefix))
    const best = (push: boolean) => aliases.filter(a => a.push === push).sort((a, b) => b.prefix.length - a.prefix.length)[0]
    const a = best(true) ?? best(false)
    const repo = u ? repoInText(await githubUrl($, a ? a.base + u.slice(a.prefix.length) : u)) : null
    if (repo && !out.includes(repo)) out.push(repo)
  }
  return out
}

// The remote and branch a reflog file under logs/refs/remotes/ belongs to. A remote name may
// hold a slash (team/origin), so the first split that names a remote of this repository wins.
async function remoteOfRef($: EngineInterface, common: string, rel: string): Promise<{ repos: string[]; branch: string } | null> {
  for (let cut = rel.indexOf('/'); cut > 0; cut = rel.indexOf('/', cut + 1)) {
    const repos = await remoteRepos($, common, rel.slice(0, cut))
    if (repos.length) return { repos, branch: rel.slice(cut + 1) }
  }
  return null
}

// Reflog line: "<old> <new> Name <mail> 1764400000 +0400\tupdate by push".
const REFLOG_RE = /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) .*? (\d{9,}) [+-]\d{4}\t(.*)$/

async function checkRefs($: EngineInterface) {
  if (checkingRefs || (!gitDirs.size && !bareDirs.size)) return
  checkingRefs = true
  try {
    // A repository made since the chat first looked at the folder: its pushes count from then.
    for (const b of [...bareDirs.values()]) await addRepoDir($, b.path, b.since)
    // A copy: a folder the chat names meanwhile may move or drop an entry.
    for (const g of [...gitDirs.values()]) {
      const now = await refLogs($, g.path)
      // A reflog file that is gone (git push --delete) may come back with the same size.
      for (const p of g.logs.keys()) if (!now.has(p)) g.logs.delete(p)
      const found: Push[] = []
      for (const [p, s] of now) {
        const old = g.logs.get(p)
        if (old && old.size === s.size && old.mtimeMs === s.mtimeMs) continue
        // A file that shrank or kept its size with a new time was rewritten (reflog expire plus
        // a push): read it all, the time filter decides.
        let offset = old && old.size < s.size ? old.size : 0
        if (s.size <= offset) {
          g.logs.set(p, s)
          continue
        }
        // A long file: its end holds the new lines (the first line cut by the offset is dropped).
        const tail = s.size - offset > READ_MAX
        if (tail) offset = s.size - READ_MAX
        // Seen only after a good read: a file git holds open for a moment is read next time.
        const got = await $.fs.read(p, { offset, length: s.size - offset }).then(String, () => null)
        if (got === null) continue
        g.logs.set(p, s)
        const added = tail ? got.slice(got.indexOf('\n') + 1) : got
        const rel = p.slice(`${g.path}/logs/refs/remotes/`.length)
        let target: { repos: string[]; branch: string } | null | undefined
        const lines = added.split('\n')
        // `git remote rename` moves the log with its old pushes to a new path: only what follows is new.
        const moved = lines.reduce((n, line, i) => (/\tremote: renamed /.test(line) ? i : n), -1)
        for (const line of lines.slice(moved + 1)) {
          const m = REFLOG_RE.exec(line.replace(/\r$/, ''))
          if (!m || !/^update by push/.test(m[3]!) || /^0+$/.test(m[1]!)) continue
          const at = Number(m[2]) * 1000
          // Pushed from another chat or a terminal: not this chat's push. A branch the chat follows
          // still shows the new commit, found on GitHub.
          if (at < g.since - 2000 || !spansAt(at).length) continue
          target ??= await remoteOfRef($, g.path, rel)
          if (!target) continue
          const { repos, branch } = target
          for (const repo of repos) found.push({ repo, branch, at, id: `${m[1]}:${m[2]}`, score: scoreOf(at, g.path) })
        }
      }
      await sortPushes($, found)
    }
  } finally {
    checkingRefs = false
  }
}

// The chat's folder and the repositories right under it (C:/work/app in a chat at C:/work).
async function seedRepos($: EngineInterface) {
  const root = await $.session.root().catch(() => '')
  const cwd = await $.session.cwd().catch(() => '')
  for (const d of [root, cwd]) if (d) await addRepoDir($, d, undefined, 'pin')
  if (!root) return
  const kids = await $.fs.list(root).catch(() => [])
  for (const k of kids.slice(0, 200)) {
    if (k.kind === 'dir' && !k.name.startsWith('.')) await addRepoDir($, `${root}/${k.name}`, undefined, 'seed')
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

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// Whole characters as a person sees them: an emoji family or a flag is one piece, so a cut
// never leaves a dangling joiner or half a flag. Falls back to code points without Intl.Segmenter.
const graphemes = (s: string): string[] => {
  const Seg = (Intl as { Segmenter?: new (l?: string, o?: { granularity: 'grapheme' }) => { segment: (x: string) => Iterable<{ segment: string }> } }).Segmenter
  return Seg ? Array.from(new Seg(undefined, { granularity: 'grapheme' }).segment(s), x => x.segment) : Array.from(s)
}

const cut = (s: string, n: number) => {
  if (s.length <= n) return s
  const chars = graphemes(s)
  return chars.length > n ? `${chars.slice(0, Math.max(1, n - 1)).join('')}…` : s
}

// Rows (job lines and steps) one run card draws, and all cards together: the pane's tree has
// a node limit, and a matrix of hundreds of jobs would blow it and draw nothing.
const MAX_RUN_ROWS = 100
const MAX_ALL_ROWS = 400
const MIN_RUN_ROWS = 6

// A step worth keeping when rows are cut: running, or ended badly.
const stepIsKey = (s: GhStep) => s.status === 'in_progress' || (s.status === 'completed' && !['success', 'skipped', 'neutral'].includes(String(s.conclusion)))

// At most `cap` rows: running and failed steps first, then the rest in order. `hidden` counts
// the steps left out.
function capRows(jobs: GhJob[], cap: number): { jobs: GhJob[]; hidden: number } {
  const total = jobs.reduce((n, j) => n + 1 + j.steps.length, 0)
  if (total <= cap) return { jobs, hidden: 0 }
  const keep = new Set<GhStep>()
  const heads = new Set<GhJob>()
  let used = 0
  for (const key of [true, false]) {
    for (const j of jobs) {
      for (const s of j.steps) {
        if (stepIsKey(s) !== key) continue
        const cost = heads.has(j) ? 1 : 2
        if (used + cost > cap) continue
        heads.add(j)
        keep.add(s)
        used += cost
      }
    }
  }
  // A job with no steps of its own is one line.
  for (const j of jobs) if (!j.steps.length && used < cap) (heads.add(j), used++)
  const all = jobs.reduce((n, j) => n + j.steps.length, 0)
  return { jobs: jobs.filter(j => heads.has(j)).map(j => ({ ...j, steps: j.steps.filter(s => keep.has(s)) })), hidden: all - keep.size }
}

function markOf(status: string, conclusion: string | null) {
  if (isLive(status)) return status === 'in_progress' ? '●' : '○'
  if (conclusion === 'success') return '✓'
  if (conclusion === 'skipped' || conclusion === 'neutral' || conclusion === 'stale') return '–'
  if (conclusion === 'cancelled') return '■'
  if (conclusion === 'action_required') return '!'
  return '✗'
}

// Inside a repository's block: its own colour for what runs, plain text (white or black by
// theme) for what went well, red only for failure.
function tintOf(status: string, conclusion: string | null, hue: string) {
  if (isLive(status)) return hue
  if (conclusion === 'skipped' || conclusion === 'cancelled' || conclusion === 'success') return undefined
  if (NEUTRAL_WORDS[String(conclusion)]) return undefined
  return BAD
}

function stepCount(r: GhRun) {
  const steps = r.jobs.flatMap(j => j.steps)
  return { done: steps.filter(s => !isLive(s.status)).length, total: steps.length }
}

// The GitHub tool a call names, by its last part. A connector may be named by an id only
// (mcp__0a1b...__merge_pull_request): then it must also name an owner and a repository, since
// other services have a create_branch too.
function githubTool(tool: string, args: Record<string, unknown>): RegExpExecArray | null {
  const m = /^mcp__([\w-]+?)__(push_files|create_or_update_file|delete_file|create_branch|merge_pull_request|create_pull_request|update_pull_request_branch|update_pull_request|run_workflow|rerun_workflow_run|rerun_failed_jobs|actions_run_trigger)$/i.exec(tool)
  if (!m) return null
  const byId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(m[1]!) && [args.owner, args.repo].every(v => typeof v === 'string' && v !== '')
  return /github/i.test(m[1]!) || byId ? m : null
}

// A PR closed, turned into a draft or given another base: no run starts, but its card changes.
const githubChange = (tool: string, args: Record<string, unknown>) =>
  githubTool(tool, args)?.[2] === 'update_pull_request' && !githubWrite(tool, args)

// Some servers report a refusal as plain text, with no error flag.
const toolRefused = (result: unknown) => /^(?:\[?\{.*?"text"\s*:\s*)?"?\s*failed to /i.test(typeof result === 'string' ? result : (JSON.stringify(result ?? '') ?? ''))

// A GitHub MCP write that can start workflow runs. The server may be named anything with
// "github" in it, in any case (mcp__github__, mcp__plugin_github_github__, mcp__claude_ai_GitHub__). update_pull_request starts runs
// only when it reopens a PR or marks it ready.
function githubWrite(tool: string, args: Record<string, unknown>): boolean {
  const m = githubTool(tool, args)
  if (!m) return false
  // actions_run_trigger also cancels runs and deletes logs: only its run and re-run methods count.
  if (m[2] === 'actions_run_trigger') return /^(?:re)?run_/.test(String(args.method ?? ''))
  return m[2] !== 'update_pull_request' || args.state === 'open' || args.draft === false
}

// Commit messages after which GitHub starts no push or pull request run.
const SKIP_CI_RE = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks:\s*true\s*$/im

// The folder each shell tool was left in by its last call: a shell keeps its folder between calls,
// so the next command starts there ('' is the chat's root).
const shellDirs = new Map<string, string>()

// Claude Code puts the shell back after a cd out of the project and says so in the last line of
// the call's output: "Shell cwd was reset to C:\Users\me\app".
function resetDir(result: unknown): string | null {
  const err = (result as { stderr?: unknown } | null | undefined)?.stderr
  const text = typeof err === 'string' ? err.replace(/\r/g, '') : typeof result === 'string' ? result.replace(/\r/g, '') : ''
  const m = /(?:^|\n)Shell cwd was reset to ([^\n]+)\s*$/.exec(text)
  return m ? winPath(m[1]!.trim()).replace(/\\/g, '/') : null
}

// --- Hooks -------------------------------------------------------------------------

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    home = await homeFolder($)
    shellDirs.clear()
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
    // /clear and a resume give no event: look for a new chat now and then (it also keeps this chat's store entry fresh).
    sessionTimer ??= $.clock.every(SESSION_MS, () => {
      void checkSession($)
        .then(() => touchChat($))
        .catch(err => log($, `session: ${String(err)}`))
    })
    // In the background: the chat must not wait for a folder scan.
    // After /reload-plugins the clones are known from the pane's own state.
    void $.state
      .get(LOCAL)
      .then(({ value = {} }) => {
        for (const [repo, l] of Object.entries(value)) if (!localDirs.has(repo)) localDirs.set(repo, l.dir)
        localSoon($)
      })
      .catch(err => log($, `local: ${String(err)}`))
    void seedRepos($).catch(err => log($, `seed: ${String(err)}`))
    return next(e)
  })

  // A push from a background task or a subagent lands between tool calls.
  on('turn.complete', async ($, e, next) => {
    void checkSession($).catch(err => log($, `session: ${String(err)}`))
    void checkRefs($).catch(err => log($, `refs: ${String(err)}`))
    localSoon($)
    return next(e)
  })

  // A background task of this chat ended: pushes after this moment are not its own.
  on('session.append', async ($, e, next) => {
    try {
      if (e.door === 'queue' || e.door === 'delivery') {
        const text = (e.message.content as readonly { text?: unknown }[]).map(b => (typeof b.text === 'string' ? b.text : '')).join('\n')
        const id = /<status>/.test(text) ? /<task-id>([^<]+)<\/task-id>/.exec(text)?.[1] : undefined
        const span = id ? spans.find(s => s.task === id && s.end === Infinity) : undefined
        if (span) {
          span.end = await $.clock.now()
          void checkRefs($).catch(err => log($, `refs: ${String(err)}`))
        }
      }
    } catch (err) {
      await log($, `task end: ${String(err)}`)
    }
    return next(e)
  })

  on('command.run', { command: 'github' }, async ($, e) => {
    const arg = String((e as { args?: string }).args ?? '').trim()
    const { repo, trouble } = arg ? await resolveRepo($, arg) : { repo: null, trouble: undefined }
    if (repo) {
      await setProblem($, null)
      // Only show the repository: nothing was started, so no "waiting for a run".
      await sessionChanged($)
      await log($, `show ${repo} (/github)`)
      await follow($, known.find(k => k.toLowerCase() === repo.toLowerCase()) ?? repo)
      await publish($)
    } else void refreshRepos($).catch(err => log($, `refresh: ${String(err)}`))
    await $.ui.open({ id: PANE, title: TITLE })
    if (arg && !repo && trouble) return { text: `Could not look up "${arg}": ${trouble}. The name may be fine; try again later.` }
    if (arg && !repo) return { text: `No repository "${arg}" found on GitHub. Use owner/name, e.g. octocat/hello-world.` }
    return { text: repo ? `Showing ${repo}.` : 'GitHub pane opened.' }
  })

  on('tool.call', async ($, e, next) => {
    const tool = e.tool as string
    const args = e as unknown as Record<string, unknown>

    if (tool === `mcp__${NAME}__watch`) {
      const raw = String(args.repo ?? '').trim()
      if (!raw) return { result: 'Give the repository as owner/name.' } as never
      const { repo, trouble } = await resolveRepo($, raw, true)
      if (!repo && trouble) {
        // GitHub did not answer, so the name is no proof of a mistake: an owner/name is still
        // watched (a token problem would not pass by itself, so not then).
        const later = REPO_RE.test(raw) && /^GitHub (rate limit|could not)/.test(trouble)
        if (later) await watch($, raw, 'tool').catch(err => log($, `watch: ${String(err)}`))
        return { result: `Could not look up "${raw}": ${trouble}. The name may be fine${later ? `; ${raw} is watched and shows once GitHub answers` : '; try again later, or give it as owner/name'}.` } as never
      }
      if (!repo) return { result: `GitHub has no repository "${raw}" this token can read. Give it as owner/name.` } as never
      await watch($, repo, 'tool').catch(err => log($, `watch: ${String(err)}`))
      return { result: `Watching ${repo}: its runs show in the GitHub pane.` } as never
    }

    const calledAt = await $.clock.now().catch(() => 0)
    const shell = tool === 'Bash' || tool === 'PowerShell'
    // An MCP server may push too (a git server's push, a remote shell).
    const span = shell
      ? openSpan(calledAt, `${String(args.command ?? '')}\n${shellDirs.get(tool) || String(await $.session.cwd().catch(() => ''))}`)
      : tool.startsWith('mcp__')
        ? openSpan(calledAt, `${tool.replace(/_/g, ' ')} ${JSON.stringify(args) ?? ''}`)
        : null
    // `gh run watch` and `gh pr checks --watch` end when the run does: the pane must follow it from the start.
    if (shell && /\bgh\b[\s\S]*\bwatch\b/.test(String(args.command ?? ''))) {
      const asked = readShell(String(args.command), tool === 'PowerShell', 0, shellDirs.get(tool) ?? '').writes.filter(c => c.kind === 'watch' || (c.kind === 'checks' && c.auto))
      void (async () => {
        for (const c of asked) {
          const repo = c.repo ?? (await repoOfGh($, c.dir))
          if (!repo) continue
          const same = known.find(k => k.toLowerCase() === repo.toLowerCase()) ?? repo
          if (c.kind === 'checks') await checksCalled($, same, c)
          await watch($, same, 'gh run watch', undefined, undefined, false, { quick: true })
        }
      })().catch(err => log($, `gh watch: ${String(err)}`))
    }
    let ran: Awaited<ReturnType<typeof next>> | undefined
    try {
      ran = await next(e)
    } finally {
      if (span) {
        const task = shell && ran ? taskIdOf(ran.result) : undefined
        const done = await $.clock.now().catch(() => calledAt)
        if (task) span.task = task
        else span.end = shell && detaches(String(args.command ?? ''), tool === 'PowerShell') ? done + DETACHED_MS : done
      }
    }
    try {
      if (ran.deny !== undefined) return ran
      // Folders the chat works in: their repositories' reflogs show pushes made by any means.
      for (const k of ['file_path', 'path', 'notebook_path', 'cwd']) {
        const v = args[k]
        if (typeof v === 'string' && v) void addRepoDir($, v.replace(/[\\/][^\\/]*\.[^\\/.]+$/, '')).catch(() => undefined)
      }
      if (tool === 'Bash' || tool === 'PowerShell') {
        const cmd = String(args.command ?? '')
        const read = readShell(cmd, tool === 'PowerShell', 0, shellDirs.get(tool) ?? '')
        const lastSeq = cmdSeq
        // A call that failed may have stopped before its cd, and a folder the command computes is
        // unknown: the next call is read from the chat's root then.
        const reset = resetDir(ran.result)
        if (reset) shellDirs.set(tool, reset)
        // A background command has a shell of its own: its cd moves nothing here.
        else if (ran.isError !== true && args.run_in_background !== true) {
          if (read.end === NO_DIR) shellDirs.delete(tool)
          else shellDirs.set(tool, read.end)
        }
        const typed = read.pushes.length > 0
        // A dry run or --help sends nothing to GitHub.
        const real = read.pushes.filter(p => !p.stop)
        const failed = ran.isError === true
        // A push the command text does not show (python deploy.py, a quoted git.exe, an
        // alias): its output still names the repository and the ref. A later command of the
        // chain may fail (`git push && npm test`): a push the output shows still happened.
        // An ssh Host alias for GitHub in a "To" line reads as github.com.
        const result = await unaliasOutput($, ran.result).catch(() => ran.result)
        // A command that only reads files (cat README.md, grep over test source) pushed nothing.
        const shows = looksPushed(result) && (typed || (!dryRunText(cmd, tool === 'PowerShell') && !readsOnly(cmd, tool === 'PowerShell')))
        const push = failed ? shows : typed || shows
        if (shows && span) await claimSure($, span).catch(err => log($, `claims: ${String(err)}`))
        const out = push ? outputText(result) : ''
        // One entry per repository the output names, as the last block of each says.
        const todo = new Map<string, string | null>()
        // The repositories where one push updated several refs: the runs of any ref count.
        const wide = new Set<string>()
        const also = new Map<string, string[]>()
        let resolve = false
        if (push) {
          for (const b of pushedRemotes(out)) {
            const repo = known.find(k => k.toLowerCase() === b.repo.toLowerCase()) ?? b.repo
            for (const line of b.text.split('\n')) {
              // Where each branch was before the push: its commits show whatever their date.
              const m = /^\s*(?:([0-9a-f]{7,40})\.\.[0-9a-f]{7,40}|\*\s+\[new branch\])\s+\S+\s+->\s+(\S+)\s*$/.exec(line)
              if (m && !m[2]!.startsWith('refs/')) {
                const key = `${repo}@${m[2]!}`
                if (!pushedFrom.has(key)) pushedFrom.set(key, m[1] ?? '')
                also.set(b.repo, [...(also.get(b.repo) ?? []), m[2]!])
              }
              const gone = /^\s*-\s+\[deleted\]\s+(\S+)/.exec(line)?.[1]
              if (gone && known.includes(repo)) {
                dropBranch(repo, gone)
                refreshSoon($, repo)
              }
            }
          }
        }
        if (push && !(typed && !real.length)) {
          const blocks = pushedRemotes(out)
          for (const b of blocks) {
            // A block with no updated ref: every ref rejected (the exit code hidden by a pipe).
            const branch = branchOfPushOutput(b.text)
            // A tag next to an up-to-date branch (`push -v`): the "[up to date]" line is no failure.
            const more = pushedMoreThanOne(b.text)
            if (branch !== null || more || !PUSH_FAILED.test(b.text)) {
              // Two pushes of one repository to different branches (`git push a && git push b`): both count.
              if (todo.has(b.repo) && todo.get(b.repo) !== branch) wide.add(b.repo)
              todo.set(b.repo, branch)
            }
            if (more) wide.add(b.repo)
          }
          // Nothing to read in the output (-q, a script that keeps it, a background task): the
          // command's own folder and remote. Not for a failed push, "Everything up-to-date" or
          // a remote that is not GitHub.
          resolve = !failed && (blocks.length ? real.length > blocks.length : !/(?:^|\n)To\s+\S+/.test(out) && (branchOfPushOutput(out) !== null || !PUSH_FAILED.test(out)))
          if (resolve) {
            let missed = 0
            for (const p of real) {
              const repo = await repoOfPush($, p)
              if (!repo) missed += 1
              else if (![...todo.keys()].some(k => k.toLowerCase() === repo.toLowerCase())) todo.set(repo, p.branch)
            }
            if (missed && !todo.size) await log($, `no repo for a push (${cmd.length} chars)`)
          }
        }
        // A commit made in the same command that says "[skip ci]": GitHub starts no run for it.
        const quick = typed && SKIP_CI_RE.test(cmd)
        for (const [repo, branch] of todo) await watch($, repo, typed ? 'git push' : 'push output', branch, calledAt || undefined, false, { wide: wide.has(repo), quick, also: also.get(repo) })
        // A failed dispatch started nothing on GitHub: the exit code, or an error GitHub's
        // answer shows when the code stayed 0 (curl without -f, `|| true`). With several
        // dispatches in one command, only when every one of them seems refused.
        // A call that failed: only those a later command followed, and only when nothing was refused.
        const said = outputText(result)
        const starts = failed ? (refusals(said) || GH_REFUSED.test(said) ? [] : read.dispatches.filter(d => d.seq < lastSeq)) : read.dispatches
        if (starts.length && refusals(said) < read.dispatches.length) {
          for (const d of starts) {
            const repo = d.repo ?? repoInText(d.text, false) ?? (await repoOfGh($, d.dir))
            if (!repo) await log($, `no repo for a dispatch (${cmd.length} chars)`)
            else {
              const key = [...todo.keys()].find(k => k.toLowerCase() === repo.toLowerCase())
              // A push to a branch listens to that branch only: a dispatch of any ref widens it.
              if (key === undefined || todo.get(key) !== null) {
                todo.set(key ?? repo, null)
                await watch($, repo, 'dispatch', undefined, calledAt || undefined)
              }
            }
          }
        }
        // PRs merged, opened or changed, releases and files written with gh or the API.
        const refused = refusals(said) > 0 || GH_REFUSED.test(said)
        for (const c of read.writes) {
          // Followed since before the command ran.
          if (c.kind === 'watch') continue
          if (c.kind === 'checks') {
            // It exits with an error when a check failed or still runs: that is an answer too.
            const repo = c.repo ?? (await repoOfGh($, c.dir))
            if (repo) await checksCalled($, known.find(k => k.toLowerCase() === repo.toLowerCase()) ?? repo, c)
            continue
          }
          if (failed && c.seq >= lastSeq) continue
          // gh prints the address of the PR it opened: the surest answer.
          const made = c.kind === 'create' ? /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(said) : null
          if (c.kind !== 'merge' && (refused || (failed && c.kind === 'create' && !made))) continue
          const repo = made?.[1] ?? c.repo ?? (await repoOfGh($, c.dir))
          if (!repo) {
            await log($, `no repo for a gh command (${cmd.length} chars)`)
            continue
          }
          const same = known.find(k => k.toLowerCase() === repo.toLowerCase()) ?? repo
          const skip = SKIP_CI_RE.test(c.text)
          if (made) ownPulls.add(`${same}#${made[2]}`)
          if (c.kind === 'merge') await mergeCalled($, same, c, calledAt, !failed && !refused, skip)
          else if (c.kind === 'refresh' || (c.kind === 'create' && watches.has(same))) refreshSoon($, same)
          else await watch($, same, c.kind === 'create' ? 'pull request' : 'gh', c.head || undefined, calledAt || undefined, skip)
        }
        // A push with no output to read (-q, a script that keeps it, a background task):
        // git's own record of it. A folder seen first in this command counts from its start.
        for (const d of read.dirs) await addRepoDir($, d, calledAt || undefined, undefined, false, true)
        // A script named by its full path (python C:/clone/tools/push.py) pushes from its clone.
        // A path only named is not worth a look on the timer when no repository is there.
        for (const d of pathsIn(cmd)) await addRepoDir($, d, calledAt || undefined, undefined, true, true)
        await checkRefs($)
        if (read.looks.length) {
          void (async () => {
            for (const d of read.looks) await lookLocal($, d)
            localSoon($)
          })().catch(err => log($, `local: ${String(err)}`))
        } else if (!readsOnly(cmd, tool === 'PowerShell')) localSoon($)
      } else if (/^(?:Edit|Write|NotebookEdit)$/.test(tool)) {
        localSoon($)
      } else if (githubChange(tool, args) && ran.isError !== true) {
        refreshSoon($, `${String(args.owner)}/${String(args.repo)}`)
      } else if (githubWrite(tool, args) && ran.isError !== true && !toolRefused(ran.result)) {
        const owner = String(args.owner ?? '')
        const name = String(args.repo ?? '')
        const what = tool.slice(tool.lastIndexOf('__') + 2)
        // push_files, create_or_update_file and delete_file name the branch they wrote to;
        // a new PR's runs and commits are on its head ("fork:feature" names a fork's branch).
        const raw = what === 'create_pull_request' ? args.head : args.branch
        let branch: string | null = String(raw ?? '').trim().replace(/^refs\/heads\//, '').replace(/^[^:]+:/, '') || null
        // A merge lands on the base branch: '' drops the branch this chat pushed to before.
        if (what === 'merge_pull_request') branch = ''
        // GitHub starts no run for a commit whose message says so.
        const skipCi = /^(?:push_files|create_or_update_file|delete_file)$/.test(what) && SKIP_CI_RE.test(String(args.message ?? ''))
          || what === 'merge_pull_request' && SKIP_CI_RE.test(`${String(args.commit_title ?? '')}
${String(args.commit_message ?? '')}`)
        // The merge commit is on the PR's base branch, which may not be the default one.
        const num = Number(args.pullNumber ?? args.pull_number)
        const pull = what === 'merge_pull_request' && owner && name && num > 0 ? await gh($, `/repos/${owner}/${name}/pulls/${num}`, true) : null
        const base = String(pull?.base?.ref ?? '')
        if (what === 'merge_pull_request' && owner && name && num > 0) {
          const same = known.find(k => k.toLowerCase() === `${owner}/${name}`.toLowerCase()) ?? `${owner}/${name}`
          // The server said nothing of a failure, but GitHub shows the PR unmerged: look once more.
          if (pull?.merged === false) {
            await mergeCalled($, same, { num, head: '' }, calledAt, false, skipCi)
            return ran
          }
          ownPulls.add(`${same}#${num}`)
          toldMerges.add(`${same}#${num}`)
        }
        if (owner && name) await watch($, `${owner}/${name}`, what, branch, undefined, skipCi, base ? { show: base } : {})
      }
    } catch (err) {
      await log($, `tool.call: ${String(err)}`)
    }
    return ran
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Text, Button, Link, Progress } = $.ui.resolve(e)
    // Right after /clear or a resume the state is still the old chat's: draw none of it. A render
    // never writes, so the switch itself is left to the timer, which is asked to hurry.
    const nowId = await $.session.id().catch(() => '')
    const other = Boolean(nowId && sessionKey && `s:${nowId}` !== sessionKey)
    if (other && !switching) {
      try {
        $.clock.after(0, () => {
          void checkSession($).catch(err => log($, `session: ${String(err)}`))
        })
      } catch {
        // The timer looks again in a moment.
      }
    }
    const { value: rawRuns = [] } = other ? { value: [] as GhRun[] } : await $.state.get(RUNS)
    const list = normRuns(rawRuns)
    const { value: tick = { now: 0 } } = await $.state.get(CLOCK)
    // The 1 s ticker runs only while a run is live: "3 min ago" must not freeze after.
    const clk = { now: Math.max(tick.now, Date.now()) }
    const { value: watching = [] } = other ? { value: [] as string[] } : await $.state.get(WATCHING)
    const { value: open = [] } = await $.state.get(OPEN)
    const { value: problem = null } = await $.state.get(PROBLEM)
    const { value: rawInfos = [] } = other ? { value: [] as GhRepoInfo[] } : await $.state.get(REPOS)
    const infos = normInfos(rawInfos)
    const { value: openCommits = [] } = await $.state.get(OPEN_COMMITS)
    const { value: sections = {} } = await $.state.get(SECTIONS)
    const { value: knownList = [] } = other ? { value: [] as string[] } : await $.state.get(KNOWN)
    const { value: locals = {} } = other ? { value: {} as Record<string, GhLocal> } : await $.state.get(LOCAL)
    const { value: since = 0 } = await $.state.get(SINCE)
    const width = Math.max(30, e.props.bodyColumns)
    // A block's border and padding take 4 columns, a card inside it 4 more.
    const bw = width - 4
    const cw = bw - 4

    // One block per repository: those with a run, a watch or commits, the newest activity first.
    const repos: string[] = []
    for (const r of [...list.filter(x => isLive(x.status)).map(x => x.repo), ...watching, ...knownList, ...list.map(x => x.repo), ...infos.map(x => x.repo), ...Object.keys(locals)]) {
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

    // Rows left for the steps of all cards in this drawing.
    let rowsLeft = MAX_ALL_ROWS
    const runCard = (r: GhRun, hue: string) => {
      const isRunLive = isLive(r.status)
      const isOpen = isRunLive || open.includes(r.id)
      const shown = isOpen ? capRows(r.jobs, Math.max(MIN_RUN_ROWS, Math.min(MAX_RUN_ROWS, rowsLeft))) : { jobs: [] as GhJob[], hidden: 0 }
      rowsLeft -= shown.jobs.reduce((n, j) => n + 1 + j.steps.length, 0)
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
            : NEUTRAL_WORDS[String(r.conclusion)]
              ? cap(NEUTRAL_WORDS[String(r.conclusion)]!)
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
            ? shown.jobs.map(j => (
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
          {shown.hidden ? <Text dimColor wrap="truncate-end">{cut(`${plural(shown.hidden, 'step', 'steps')} more on GitHub`, cw)}</Text> : null}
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

    const FILE_MARK: Record<string, string> = { added: 'A', removed: 'D', renamed: 'R', copied: 'C', untracked: '?', conflict: 'U' }
    const fileRow = (sha: string, f: GhFile, i: number, hue: string) => {
      const letter = FILE_MARK[f.status] ?? 'M'
      const color = f.status === 'removed' || f.status === 'conflict' ? BAD : hue
      const plus = f.additions > 0 ? `+${f.additions}` : ''
      const minus = f.deletions > 0 ? `−${f.deletions}` : ''
      const sizeW = (plus ? plus.length + 1 : 0) + minus.length
      const nameW = Math.max(6, cw - 2 - sizeW - 1)
      // Keep the file's own name: cut the path from the left.
      const parts = f.name.length > nameW ? graphemes(f.name) : []
      const name = parts.length > nameW ? `…${parts.slice(-(nameW - 1)).join('')}` : f.name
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
      const meta = [c.author, c.branch ?? '', ago(clk.now, c.at), c.files >= 0 ? filesWord(c.files) : ''].filter(Boolean).join(' · ')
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
      const checks = p.checks === 'ok' ? '✓ checks' : p.checks === 'fail' ? '✗ checks' : p.checks === 'running' ? '● checks' : p.checks === 'approval' ? 'needs approval' : ''
      const mark = p.state === 'merged' || p.state === 'closed' ? p.state : [p.state === 'draft' ? 'draft' : '', checks].filter(Boolean).join(' ')
      const color = p.checks === 'fail' ? BAD : p.state === 'closed' || (p.checks === 'none' && p.state !== 'merged') ? undefined : hue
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
          {(p.checkList ?? []).slice(0, MAX_CHECK_ROWS).map((c, i) => (
            <Text key={`pc-${p.number}-${i}`} color={tintOf(c.status, c.conclusion, hue)} wrap="truncate-end">
              {cut(`${markOf(c.status, c.conclusion)} ${c.name}`, cw)}
            </Text>
          ))}
          {(p.checkList?.length ?? 0) > MAX_CHECK_ROWS ? <Text dimColor>{`${plural(p.checkList!.length - MAX_CHECK_ROWS, 'more check', 'more checks')}`}</Text> : null}
          {p.url ? <Link key={`pl-${p.number}`} href={p.url} label="Open PR" /> : null}
        </Box>
      )
    }

    const localCard = (repo: string, l: GhLocal, hue: string) => {
      const openKey = `${repo}@local`
      const isOpen = openCommits.includes(openKey)
      const files = isOpen ? l.files : l.files.slice(0, SHOW_FILES)
      const ups = isOpen ? l.unpushed : l.unpushed.slice(0, SHOW_FILES)
      const hidden = l.files.length > SHOW_FILES || l.unpushed.length > SHOW_FILES
      const away = [l.ahead ? `${l.ahead} ahead` : '', l.behind ? `${l.behind} behind` : ''].filter(Boolean).join(', ')
      const meta = [l.branch === '(detached)' ? 'detached HEAD' : l.branch, !l.upstream ? 'no upstream' : away ? `${l.upstream}: ${away}` : '', ago(clk.now, l.at)].filter(Boolean).join(' · ')
      return (
        <Box key={`l-${repo}`} flexDirection="column" width={bw} marginTop={1} marginBottom={1} borderStyle="round" borderColor={hue} paddingX={1}>
          <Text bold wrap="truncate-end">
            {l.total ? `${filesWord(l.total)} changed` : 'No local changes'}
          </Text>
          <Text dimColor wrap="truncate-end">
            {cut(meta, cw)}
          </Text>
          {files.map((f, i) => fileRow(`local-${repo}`, f, i, hue))}
          {isOpen && l.total > l.files.length ? <Text dimColor>{`${filesWord(l.total - l.files.length)} more`}</Text> : null}
          {ups.length ? <Text dimColor>{`Not pushed: ${plural(l.unpushed.length, 'commit', 'commits')}`}</Text> : null}
          {ups.map(c => (
            <Box key={`u-${repo}-${c.sha}`} flexDirection="row" justifyContent="space-between" width={cw}>
              <Box width={Math.max(4, cw - c.sha.length - 1)}>
                <Text wrap="truncate-end">{cut(c.title, Math.max(4, cw - c.sha.length - 1))}</Text>
              </Box>
              <Text dimColor>{c.sha}</Text>
            </Box>
          ))}
          {hidden ? (
            <Button
              key={`morel-${repo}`}
              label={isOpen ? 'Collapse' : 'Show all'}
              onPress={async () => {
                const { value: cur = [] } = await $.state.get(OPEN_COMMITS)
                await $.state.set(OPEN_COMMITS, cur.includes(openKey) ? cur.filter(x => x !== openKey) : [...cur, openKey])
              }}
            />
          ) : null}
        </Box>
      )
    }

    const block = (repo: string, index: number) => {
      const hue = hues.get(repo) ?? LIVE
      const view = sections[repo] ?? {}
      // Runs of this chat only.
      const repoRuns = list.filter(x => x.repo === repo && (isLive(x.status) || x.startedAt >= since - SLACK_MS))
      const liveRuns = repoRuns.filter(x => isLive(x.status))
      const failed = failedNow(repoRuns)
      const info = infos.find(x => x.repo === repo)
      const isWaiting = watching.includes(repo) && !liveRuns.length
      // Only the sections where something happened in this chat get a button.
      const hasActions = repoRuns.length > 0 || isWaiting
      const hasCommits = Boolean(info && (info.commits.length || info.commitsDenied))
      const hasPulls = Boolean(info?.pulls.length)
      // Defaults: Actions open while a run is live, awaited or failed; PRs open when there are any;
      // commits open on the top block unless a PR is there. A click on a button wins over these.
      const showActions = hasActions && (view.actions ?? (liveRuns.length > 0 || isWaiting || failed.size > 0))
      const showPulls = hasPulls && (view.pulls ?? true)
      const showCommits = hasCommits && (view.commits ?? (index === 0 && !hasPulls))
      // The clone: open by itself only when nothing from GitHub takes the block.
      const local = locals[repo]
      const showLocal = Boolean(local) && (view.local ?? (index === 0 && !hasActions && !hasPulls && !hasCommits))
      const showAll = view.more ?? false
      // What runs now, else what is broken, else the newest: a green run must not cover a red one.
      const head = liveRuns[0] ?? repoRuns.find(x => failed.has(x.id)) ?? repoRuns[0]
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
      const tab = (label: string, isOn: boolean, key: keyof SectionView) => (
        <Button key={`tab-${repo}-${key}`} label={isOn ? `▾ ${label}` : `▸ ${label}`} onPress={toggle(repo, key, isOn)} />
      )
      return (
        <Box key={`blk-${repo}`} flexDirection="column" width={width} marginBottom={1} borderStyle="round" borderColor={hue} paddingX={1}>
          <Box flexDirection="row" justifyContent="space-between" alignItems="center" width={bw}>
            <Box flexDirection="row">
              <Text color={hue}>{'● '}</Text>
              <Text bold>{cut(short(repo), Math.max(6, Math.floor(bw / 2)))}</Text>
            </Box>
            <Box flexDirection="row" gap={1} alignItems="center">
              <Text color={statusColor} wrap="truncate-end">
                {cut(status, Math.max(4, bw - short(repo).length - 4 - CLOSE_W))}
              </Text>
              <Button
                key={`forget-${repo}`}
                label="✕"
                plain
                dimColor
                onPress={async () => {
                  await forget($, repo)
                }}
              />
            </Box>
          </Box>
          {hasPulls || hasActions || hasCommits || local ? (
            <Box flexDirection="row" gap={1} marginTop={1}>
              {hasPulls ? tab(`PR ${info?.pulls.length ?? 0}`, showPulls, 'pulls') : null}
              {hasActions ? tab(`Actions ${repoRuns.length}`, showActions, 'actions') : null}
              {hasCommits ? tab(`Commits ${info?.commits.length ?? 0}`, showCommits, 'commits') : null}
              {local ? tab(`Local ${local.total + local.unpushed.length}`, showLocal, 'local') : null}
            </Box>
          ) : null}
          {!hasActions && !hasCommits && !hasPulls && !local ? (
            <Box flexDirection="row" justifyContent="space-between" width={bw}>
              <Text dimColor wrap="truncate-end">{info ? 'Nothing in this chat yet.' : 'Loading…'}</Text>
              {info ? <Link key={`all-${repo}`} href={`https://github.com/${repo}/commits/${info.branch.split('/').map(encodeURIComponent).join('/')}`} label="All commits" /> : null}
            </Box>
          ) : null}
          {!showActions && !showCommits && !showPulls && !showLocal && last ? (
            <Text dimColor wrap="truncate-end">
              {cut(`Last commit: ${last.title} · ${last.sha} · ${ago(clk.now, last.at)}`, bw)}
            </Text>
          ) : null}
          {local && showLocal ? localCard(repo, local, hue) : null}
          {showPulls ? (
            <Box key={`pr-${repo}`} flexDirection="column" width={bw} marginTop={1}>
              {(info?.pulls ?? []).map(p => pullCard(repo, p, hue))}
            </Box>
          ) : null}
          {showActions ? (
            <Box key={`a-${repo}`} flexDirection="column" width={bw} marginTop={1}>
              {repoRuns.length === 0 ? <Text dimColor>Waiting for a run…</Text> : null}
              {repoRuns.map(r => runCard(r, hue))}
            </Box>
          ) : null}
          {showCommits ? (
            <Box key={`cm-${repo}`} flexDirection="column" width={bw} marginTop={1}>
              <Box flexDirection="row" justifyContent="space-between" width={bw}>
                <Text dimColor>{`Commits · ${info?.branch ?? ''}`}</Text>
                {info ? <Link key={`all-${repo}`} href={`https://github.com/${repo}/commits/${info.branch.split('/').map(encodeURIComponent).join('/')}`} label="All commits" /> : null}
              </Box>
              {info?.commitsDenied ? (
                <Text dimColor wrap="wrap">
                  No access: the GitHub token needs the Contents (read) permission.
                </Text>
              ) : null}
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
    // Live runs first, then failed ones: a newer finished run must hide neither.
    const failed = failedNow(list)
    const rank = (r: GhRun) => (isLive(r.status) ? 2 : failed.has(r.id) ? 1 : 0)
    const shown = list
      .filter(r => isLive(r.status) || clk.now - r.endedAt < BAND_HOLD_MS)
      .sort((x, y) => rank(y) - rank(x))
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
      const what = isLive(r.status) ? (total ? `${d}/${total} steps` : 'queued') : r.conclusion === 'success' ? 'done' : r.conclusion === 'cancelled' ? 'cancelled' : (NEUTRAL_WORDS[String(r.conclusion)] ?? 'failed')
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
