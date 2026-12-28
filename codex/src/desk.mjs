// One chat's desk: folds the hook's events, asks GitHub and git, and keeps what the panel shows.
import { localState } from './git.mjs'
import { SKIP_CI_RE } from './shell.mjs'
import { read } from './store.mjs'

// A run may show up this long after a push or a workflow start.
export const GRACE_MS = 150_000
// Shorter where no run is expected ([skip ci]) or the run is there already (gh run watch).
const QUICK_MS = 20_000
// Clocks differ, and a run may be created a moment before the command ends.
const SLACK_MS = 20_000
// A run that starts right after another one ended (workflow_run) belongs to the same work.
const CHAIN_MS = 15_000
const POLL_MS = 5000
const INFO_MS = 60_000
const LOCAL_MS = 5000
// Live runs that wait for an approval are asked about once a minute.
const STUCK_MS = 5 * 60_000
const KEEP_RUNS = 6
const MAX_LIVE = 8
const KEEP_COMMITS = 5
const KEEP_PULLS = 5
const KEEP_FILES = 50
const KEEP_BRANCHES = 2
const MAX_REPOS = 8
const MAX_JOB_PAGES = 5
const PULLS_RETRY_MS = 10 * 60_000

const ms = s => (typeof s === 'string' ? Date.parse(s) || 0 : 0)
const DISPATCHED = new Set(['workflow_dispatch', 'repository_dispatch', 'workflow_run'])
const line1 = s => String(s ?? '').split('\n')[0]
export const isLive = r => r.status !== 'completed'

const jobOf = j => ({
  id: Number(j.id),
  name: String(j.name ?? ''),
  status: String(j.status ?? ''),
  conclusion: j.conclusion ?? null,
  startedAt: ms(j.started_at),
  endedAt: ms(j.completed_at),
  steps: (Array.isArray(j.steps) ? j.steps : []).map(s => ({
    name: String(s.name ?? ''),
    status: String(s.status ?? ''),
    conclusion: s.conclusion ?? null,
    startedAt: ms(s.started_at),
    endedAt: ms(s.completed_at),
  })),
})
const runOf = (r, repo) => ({
  id: Number(r.id),
  repo,
  name: String(r.name ?? r.display_title ?? 'workflow'),
  event: String(r.event ?? ''),
  branch: String(r.head_branch ?? ''),
  sha: String(r.head_sha ?? '').slice(0, 7),
  title: line1(r.display_title ?? r.head_commit?.message),
  status: String(r.status ?? ''),
  conclusion: r.conclusion ?? null,
  attempt: Number(r.run_attempt) || 1,
  url: String(r.html_url ?? ''),
  // A re-run keeps its id and created_at and gets a new run_started_at.
  startedAt: Math.max(ms(r.created_at), ms(r.run_started_at)),
  endedAt: r.status === 'completed' ? ms(r.updated_at) : 0,
  jobs: [],
})

/**
 * The runs that belong to this chat. A mark is a moment the chat started something:
 * { at, grace, branches (null: any), live }. A run counts when it started within a mark's time;
 * while one is live, and shortly after, the mark stays open for the runs that follow it.
 * Worked out afresh from the marks each time, so a restarted server finds the same runs.
 */
export function runsOf(marks, runs, now) {
  const open = marks.map(m => ({ ...m, end: (m.until ?? m.at) + m.grace, shas: new Set() }))
  const out = []
  for (const r of [...runs].sort((a, b) => a.startedAt - b.startedAt)) {
    // A schedule is never this chat's doing.
    if (r.event === 'schedule') continue
    let mine = false
    for (const m of open) {
      if (m.run && m.run !== r.id) continue
      if (m.branches && !m.branches.includes(r.branch)) continue
      if (m.dispatch && !DISPATCHED.has(r.event) && !(r.attempt > 1) && !m.shas.has(r.sha)) continue
      const early = r.startedAt < m.at - SLACK_MS
      // `gh run watch` follows a run that may have started long before.
      if (early && !(m.live && (isLive(r) || r.endedAt >= m.at - SLACK_MS))) continue
      // Late: only what follows from a run of this mark, or a busy repository would never end.
      const chained = r.event === 'workflow_run' || m.shas.has(r.sha)
      if (r.startedAt > m.end && !(chained && r.startedAt <= (m.chain ?? 0))) continue
      mine = m.found = true
      m.shas.add(r.sha)
      m.chain = Math.max(m.chain ?? 0, (isLive(r) ? now : r.endedAt) + CHAIN_MS)
    }
    if (mine) out.push(r)
  }
  const waiting = open.some(m => !m.found && !m.quiet && now < m.end)
  const polling = waiting || out.some(isLive) || open.some(m => now < Math.max(m.end, m.chain ?? 0))
  return { runs: out, waiting, polling }
}

