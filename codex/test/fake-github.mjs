// A small GitHub for tests: repositories with commits, pull requests and workflow runs whose
// steps go on with the clock. Also runs by itself: node test/fake-github.mjs <port> [seconds a run takes]
import http from 'node:http'
import { fileURLToPath } from 'node:url'

const iso = t => new Date(t).toISOString().replace(/\.\d+Z/, 'Z')
const STEPS = ['Set up job', 'Checkout', 'Run tests', 'Complete job']
const hex = n => n.toString(16).padEnd(40, 'a')

export class FakeGitHub {
  constructor({ now = Date.now, seconds = 20 } = {}) {
    Object.assign(this, { now, seconds })
    this.repos = new Map()
    this.asked = []
    this.fail = null
    this.seq = 100
  }
  repo(name) {
    const key = name.toLowerCase()
    if (!this.repos.has(key)) this.repos.set(key, { name, main: 'main', branches: { main: [] }, pulls: [], runs: [] })
    return this.repos.get(key)
  }
  commit(name, branch, message, { files = ['a.txt'], at = this.now(), sha = hex(++this.seq), bot = false } = {}) {
    const r = this.repo(name)
    const c = {
      sha, html_url: `https://github.com/${name}/commit/${sha}`, committer: { type: bot ? 'Bot' : 'User' }, author: { login: 'dev' },
      commit: { message, author: { name: 'Dev', date: iso(at) }, committer: { name: 'Dev', date: iso(at) } },
      stats: { additions: 3, deletions: 1 }, files: files.map(filename => ({ filename, status: 'modified', additions: 3, deletions: 1 })),
    }
    r.branches[branch] = [c, ...(r.branches[branch] ?? r.branches[r.main])]
    return sha
  }
  run(name, { workflow = 'ci', event = 'push', branch = 'main', conclusion = 'success', at = this.now() + 1000, sha = this.repo(name).branches[branch]?.[0]?.sha ?? hex(1), seconds = this.seconds } = {}) {
    const run = { id: ++this.seq, workflow, event, branch, conclusion, at, sha, seconds, attempt: 1, createdAt: at }
    this.repo(name).runs.unshift(run)
    return run
  }
  pull(name, { title = 'A change', head = 'feature', base = 'main', at = this.now(), state = 'open', merged_at = null, draft = false } = {}) {
    const r = this.repo(name)
    const number = r.pulls.length + 1
    const p = { number, title, state, draft, merged_at, closed_at: merged_at, created_at: iso(at), updated_at: iso(at), html_url: `https://github.com/${name}/pull/${number}`, head: { ref: head, sha: r.branches[head]?.[0]?.sha ?? hex(1), repo: { full_name: name } }, base: { ref: base } }
    r.pulls.unshift(p)
    return p
  }
  steps(run) {
    const each = (run.seconds * 1000) / STEPS.length
    const gone = this.now() - run.at
    return STEPS.map((name, i) => {
      const from = run.at + i * each
      const status = gone >= (i + 1) * each ? 'completed' : gone >= i * each ? 'in_progress' : 'queued'
      const bad = run.conclusion === 'failure' && i === 2
      return { name, status, conclusion: status === 'completed' ? (bad ? 'failure' : 'success') : null, started_at: status === 'queued' ? null : iso(from), completed_at: status === 'completed' ? iso(from + each) : null }
    })
  }
  runJson(r, run) {
    const gone = this.now() - run.at
    const status = run.stuck ?? (gone >= run.seconds * 1000 ? 'completed' : 'in_progress')
    return {
      id: run.id, name: run.workflow, display_title: 'title', event: run.event, head_branch: run.branch, head_sha: run.sha, status, conclusion: status === 'completed' ? run.conclusion : null,
      run_attempt: run.attempt, html_url: `https://github.com/${r.name}/actions/runs/${run.id}`, created_at: iso(run.createdAt), run_started_at: iso(run.at), updated_at: iso(Math.min(this.now(), run.at + run.seconds * 1000)),
    }
  }
  answer(url) {
    this.asked.push(url)
    if (this.fail) return { status: this.fail, body: {} }
    const u = new URL(url, 'https://api.github.com')
    const m = /^\/repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(u.pathname)
    const r = m && this.repos.get(m[1].toLowerCase())
    if (!r) return { status: 404, body: {} }
    const p = m[2] ?? ''
    const ok = body => ({ status: 200, body })
    let k
    if (!p) return ok({ full_name: r.name, default_branch: r.main })
    if (p === 'commits') return r.branches[u.searchParams.get('sha')] ? ok(r.branches[u.searchParams.get('sha')].slice(0, Number(u.searchParams.get('per_page')))) : { status: 404, body: {} }
    if ((k = /^commits\/(\w+)$/.exec(p))) return ok(Object.values(r.branches).flat().find(c => c.sha === k[1]))
    if (p === 'pulls') return ok(r.pulls.filter(x => u.searchParams.get('state') !== 'closed' || x.state === 'closed'))
    if ((k = /^pulls\/(\d+)$/.exec(p))) {
      const hit = r.pulls.find(x => x.number === Number(k[1]))
      return hit ? ok({ ...hit, changed_files: 2 }) : { status: 404, body: {} }
    }
    const visible = r.runs.filter(x => x.at <= this.now())
    if (p === 'actions/runs') {
      const sha = u.searchParams.get('head_sha')
      const list = visible.filter(x => !sha || x.sha === sha).slice(0, Number(u.searchParams.get('per_page')))
      return ok({ total_count: list.length, workflow_runs: list.map(x => this.runJson(r, x)) })
    }
    if ((k = /^actions\/runs\/(\d+)(\/jobs)?$/.exec(p))) {
      const run = visible.find(x => x.id === Number(k[1]))
      if (!run) return { status: 404, body: {} }
      const j = this.runJson(r, run)
      return ok(k[2] ? { total_count: 1, jobs: [{ id: run.id * 10, name: 'build', status: j.status, conclusion: j.conclusion, started_at: iso(run.at), completed_at: j.status === 'completed' ? iso(run.at + run.seconds * 1000) : null, steps: this.steps(run) }] } : j)
    }
    return { status: 404, body: {} }
  }
  /** In place of fetch. */
  fetch = async url => {
    const { status, body } = this.answer(String(url))
    return new Response(JSON.stringify(body), { status })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const hub = new FakeGitHub({ seconds: Number(process.argv[3] ?? 20) })
  http.createServer((req, res) => {
    // POST /_/<method> [name, options] sets the scene.
    if (req.url.startsWith('/_/')) {
      let b = ''
      req.on('data', d => (b += d)).on('end', () => res.end(JSON.stringify(hub[req.url.slice(3)](...JSON.parse(b)) ?? null)))
      return
    }
    const { status, body } = hub.answer(req.url)
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body))
  }).listen(Number(process.argv[2]))
}
