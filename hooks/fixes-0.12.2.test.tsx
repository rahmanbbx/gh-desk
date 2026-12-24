import { expect, mock, test } from 'claude-code/testing'

// 0.12.2: merges, pull requests, several branches, gh and API writes.

const NOW = Date.now()
const iso = (t: number) => new Date(t).toISOString()
const fake = (kind: string, c: string) => [kind, c.repeat(30)].join('_')
const START = { cwd: 'C:/repo', surface: 'desktop', isInteractive: true } as const

type Answer = [number, unknown]
type World = {
  sid: string
  store: Map<string, unknown>
  setFails: number
  getFails: boolean
  env: Record<string, string>
  config: unknown
  auth: string[]
  logs: string[]
  opens: number
  gh: (url: string) => Answer
  out: (command: string) => unknown
  git?: (argv: string[]) => string | undefined
  isError?: (command: string) => boolean
}

const world = (o: Partial<World> = {}): World => ({
  sid: 'A',
  store: new Map(),
  setFails: 0,
  getFails: false,
  env: {},
  config: { mcpServers: { github: { headers: { Authorization: `Bearer ${fake('github_pat', 'X')}` } } } },
  auth: [],
  logs: [],
  opens: 0,
  gh: github({}),
  out: () => PUSHED,
  ...o,
})

const PUSHED = { stdout: '', stderr: 'To https://github.com/octo/app.git\n   37846b8..5b191de  main -> main\n' }