const byBot = c => c.committer?.type === 'Bot' || /(?:\[bot\]|(?:^|[-_. ])bot)$/i.test(String(c.commit?.committer?.name ?? '').trim())
const madeAt = c => ms(c.commit?.committer?.date) || ms(c.commit?.author?.date)

class Repo {
  constructor(name) {
    this.name = name
    this.marks = []
    // The branches this chat pushed to, the newest first; the default branch is always looked at too.
    this.branches = []
    // branch -> the commit it was at before this chat's first push there ('' for a new branch).
    this.from = new Map()
    this.heads = new Map()
    this.main = ''
    this.runs = []
    this.jobs = new Map()
    this.commits = []
    this.pulls = []
    this.checks = new Map()
    this.own = new Set()
    this.asked = new Set()
    this.merged = new Set()
    this.pendingMerges = []
    this.pullsDenied = false
    this.pullsRetryAt = 0
    this.commitsDenied = false
    this.problem = null
    this.waiting = false
    this.polling = false
    this.pollAt = 0
    // Looks in a row that brought no answer: tried again, ever more seldom.
    this.misses = 0
    this.infoAt = 0
    this.local = null
    this.localDir = ''
    this.localAt = 0
    this.remote = false
    this.hidden = false
    this.usedAt = 0
  }

  follow(branch) {
    if (!branch) return
    this.branches = [branch, ...this.branches.filter(b => b !== branch)].slice(0, 1 + KEEP_BRANCHES)
  }

  mark(m) {
    this.marks.push(m)
    // Old marks go, but not those of the runs still shown.
    if (this.marks.length > 60) this.marks.splice(0, this.marks.length - 60)
    this.misses = 0
    this.pollAt = 0
    this.remote = true
    this.hidden = false
  }
}

export class Desk {
  constructor(id, { github, now = Date.now, readEvents = read, local = localState } = {}) {
    Object.assign(this, { id, github, now, readEvents, readLocal: local })
    this.offset = 0
    this.since = 0
    this.cwd = ''
    this.terminal = false
    // The Markdown panel's file, once it was asked for.
    this.panel = ''
    this.repos = new Map()
    this.commitDetails = new Map()
    this.pullFiles = new Map()
    this.busy = null
    this.eventAt = 0
    this.version = 0
  }

  repo(name) {
    const key = name.toLowerCase()
    let r = this.repos.get(key)
    if (!r) {
      r = new Repo(name)
      this.repos.set(key, r)
      while (this.repos.size > MAX_REPOS) {
        const old = [...this.repos.entries()].filter(([k]) => k !== key).sort((a, b) => a[1].usedAt - b[1].usedAt)[0]
        this.repos.delete(old[0])
      }
    }
    return r
  }

  /** Takes in what the hook wrote since the last look. */
  fold() {
    const { events, next } = this.readEvents(this.id, this.offset)
    this.offset = next
    for (const e of events) this.take(e)
    // A chat the plugin was switched on in later has no start: from now on.
    if (!this.since) this.since = this.now()
    return events.length
  }

  take(e) {
    const at = Number(e.at) || this.now()
    this.since ||= at
    if (e.type === 'start') {
      this.since = Math.min(this.since, at)
      this.cwd = String(e.cwd ?? '')
      this.heard(e.originator)
      return
    }
    if (e.type === 'panel') {
      this.panel = String(e.file ?? '')
      return
    }
    if (e.type === 'asked') {
      this.heard(e.originator)
      return
    }
    if (typeof e.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(e.repo)) return
    this.eventAt = Math.max(this.eventAt, at)
    const r = this.repo(e.repo)
    r.usedAt = Math.max(r.usedAt, at)
    if (e.type === 'local') {
      r.localDir = String(e.dir ?? '')
      r.localAt = 0
      return
    }
    if (e.type === 'hide') {
      r.hidden = true
      return
    }
    r.infoAt = 0
    if (e.type === 'own') r.own.add(Number(e.num))
    else if (e.type === 'checks') {
      r.asked.add(e.num ? Number(e.num) : `@${e.head}`)
      r.remote = true
      r.hidden = false
      r.checks.clear()
    } else if (e.type === 'show') {
      r.remote = true
      r.hidden = false
    } else if (e.type === 'merge') {
      r.pendingMerges.push({ num: Number(e.num) || 0, head: String(e.head ?? ''), at, until: Math.max(at, Number(e.until) || 0), skip: e.skip === true, tries: 0 })
      r.remote = true
      r.hidden = false
    } else if (e.type === 'watch') {
      if (e.branch) {
        r.follow(e.branch)
        if (e.from !== undefined && !r.from.has(e.branch)) r.from.set(e.branch, String(e.from))
      }
      const until = Math.max(at, Number(e.until) || 0)
      r.mark({ at, until, dispatch: e.why === 'dispatch', run: Number(e.run) || 0, grace: e.quick || e.skip ? QUICK_MS : GRACE_MS, branches: e.branch && !e.wide && (e.why === 'push' || e.why === 'pull request') ? [e.branch] : null, live: e.live === true, quiet: e.quick === true || e.skip === true })
    }
  }

  // "codex-tui", "codex_cli_rs": a terminal shows files, not app panels.
  heard(originator) {
    if (originator) this.terminal = /tui|cli|exec/i.test(String(originator))
  }

  shown() {
    return [...this.repos.values()].filter(r => !r.hidden && (r.remote || r.local)).sort((a, b) => b.usedAt - a.usedAt)
  }

  /** Something runs or is expected: look often. */
  get live() {
    return [...this.repos.values()].some(r => !r.hidden && (r.polling || r.pendingMerges.length > 0))
  }

  /** One round: reads the events and asks what is due. Calls that overlap share one round. */
  tick() {
    this.busy ??= this.round().finally(() => {
      this.busy = null
    })
    return this.busy
  }

  async round() {
    this.fold()
    await Promise.all([...this.repos.values()].filter(r => !r.hidden).map(r => this.update(r)))
    this.version += 1
  }

  async update(r) {
    const now = this.now()
    if (r.localDir && now >= r.localAt) {
      r.localAt = now + LOCAL_MS
      const got = await this.readLocal(r.localDir).catch(() => null)
      // The folder is gone or git is busy: what the panel shows stays.
      if (got) r.local = got
    }
    if (!r.remote) return
    if (r.pendingMerges.length) await this.settleMerges(r)
    if ((r.polling || r.pollAt === 0) && now >= r.pollAt) {
      const stuck = r.runs.some(isLive) && !r.waiting && r.runs.filter(isLive).every(x => x.status !== 'in_progress' && now - x.startedAt > STUCK_MS)
      // Many runs at once cost a request each: looked at half as often.
      const many = r.runs.filter(isLive).length > 4
      r.pollAt = now + (stuck ? INFO_MS : many ? 2 * POLL_MS : POLL_MS)
      await this.pollRuns(r)
    }
    if (now >= r.infoAt) {
      r.infoAt = now + INFO_MS
      await this.loadInfo(r)
    }
  }

  async settleMerges(r) {
    const now = this.now()
    const left = []
    for (const m of r.pendingMerges) {
      if (m.next > now) {
        left.push(m)
        continue
      }
      const res = await this.github.get(m.num ? `/repos/${r.name}/pulls/${m.num}` : `/repos/${r.name}/pulls?state=closed&sort=updated&direction=desc&per_page=10`)
      const list = Array.isArray(res.data) ? res.data : res.data ? [res.data] : []
      const hit = list.find(p => ms(p.merged_at) >= m.at - SLACK_MS && (!m.head || p.head?.ref === m.head))
      if (hit) {
        r.own.add(Number(hit.number))
        r.merged.add(Number(hit.number))
        r.follow(String(hit.base?.ref ?? ''))
        const skip = m.skip || SKIP_CI_RE.test(String(hit.title ?? ''))
        const base = String(hit.base?.ref ?? '')
        r.mark({ at: m.at, until: Math.max(m.until, ms(hit.merged_at)), grace: skip ? QUICK_MS : GRACE_MS, branches: base ? [base] : null, live: false, quiet: skip })
        r.infoAt = 0
      } else if (m.tries < 3) left.push({ ...m, tries: m.tries + 1, next: now + 3000 })
      // Not merged yet (--auto): the minute's look notices the merge when it happens.
      else if (m.num && list.some(p => p.state === 'open')) r.own.add(m.num)
    }
    r.pendingMerges = left
  }