// A small GitHub: branches with their commits, pull requests, runs.
type Pull = Record<string, unknown> & { number: number }
type Hub = { branches: Record<string, unknown[]>; pulls: Pull[]; runs: unknown[]; pullsStatus?: number; headRuns?: unknown[] }
const hub = (o: Partial<Hub> = {}): Hub => ({ branches: { main: [] }, pulls: [], runs: [], ...o })
function github(h: Partial<Hub>) {
  return (url: string): Answer => {
    if (/\/jobs/.test(url)) return [200, { jobs: [] }]
    if (/\/actions\/runs\?head_sha/.test(url)) return [200, { workflow_runs: h.headRuns ?? [] }]
    const run = /\/actions\/runs\/(\d+)$/.exec(url)
    if (run) return [200, h.runs?.find(r => (r as { id: number }).id === Number(run[1]))]
    if (/\/actions\/runs/.test(url)) return [200, { workflow_runs: h.runs ?? [] }]
    const at = /\/commits\?sha=([^&]+)/.exec(url)
    if (at) {
      const list = h.branches?.[decodeURIComponent(at[1]!)]
      return list ? [200, list.slice(0, 5)] : [404, {}]
    }
    if (/\/commits\//.test(url)) return [200, { files: [], stats: {} }]
    if (h.pullsStatus && /\/pulls/.test(url)) return [h.pullsStatus, {}]
    const one = /\/pulls\/(\d+)$/.exec(url)
    if (one) {
      const p = h.pulls?.find(x => x.number === Number(one[1]))
      return p ? [200, { ...p, merged: Boolean(p.merged_at), changed_files: 1 }] : [404, {}]
    }
    if (/\/pulls\?/.test(url)) return [200, (h.pulls ?? []).filter(p => !/state=closed/.test(url) || p.state === 'closed')]
    return [200, { default_branch: 'main', full_name: url.split('/repos/')[1] ?? 'octo/app' }]
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engine = (on: any, w: World) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  const clock = mock.clock(on, { now: NOW })
  on('store.get', (_: unknown, e: unknown) => {
    if (w.getFails) throw new Error('Lock file is already being held')
    return { value: w.store.get((e as { key: string }).key) }
  })
  on('store.set', (_: unknown, e: unknown) => {
    if (w.setFails > 0) {
      w.setFails -= 1
      throw new Error('Lock file is already being held')
    }
    const { key, value } = e as { key: string; value: unknown }
    w.store.set(key, JSON.parse(JSON.stringify(value)))
    return { value: undefined }
  })
  on('store.delete', (_: unknown, e: unknown) => {
    w.store.delete((e as { key: string }).key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...w.store.keys()] }))
  on('session.id', () => ({ value: w.sid }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => {
    w.opens += 1
    return { value: { isPlaced: true } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', (_: unknown, e: unknown) => {
    const text = JSON.stringify(e)
    const name = ['GITHUB_TOKEN', 'GH_TOKEN', 'USERPROFILE'].find(n => text.includes(`"${n}"`))
    return { value: name === 'USERPROFILE' ? 'C:\\Users\\me' : name ? w.env[name] : undefined }
  })
  // The remote of a folder: octo/<its last part>; the chat's root is octo/root.
  on('process.run', (_: unknown, e: unknown) => {
    const argv = (e as { argv?: string[] }).argv ?? []
    const own = w.git?.(argv)
    if (own !== undefined) return { value: { exitCode: own ? 0 : 1, stdout: own, stderr: '' } }
    const dir = (argv[argv.indexOf('-C') + 1] ?? '').replace(/\\/g, '/')
    return { value: { exitCode: 0, stdout: `https://github.com/octo/${dir === 'C:/repo' ? 'root' : dir.split('/').pop()}.git\n`, stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.list', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', (_: unknown, e: unknown) => {
    w.logs.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    if (!(e as { path: string }).path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: typeof w.config === 'string' ? w.config : JSON.stringify(w.config) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    const { url, init } = e as { url: string; init?: { headers?: Record<string, string> } }
    w.auth.push(String(init?.headers?.Authorization ?? JSON.stringify(e)))
    const [status, body] = w.gh(url)
    return { value: { status, ok: status >= 200 && status < 300, headers: {}, text: JSON.stringify(body) } }
  })
  on('tool.call', (_: unknown, e: unknown) => {
    const command = String((e as { command?: string }).command ?? '')
    return { result: w.out(command || String((e as { tool?: string }).tool)), isError: w.isError?.(command) }
  })
  return clock
}

const mkRun = (id: number, name: string, at: number, conclusion: string | null) => ({
  id,
  name,
  event: 'push',
  head_branch: 'main',
  head_sha: 'abcdef0123',
  status: conclusion ? 'completed' : 'in_progress',
  conclusion,
  html_url: `https://github.com/octo/app/actions/runs/${id}`,
  created_at: iso(at),
  run_started_at: iso(at),
  updated_at: iso(at + 5000),
})

const PANE = { plugin: 'gh-desk', component: 'Pane', requestId: 'github', surface: 'desktop', props: { title: 'GitHub', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as never
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const drawn = async ($: any): Promise<string> => {
  const ui = await $.ui.mount(PANE)
  try {
    return JSON.stringify(await ui.drawn())
  } finally {
    await ui.unmount()
  }
}
const watched = (w: World) => [...new Set(w.logs.map(l => /watch (\S+) \((?!new commit)/.exec(l.slice(-200))?.[1]).filter((x): x is string => !!x))]

const commit = (sha: string, title: string, at: number, o: Record<string, unknown> = {}) => ({
  sha: sha.padEnd(40, '0'),
  commit: { message: title, author: { name: 'Me', date: iso(at) }, committer: { name: 'GitHub', date: iso(at) } },
  committer: { login: 'web-flow', type: 'User' },
  html_url: 'https://github.com/octo/app/commit/x',
  ...o,
})
const pull = (number: number, o: Record<string, unknown> = {}): Pull => ({
  number,
  title: `pr${number}`,
  state: 'open',
  draft: false,
  merged_at: null,
  closed_at: null,
  created_at: iso(NOW),
  updated_at: iso(NOW + 1000),
  head: { ref: 'feat', sha: `h${number}` },
  base: { ref: 'main' },
  html_url: `https://github.com/octo/app/pull/${number}`,
  ...o,
})
const mergeOnGithub = (h: Hub, at: number, o: { base?: string; run?: string } = {}) => {
  const base = o.base ?? 'main'
  Object.assign(h.pulls[0]!, { state: 'closed', merged_at: iso(at), closed_at: iso(at), updated_at: iso(at) })
  h.branches[base] = [commit('fff', 'Merge pull request #1', at), ...(h.branches[base] ?? [])]
  h.runs.unshift({ ...mkRun(900, o.run ?? 'deploy', at + 1000, null), head_branch: base })
}
const PUSHED_FEAT = { stdout: '', stderr: 'To https://github.com/octo/app.git\n * [new branch]      feat -> feat\n' }
const allWatches = (w: World) => w.logs.map(l => /watch (\S+ \([^)]*\))/.exec(l.slice(-200))?.[1]).filter((x): x is string => !!x)
const bash = ($: any, command: string) => $.tool.call({ tool: 'Bash', command })

// The chat pushed feat and opened PR 1 for it; the wait for its runs is long over.
async function onFeat($: any, on: unknown, h: Hub, o: Partial<World> = {}) {
  h.branches.main = [commit('aaa', 'old main', NOW - 3600_000)]
  h.branches.feat = [commit('bbb', 'feature work', NOW + 1000)]
  h.pulls = [pull(1)]
  const w = world({ gh: github(h), out: c => (c.startsWith('git push') ? PUSHED_FEAT : ''), ...o })
  const clock = engine(on, w)
  await $.session.start(START)
  await bash($, 'git push -u origin feat')
  await clock.advance(200_000)
  await clock.advance(1000)
  w.logs.length = 0
  w.opens = 0
  return { w, clock, now: NOW + 201_000 }
}

// --- merges ---------------------------------------------------------------------------------------

test('0.12.2 gh pr merge shows the merge commit, the merged PR and the run on main', async ($, on) => {
  const h = hub()
  const { w, clock } = await onFeat($, on, h, {
    out: c => {
      if (c.startsWith('gh pr merge')) mergeOnGithub(h, NOW + 201_000)
      return c.startsWith('git push') ? PUSHED_FEAT : ''
    },
  })
  await bash($, 'gh pr merge 1 -R octo/app --merge')
  await clock.advance(3500)
  const s = await drawn($)
  expect(s).toContain('deploy')
  expect(s).toContain('"merged"')
  expect(s).toContain('Commits 2')
  expect(w.opens).toBeGreaterThan(0)
  // The refresh that sees the merged PR does not announce it a second time.
  await clock.advance(130_000)
  expect(allWatches(w)).toEqual(['octo/app (merge)'])
})

for (const [label, gone] of [['the branch kept', false], ['the branch deleted', true]] as const) {
  test(`0.12.2 a merge on the website is noticed within a minute, ${label}`, async ($, on) => {
    const h = hub()
    const { w, clock, now } = await onFeat($, on, h)
    mergeOnGithub(h, now)
    if (gone) delete h.branches.feat
    await clock.advance(62_000)
    await clock.advance(4000)
    const s = await drawn($)
    expect(s).toContain('deploy')
    expect(s).toContain('"merged"')
    expect(allWatches(w).length).toBe(1)
    await clock.advance(130_000)
    expect(allWatches(w).length).toBe(1)
  })
}

test('0.12.2 gh pr merge --auto promises nothing, and the later merge is noticed', async ($, on) => {
  const h = hub()
  const { w, clock, now } = await onFeat($, on, h)
  await bash($, 'gh pr merge 1 -R octo/app --auto --squash')
  await clock.advance(5000)
  expect(w.opens).toBe(0)
  expect(await drawn($)).not.toContain('waiting for a run')
  mergeOnGithub(h, now + 5000)
  await clock.advance(62_000)
  await clock.advance(4000)
  expect(await drawn($)).toContain('deploy')
  expect(allWatches(w)).toEqual(['octo/app (merged)'])
})

test("0.12.2 a colleague's merge is not announced, their commit on main is listed", async ($, on) => {
  const h = hub()
  const { w, clock, now } = await onFeat($, on, h)
  h.pulls.push(pull(7, { head: { ref: 'theirs', sha: 'h7' }, state: 'closed', merged_at: iso(now), closed_at: iso(now) }))
  h.branches.main!.unshift(commit('ccc', 'their work', now, { parents: [{ sha: 'x' }, { sha: 'y' }] }))
  await clock.advance(62_000)
  await clock.advance(2000)
  expect(w.opens).toBe(0)
  const s = await drawn($)
  expect(s).toContain('Commits 2')
  expect(s).not.toContain('#7')
})

test('0.12.2 a merge the token cannot look up is believed when the command worked', async ($, on) => {
  const w = world({ gh: github(hub({ pullsStatus: 403 })), out: () => '' })
  engine(on, w)
  await $.session.start(START)
  await bash($, 'gh pr merge 1 -R o/r --merge')
  expect(watched(w)).toEqual(['o/r'])
})

const merged = () => hub({ pulls: [pull(1, { state: 'closed', merged_at: iso(NOW + 500), closed_at: iso(NOW + 500), head: { ref: 'feature/x', sha: 'h' } })] })
for (const [tool, command, repos] of [
  ['Bash', 'gh pr merge 1 -R o/r --squash --delete-branch', ['o/r']],
  ['Bash', 'gh pr merge --merge', ['octo/root']],
  ['Bash', 'gh pr merge feature/x --squash', ['octo/root']],
  ['Bash', 'cd /c/work/app && gh pr merge 1 --merge', ['octo/app']],
  ['Bash', 'gh pr merge https://github.com/o/r/pull/1 --merge', ['o/r']],
  ['Bash', 'GH_REPO=o/r gh pr merge 1 --merge', ['o/r']],
  ['Bash', 'R=o/r; gh pr merge 1 -R $R --merge', ['o/r']],
  ['Bash', 'gh -R o/r pr merge 1 --merge', ['o/r']],
  ['Bash', 'gh pr merge 1 -Ro/r --merge', ['o/r']],
  ['Bash', 'for r in o/a o/b; do gh pr merge 1 -R $r --merge; done', ['o/a', 'o/b']],
  ['Bash', 'for n in 1 2; do gh pr merge $n -R o/r --merge; done', ['o/r']],
  ['Bash', 'gh api -X PUT repos/o/r/pulls/1/merge', ['o/r']],
  ['Bash', 'curl -X PUT https://api.github.com/repos/o/r/pulls/1/merge', ['o/r']],
  ['PowerShell', '$R = "o/r"; gh pr merge 1 -R $R --merge', ['o/r']],
  ['PowerShell', 'Invoke-RestMethod -Method Put -Uri "https://api.github.com/repos/o/r/pulls/1/merge"', ['o/r']],
] as const) {
  test(`0.12.2 merge: ${command}`, async ($, on) => {
    const w = world({ gh: github(merged()), out: () => '' })
    engine(on, w)
    await $.session.start(START)
    await $.tool.call({ tool, command } as never)
    expect(watched(w).sort()).toEqual([...repos])
  })
}

for (const [command, out] of [
  ['gh pr merge 1 -R o/r --merge || true', 'X Pull request #1 is not mergeable'],
  ['gh pr merge 1 -R o/r --merge 2>&1 | tail -5', 'GraphQL: Base branch was modified'],
  ['gh pr merge 1 -R o/r --merge; echo done', 'done'],
] as const) {
  test(`0.12.2 a merge that did not happen shows nothing: ${command}`, async ($, on) => {
    const w = world({ gh: github(hub({ pulls: [pull(1)] })), out: () => out })
    const clock = engine(on, w)
    await $.session.start(START)
    await bash($, command)
    await clock.advance(5000)
    expect(watched(w)).toEqual([])
    expect(w.opens).toBe(0)
  })
}

// --- other writes -----------------------------------------------------------------------------------

for (const [command, repos, out] of [
  ['gh pr create --fill', ['o/new'], 'https://github.com/o/new/pull/5'],
  ['gh pr create -R o/r --title x --body y', ['o/r'], ''],
  ['gh pr reopen 1 -R o/r', ['o/r'], ''],
  ['gh pr ready 1 -R o/r', ['o/r'], ''],
  ['gh release create v1 -R o/r --generate-notes', ['o/r'], ''],
  ['gh api -X PUT repos/o/r/contents/a.txt -f message=x', ['o/r'], ''],
  ['gh api repos/o/r/pulls -f title=x -f head=f -f base=main', ['o/r'], ''],
  ['for r in o/a o/b; do gh workflow run ci.yml -R $r; done', ['o/a', 'o/b'], ''],
] as const) {
  test(`0.12.2 write: ${command}`, async ($, on) => {
    const w = world({ gh: github(hub()), out: () => out })
    engine(on, w)
    await $.session.start(START)
    await bash($, command)
    expect(watched(w).sort()).toEqual([...repos])
  })
}

for (const command of [
  'gh pr merge --help',
  'gh pr merge 1 -R o/r --disable-auto',
  'gh pr create -R o/r --dry-run --title x --body y',
  'gh pr create -R o/r --web',
  'gh pr view 1 -R o/r',
  'gh pr list -R o/r',
  'gh pr checks 1 -R o/r',
  'gh pr comment 1 -R o/r -b "gh pr merge 1"',
  'gh pr close 1 -R o/r',
  'echo "gh pr merge 1 -R o/r --merge"',
  'grep -rn "gh pr merge" docs/',
  'git commit -m "gh pr merge 1 -R o/r"',
  'gh api repos/o/r/pulls/1/merge',
  'gh api repos/o/r/contents/a.txt',
  'gh api -X GET repos/o/r/actions/runs/5/rerun',
  'gh pr merge 1 -R ghe.corp.com/o/r --merge',
  'gh pr merge https://ghe.corp.com/o/r/pull/1 --merge',
  'echo o/a | xargs -I{} gh workflow run ci.yml -R {}',
  'gh workflow run ci.yml -R $(cat repo.txt)',
]) {
  test(`0.12.2 shows nothing: ${command}`, async ($, on) => {
    const w = world({ gh: github(merged()), out: () => '' })
    const clock = engine(on, w)
    await $.session.start(START)
    await bash($, command)
    await clock.advance(5000)
    expect(watched(w)).toEqual([])
    expect(w.opens).toBe(0)
  })
}

for (const [command, out, repos] of [
  ['gh workflow run ci.yml -R o/r && npm test', 'npm ERR! Test failed', ['o/r']],
  ['gh workflow run ci.yml -R o/r && gh run watch 5 -R o/r --exit-status', 'X main ci - 5', ['o/r']],
  ['gh workflow run ci.yml -R o/r && npm test', 'could not find any workflows named ci.yml', []],
  ['npm test && gh workflow run ci.yml -R o/r', 'npm ERR! Test failed', []],
] as const) {
  test(`0.12.2 a failed call "${command}" (${out}) shows ${repos.length ? 'the run' : 'nothing'}`, async ($, on) => {
    const w = world({ gh: github(hub()), out: () => out, isError: () => true })
    engine(on, w)
    await $.session.start(START)
    await bash($, command)
    expect(watched(w)).toEqual([...repos])
  })
}

test("0.12.2 in a fork's clone gh works on the parent repository", async ($, on) => {
  const w = world({
    gh: github(hub()),
    out: () => '',
    git: a => (a.some(x => x.includes('gh-resolved')) ? 'remote.upstream.gh-resolved base\n' : a.includes('get-url') ? `https://github.com/${a.includes('upstream') ? 'o/up' : 'me/up'}.git\n` : undefined),
  })
  engine(on, w)
  await $.session.start(START)
  await bash($, 'cd /c/work/fork && gh workflow run ci.yml')
  expect(watched(w)).toEqual(['o/up'])
})

// --- pull request cards ------------------------------------------------------------------------------

for (const [label, change, text] of [
  ['closed', { state: 'closed', closed_at: iso(NOW + 201_000) }, '"closed"'],
  ['turned into a draft', { draft: true }, '"draft"'],
] as const) {
  test(`0.12.2 a PR ${label} says so after gh pr close, without waiting for a run`, async ($, on) => {
    const h = hub()
    const { w, clock } = await onFeat($, on, h)
    Object.assign(h.pulls[0]!, change)
    await bash($, 'gh pr close 1 -R octo/app')
    await clock.advance(1500)
    expect(await drawn($)).toContain(text)
    expect(w.opens).toBe(0)
  })
}

test("0.12.2 a fork's PR that waits for approval is not red", async ($, on) => {
  const h = hub({ headRuns: [{ status: 'completed', conclusion: 'action_required' }] })
  await onFeat($, on, h)
  const s = await drawn($)
  expect(s).toContain('needs approval')
  expect(s).not.toContain('✗ checks')
})

test('0.12.2 five busy PRs of others do not hide its own', async ($, on) => {
  const h = hub()
  const { clock } = await onFeat($, on, h)
  h.pulls = [...[2, 3, 4, 5, 6].map(n => pull(n, { head: { ref: `x${n}`, sha: `h${n}` } })), h.pulls[0]!]
  await clock.advance(62_000)
  expect(await drawn($)).toContain('#1 pr1')
})

// --- GitHub MCP ----------------------------------------------------------------------------------------

const ID = 'mcp__0a1b2c3d-0000-4000-8000-00000000abcd__'
const mcp = ($: any, tool: string, args: Record<string, unknown>) => $.tool.call({ tool, owner: 'octo', repo: 'app', ...args })

test('0.12.2 a GitHub connector named by an id is recognised', async ($, on) => {
  const w = world({ gh: github(merged()), out: () => 'ok' })
  engine(on, w)
  await $.session.start(START)
  await mcp($, `${ID}merge_pull_request`, { pullNumber: 1 })
  expect(allWatches(w)).toEqual(['octo/app (merge_pull_request)'])
})

test('0.12.2 create_branch of another service is not GitHub', async ($, on) => {
  const w = world({ gh: github(hub()), out: () => 'ok' })
  engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: `${ID}create_branch`, project_id: 'p', name: 'dev' } as never)
  expect(allWatches(w)).toEqual([])
})

test('0.12.2 a merge the MCP server refused in plain text changes nothing', async ($, on) => {
  const h = hub()
  const { w, clock } = await onFeat($, on, h, { out: c => (c.startsWith('git push') ? PUSHED_FEAT : 'failed to merge pull request: 405') })
  await mcp($, 'mcp__github__merge_pull_request', { pullNumber: 1 })
  await clock.advance(5000)
  expect(w.opens).toBe(0)
  expect(await drawn($)).not.toContain('waiting for a run')
})

// --- several branches ------------------------------------------------------------------------------------

test('0.12.2 commits of main stay listed after a push of another branch', async ($, on) => {
  const h = hub({ branches: { main: [commit('aaa', 'main work', NOW + 1000)], 'gh-pages': [commit('ddd', 'Deploy site', NOW + 2000)] } })
  const w = world({ gh: github(h), out: c => ({ stdout: '', stderr: `To https://github.com/octo/app.git\n   1111111..2222222  x -> ${c.split(' ').pop()}\n` }) })
  const clock = engine(on, w)
  await $.session.start(START)
  await bash($, 'git push origin main')
  await bash($, 'git push origin gh-pages')
  await clock.advance(3500)
  const s = await drawn($)
  expect(s).toContain('main work')
  expect(s).toContain('Deploy site')
})

test('0.12.2 pushed commits made before the chat began are shown, older ones are not', async ($, on) => {
  const old = NOW - 7200_000
  const h = hub({ branches: { main: [commit('2222222', 'made earlier', old), commit('1111111', 'already there', old)] } })
  const w = world({ gh: github(h), out: () => ({ stdout: '', stderr: 'To https://github.com/octo/app.git\n   1111111..2222222  main -> main\n' }) })
  const clock = engine(on, w)
  await $.session.start(START)
  await bash($, 'git push origin main')
  await clock.advance(3500)
  const s = await drawn($)
  expect(s).toContain('made earlier')
  expect(s).not.toContain('already there')
})

test('0.12.2 a quiet push by URL follows the branch it names', async ($, on) => {
  const h = hub({ branches: { main: [], feat: [commit('bbb', 'feature work', NOW + 1000)] } })
  const w = world({ gh: github(h), out: () => '' })
  const clock = engine(on, w)
  await $.session.start(START)
  await bash($, 'git push -q https://github.com/octo/app.git HEAD:feat')
  await clock.advance(3500)
  expect(await drawn($)).toContain('feature work')
})

test('0.12.2 a chat resumed later follows its feature branch again', async ($, on) => {
  const h = hub({ branches: { main: [], feat: [commit('bbb', 'feature work', NOW - 1000)] } })
  const w = world({ gh: github(h) })
  w.store.set('s:A', { since: NOW - 600_000, known: ['octo/app'], at: NOW, branches: { 'octo/app': ['feat'] } })
  const clock = engine(on, w)
  await $.session.start(START)
  await clock.advance(1000)
  expect(await drawn($)).toContain('feature work')
})