  async pollRuns(r) {
    const { status, data } = await this.github.get(`/repos/${r.name}/actions/runs?per_page=30`)
    const now = this.now()
    if (!data) {
      if (status === 404) {
        r.problem = 'Not found on GitHub, or the token cannot read it'
        r.polling = false
        r.waiting = false
      } else if (status === 403) r.problem = 'No access to Actions (403): the token needs Actions (read)'
      // The watch ends with its time also when GitHub does not answer.
      const again = runsOf(r.marks, r.runs, now)
      if (status === 404) return
      // Not seen yet after a restart or an outage: asked again until GitHub answers.
      r.misses += 1
      r.waiting = again.waiting
      r.polling = true
      r.pollAt = now + Math.min(POLL_MS * 2 ** Math.min(r.misses - 1, 6), INFO_MS)
      return
    }
    r.problem = null
    r.misses = 0
    const list = (Array.isArray(data.workflow_runs) ? data.workflow_runs : []).map(x => runOf(x, r.name))
    // Runs seen before that newer ones pushed off the list: the live ones are asked for by id.
    for (const old of r.runs) {
      if (list.some(x => x.id === old.id)) continue
      if (!isLive(old)) {
        list.push(old)
        continue
      }
      const one = await this.github.get(`/repos/${r.name}/actions/runs/${old.id}`)
      if (one.data) list.push(runOf(one.data, r.name))
      else if (one.status !== 404) list.push(old)
    }
    const got = runsOf(r.marks, list, now)
    const mine = got.runs.sort((a, b) => b.startedAt - a.startedAt)
    const keep = [...mine.filter(isLive).slice(0, MAX_LIVE), ...mine.filter(x => !isLive(x))].filter((x, i) => isLive(x) || i < KEEP_RUNS).sort((a, b) => b.startedAt - a.startedAt)
    let ended = false
    for (const run of keep) {
      const old = r.jobs.get(run.id)
      const key = `${run.status}/${run.attempt}`
      if (old && old.key === key && !isLive(run)) {
        run.jobs = old.jobs
        continue
      }
      if (old && isLive({ status: old.key.split('/')[0] }) && !isLive(run)) ended = true
      const jobs = await this.loadJobs(run)
      run.jobs = jobs ?? old?.jobs ?? []
      // Not loaded: asked again next time.
      r.jobs.set(run.id, { key: jobs ? key : 'in_progress/0', jobs: run.jobs })
    }
    for (const id of [...r.jobs.keys()]) if (!keep.some(x => x.id === id)) r.jobs.delete(id)
    r.runs = keep
    r.waiting = got.waiting
    r.polling = got.polling || keep.some(x => r.jobs.get(x.id)?.key === 'in_progress/0' && now - x.endedAt < GRACE_MS)
    if (ended) {
      // A finished run often means new commits or other checks.
      r.infoAt = 0
      r.checks.clear()
    }
  }

  async loadJobs(run) {
    const all = []
    for (let page = 1; page <= MAX_JOB_PAGES; page += 1) {
      const { data } = await this.github.get(`/repos/${run.repo}/actions/runs/${run.id}/jobs?per_page=100${page > 1 ? `&page=${page}` : ''}`)
      if (!Array.isArray(data?.jobs)) return null
      all.push(...data.jobs)
      if (!data.jobs.length || all.length >= Number(data.total_count ?? 0)) break
    }
    return all.map(jobOf)
  }

  /** Commits and pull requests: once a minute, and after a push or a finished run. */
  async loadInfo(r) {
    if (!r.main) {
      const { status, data } = await this.github.get(`/repos/${r.name}`)
      if (!data) {
        if (status === 404) r.problem = 'Not found on GitHub, or the token cannot read it'
        return
      }
      r.main = String(data.default_branch ?? 'main')
      // GitHub's own spelling.
      if (String(data.full_name ?? '').toLowerCase() === r.name.toLowerCase()) r.name = String(data.full_name)
    }
    await this.loadCommits(r)
    await this.loadPulls(r)
  }

  async loadCommits(r) {
    const lists = []
    for (const b of new Set([...r.branches, r.main])) {
      const { status, data } = await this.github.get(`/repos/${r.name}/commits?sha=${encodeURIComponent(b)}&per_page=${KEEP_COMMITS}`)
      if (Array.isArray(data)) lists.push({ branch: b, list: data })
      else if (status === 403) {
        r.commitsDenied = true
        return
      } else if (status === 404 || status === 422) {
        // The branch is gone (merged and deleted), or the default one was renamed.
        if (b === r.main) r.main = ''
        r.branches = r.branches.filter(x => x !== b)
      } else if (status !== 409) return
    }
    r.commitsDenied = false
    const mainShas = new Set((lists.find(l => l.branch === r.main)?.list ?? []).map(c => String(c.sha)))
    const shown = r.branches[0] ?? r.main
    const picked = new Map()
    for (const { branch, list } of lists) {
      // A new commit on a followed branch that this chat did not push: its run is listed too.
      const head = String(list[0]?.sha ?? '')
      const before = r.heads.get(branch)
      if (head) r.heads.set(branch, head)
      if (before && head && before !== head && branch === shown) {
        const at = list.findIndex(c => String(c.sha) === before)
        const added = list.slice(0, at < 0 ? undefined : at)
        if (added.some(c => !byBot(c) && !SKIP_CI_RE.test(String(c.commit?.message ?? '')))) {
          r.marks.push({ at: this.now() - INFO_MS, grace: GRACE_MS, branches: [branch], live: false, quiet: true })
          r.pollAt = 0
        }
      }
      // How many commits from the top this chat pushed. On a new branch: those the default one lacks.
      const old = r.from.get(branch)
      let pushed = 0
      if (old) {
        const at = list.findIndex(c => String(c.sha).startsWith(old))
        pushed = at >= 0 ? at : list.length >= KEEP_COMMITS ? list.length : 0
      } else if (old === '') pushed = branch === r.main ? list.length : Math.max(0, list.findIndex(c => mainShas.has(String(c.sha))))
      list.forEach((c, i) => {
        if ((i < pushed || madeAt(c) >= this.since - SLACK_MS) && !picked.has(c.sha)) picked.set(c.sha, { c, branch })
      })
    }
    const out = []
    for (const { c, branch } of [...picked.values()].sort((a, b) => madeAt(b.c) - madeAt(a.c)).slice(0, KEEP_COMMITS * 2)) {
      const sha = String(c.sha)
      let d = this.commitDetails.get(sha)
      if (!d) {
        const { data } = await this.github.get(`/repos/${r.name}/commits/${sha}`)
        if (data) {
          const files = Array.isArray(data.files) ? data.files : []
          d = {
            files: files.length,
            additions: Number(data.stats?.additions ?? 0),
            deletions: Number(data.stats?.deletions ?? 0),
            fileList: files.slice(0, KEEP_FILES).map(f => ({ name: String(f.filename ?? ''), status: String(f.status ?? 'modified'), additions: Number(f.additions ?? 0), deletions: Number(f.deletions ?? 0) })),
          }
          if (this.commitDetails.size > 300) this.commitDetails.clear()
          this.commitDetails.set(sha, d)
        }
      }
      out.push({
        sha: sha.slice(0, 7), title: line1(c.commit?.message), author: String(c.commit?.author?.name ?? c.author?.login ?? ''), at: madeAt(c), url: String(c.html_url ?? ''), branch,
        files: -1, additions: 0, deletions: 0, fileList: [], ...d,
      })
    }
    r.commits = out
  }

  async loadPulls(r) {
    const now = this.now()
    if (now < r.pullsRetryAt) return
    const { status, data } = await this.github.get(`/repos/${r.name}/pulls?state=all&sort=updated&direction=desc&per_page=20`)
    if (status === 403) {
      r.pullsDenied = true
      r.pullsRetryAt = now + PULLS_RETRY_MS
      return
    }
    // No answer: what the panel shows stays.
    if (!Array.isArray(data)) return
    r.pullsDenied = false
    const list = [...data]
    // An older pull request that was asked about is not among the latest ones.
    for (const n of r.asked) {
      if (typeof n !== 'number' || list.some(p => Number(p.number) === n)) continue
      const one = await this.github.get(`/repos/${r.name}/pulls/${n}`)
      if (one.data?.number) list.push(one.data)
    }
    const isOpen = p => p.state !== 'closed' && !p.merged_at
    const isAsked = p => r.asked.has(Number(p.number)) || (isOpen(p) && r.asked.has(`@${String(p.head?.ref ?? '')}`))
    const isOwn = p => r.own.has(Number(p.number)) || (r.branches.includes(String(p.head?.ref ?? '')) && p.head?.ref !== r.main && String(p.head?.repo?.full_name ?? r.name).toLowerCase() === r.name.toLowerCase())
    const was = p => r.pulls.find(x => x.number === Number(p.number))
    const fresh = list
      .filter(p => isAsked(p) || (isOpen(p) ? ms(p.updated_at) : isOwn(p) || was(p) ? ms(p.merged_at) || ms(p.closed_at) : 0) >= this.since - SLACK_MS)
      .sort((a, b) => Number(isAsked(b)) - Number(isAsked(a)) || Number(isOpen(b)) - Number(isOpen(a)) || Number(isOwn(b)) - Number(isOwn(a)))
      .slice(0, KEEP_PULLS)
    const out = []
    for (const p of fresh) {
      const number = Number(p.number)
      const mergedAt = ms(p.merged_at)
      // The chat's own pull request, merged on the website or by auto-merge: its runs are on the base branch.
      if (mergedAt && isOwn(p) && !r.merged.has(number)) {
        r.merged.add(number)
        r.follow(String(p.base?.ref ?? ''))
        r.mark({ at: mergedAt - 5000, grace: GRACE_MS, branches: p.base?.ref ? [String(p.base.ref)] : null, live: false, quiet: SKIP_CI_RE.test(String(p.title ?? '')) })
        r.infoAt = 0
      }
      const sha = String(p.head?.sha ?? '')
      const key = `${r.name}#${number}@${sha}`
      if (!this.pullFiles.has(key)) {
        const full = p.changed_files === undefined ? (await this.github.get(`/repos/${r.name}/pulls/${number}`)).data : p
        if (this.pullFiles.size > 500) this.pullFiles.clear()
        if (full) this.pullFiles.set(key, Number(full.changed_files ?? 0))
      }
      const checks = isOpen(p) && sha ? await this.loadChecks(r, sha) : { state: 'none', list: [] }
      out.push({
        number, title: String(p.title ?? ''), head: String(p.head?.ref ?? ''), base: String(p.base?.ref ?? ''), url: String(p.html_url ?? ''),
        at: mergedAt || ms(p.closed_at) || ms(p.created_at), files: this.pullFiles.get(key) ?? -1,
        checks: checks.state, checkList: checks.list,
        state: mergedAt ? 'merged' : !isOpen(p) ? 'closed' : p.draft === true ? 'draft' : 'open',
      })
    }
    r.pulls = out
  }

  /** The Actions runs of a pull request's head commit, one line per workflow. */
  async loadChecks(r, sha) {
    const { data } = await this.github.get(`/repos/${r.name}/actions/runs?head_sha=${sha}&per_page=20`)
    if (!Array.isArray(data?.workflow_runs)) return r.checks.get(sha) ?? { state: 'none', list: [] }
    const list = []
    for (const x of data.workflow_runs) {
      const name = String(x.name ?? '')
      if (name && !list.some(c => c.name === name)) list.push({ name, status: String(x.status ?? ''), conclusion: x.conclusion ?? null, url: String(x.html_url ?? '') })
    }
    const state = !list.length
      ? 'none'
      : list.some(isLive)
        ? 'running'
        : list.some(x => ['failure', 'timed_out', 'cancelled', 'startup_failure'].includes(String(x.conclusion)))
          ? 'fail'
          : list.some(x => x.conclusion === 'action_required')
            ? 'approval'
            : 'ok'
    const got = { state, list }
    r.checks.set(sha, got)
    return got
  }

  /** What every view draws from. */
  snapshot() {
    return {
      session: this.id,
      now: this.now(),
      since: this.since,
      live: this.live,
      problem: this.github.problem && this.shown().some(r => r.remote) ? this.github.problem : null,
      repos: this.shown().map(r => ({
        repo: r.name, branch: r.branches[0] ?? r.main, remote: r.remote, waiting: r.waiting, problem: r.problem,
        runs: r.runs, commits: r.commits, commitsDenied: r.commitsDenied, pulls: r.pulls, pullsDenied: r.pullsDenied, local: r.local,
      })),
    }
  }
}
