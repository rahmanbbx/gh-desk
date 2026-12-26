import { expect, mock, test } from 'claude-code/testing'

// 0.12.1: one group of tests per fix.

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

function github(o: { runs?: () => unknown[]; commits?: () => unknown[] }) {
  return (url: string): Answer => {
    if (/\/jobs/.test(url)) return [200, { jobs: [] }]
    if (/\/actions\/runs/.test(url)) return [200, { workflow_runs: o.runs?.() ?? [] }]
    if (/\/commits\?/.test(url)) return [200, o.commits?.() ?? []]
    if (/\/commits\//.test(url)) return [200, { files: [], stats: {} }]
    if (/\/pulls\?/.test(url)) return [200, []]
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
    return { result: w.out(command), isError: w.isError?.(command) }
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

// --- 1: a failed run is not trimmed --------------------------------------------------------------

test('0.12.1-1 the failed run of eight workflows stays in the pane with Actions open', async ($, on) => {
  const w = world({ gh: github({ runs: () => Array.from({ length: 8 }, (_, i) => mkRun(i + 1, `wf${i + 1}`, NOW + 1000 + i * 100, i === 0 ? 'failure' : 'success')) }) })
  const clock = engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  const s = await drawn($)
  expect(s).toContain('Actions 7') // the newest six and the failed one
  expect(s).toContain('✗ wf1')
  expect(s).toContain('"toggle-1"') // its card is drawn: the section is open
})

test('0.12.1-1 a failure a later run of the same workflow fixed is trimmed like any other', async ($, on) => {
  const w = world({
    gh: github({ runs: () => [mkRun(1, 'wf', NOW + 500, 'failure'), ...Array.from({ length: 7 }, (_, i) => mkRun(i + 2, i === 6 ? 'wf' : `wf${i}`, NOW + 1000 + i * 100, 'success'))] }),
  })
  const clock = engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  const s = await drawn($)
  expect(s).toContain('Actions 6')
  expect(s).not.toContain('✗')
})

// --- 2: the header and the band name the failed run ----------------------------------------------

test('0.12.1-2 the block header names the failed run, not a newer green one', async ($, on) => {
  const w = world({ gh: github({ runs: () => [mkRun(1, 'tests', NOW + 1000, 'failure'), mkRun(2, 'lint', NOW + 3000, 'success')] }) })
  const clock = engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  const s = await drawn($)
  expect(s).toContain('✗ tests · ')
  expect(s).not.toContain('✓ lint · just now')
})

test('0.12.1-2 a live run still leads the header', async ($, on) => {
  const w = world({ gh: github({ runs: () => [mkRun(1, 'tests', NOW + 1000, 'failure'), mkRun(2, 'lint', NOW + 3000, null)] }) })
  const clock = engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  expect(await drawn($)).toContain('● lint · ')
})

test('0.12.1-2 the row above the prompt names the failed run too', async ($, on) => {
  const w = world({ gh: github({ runs: () => [mkRun(1, 'tests', NOW + 1000, 'failure'), mkRun(2, 'lint', NOW + 3000, 'success')] }) })
  const clock = engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  const ui = await $.ui.mount({ plugin: 'gh-desk', component: 'AbovePrompt', surface: 'desktop', props: { bodyColumns: 80, hasSurvey: false } } as never)
  expect(JSON.stringify(await ui.drawn())).toContain('✗ app · tests · failed')
  await ui.unmount()
})

// --- 3: the shell's folder after Claude Code puts it back ----------------------------------------

const RESET = { stdout: 'ok\n', stderr: 'Shell cwd was reset to C:\\repo' }

for (const [label, second] of [['dispatch', 'gh workflow run ci.yml'], ['quiet push', 'git push -q origin main']] as const) {
  test(`0.12.1-3 after "Shell cwd was reset" a ${label} belongs to the folder it was reset to`, async ($, on) => {
    const w = world({ out: c => (c.startsWith('cd ') ? RESET : '') })
    engine(on, w)
    await $.session.start(START)
    await $.tool.call({ tool: 'Bash', command: 'cd /c/work/other && git status' })
    await $.tool.call({ tool: 'Bash', command: second })
    expect(watched(w)).toEqual(['octo/root'])
  })
}

test('0.12.1-3 the reset is read from a failed call too', async ($, on) => {
  const w = world({ out: c => (c.includes('make') ? 'make: *** failed\nShell cwd was reset to C:\\repo' : ''), isError: c => c.includes('make') })
  engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'cd /c/work/other' })
  await $.tool.call({ tool: 'Bash', command: 'make' })
  await $.tool.call({ tool: 'Bash', command: 'gh workflow run ci.yml' })
  expect(watched(w)).toEqual(['octo/root'])
})

test('0.12.1-3 a cd in a background command does not move the shell', async ($, on) => {
  const w = world({ out: () => '' })
  engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'cd /c/work/other && npm run dev', run_in_background: true } as never)
  await $.tool.call({ tool: 'Bash', command: 'gh workflow run ci.yml' })
  expect(watched(w)).toEqual(['octo/root'])
})

test('0.12.1-3 text in the middle of the output that quotes the note is not a reset', async ($, on) => {
  const w = world({ out: c => (c.startsWith('cd ') ? { stdout: '', stderr: 'Shell cwd was reset to C:\\repo\nmore text' } : '') })
  engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'cd /c/work/other && cat notes.txt' })
  await $.tool.call({ tool: 'Bash', command: 'gh workflow run ci.yml' })
  expect(watched(w)).toEqual(['octo/other'])
})

// --- 4: a failed save is tried again soon ---------------------------------------------------------

const knownOf = (w: World, sid: string) => (w.store.get(`s:${sid}`) as { known?: string[] } | undefined)?.known

test('0.12.1-4 a save the store refused is written within half a minute', async ($, on) => {
  const w = world()
  const clock = engine(on, w)
  await $.session.start(START)
  w.setFails = 2
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  expect(knownOf(w, 'A')).toEqual([])
  await clock.advance(16_000)
  await clock.advance(16_000)
  expect(knownOf(w, 'A')).toEqual(['octo/app'])
  // One log line for the streak, not one per try.
  expect(w.logs.filter(l => /store: /.test(l.slice(-200))).length).toBe(1)
})

test('0.12.1-4 the old list every chat shared is deleted only when it is there', async ($, on) => {
  const w = world()
  w.store.set('known', ['octo/x'])
  engine(on, w)
  await $.session.start(START)
  expect(w.store.has('known')).toBe(false)
})

// --- 5: an unreadable entry on a chat switch is not replaced --------------------------------------

test('0.12.1-5 a store that cannot be read during a chat switch keeps the saved entry', async ($, on) => {
  const w = world()
  w.store.set('s:B', { since: NOW - 600_000, known: ['octo/old'], at: NOW })
  const clock = engine(on, w)
  await $.session.start(START)
  w.sid = 'B'
  w.getFails = true
  await clock.advance(16_000)
  expect(w.store.get('s:B')).toEqual({ since: NOW - 600_000, known: ['octo/old'], at: NOW })
  // A push meanwhile is kept, and both are saved once the store answers.
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  w.getFails = false
  await clock.advance(16_000)
  expect([...(knownOf(w, 'B') ?? [])].sort()).toEqual(['octo/app', 'octo/old'])
  expect((w.store.get('s:B') as { since: number }).since).toBe(NOW - 600_000)
})

// --- 6: whose token is used -----------------------------------------------------------------------

const server = (token: string) => ({ mcpServers: { github: { headers: { Authorization: `Bearer ${token}` } } } })
const MINE = fake('github_pat', 'M')
const OTHER = fake('ghp', 'O')
const push = async (on: unknown, $: any, w: World) => {
  const clock = engine(on, w)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  return [...new Set(w.auth)]
}

test('0.12.1-6 the header of the github server is sent as it is', async ($, on) => {
  expect(await push(on, $, world({ config: server(MINE) }))).toEqual([`Bearer ${MINE}`])
})
test('0.12.1-6 the environment token wins over the file', async ($, on) => {
  expect(await push(on, $, world({ config: server(MINE), env: { GITHUB_TOKEN: 'from-env' } }))).toEqual(['Bearer from-env'])
})
test("0.12.1-6 this project's server comes before the one for every project", async ($, on) => {
  const config = { ...server(OTHER), projects: { 'C:/client': server(OTHER), 'c:\\repo': server(MINE) } }
  expect(await push(on, $, world({ config }))).toEqual([`Bearer ${MINE}`])
})
test('0.12.1-6 a token of another project, another server or an old prompt is never used', async ($, on) => {
  const config = {
    mcpServers: { files: { headers: { Authorization: `Bearer ${OTHER}` } } },
    projects: { 'C:/client': { ...server(OTHER), history: [{ display: `use ${OTHER}` }] } },
  }
  expect(await push(on, $, world({ config }))).toEqual([])
})
test('0.12.1-6 a file that is being rewritten is not searched for tokens', async ($, on) => {
  expect(await push(on, $, world({ config: `{"history":["${OTHER}` }))).toEqual([])
})
test('0.12.1-6 a token in a text the mod logs is hidden', async ($, on) => {
  // The log names the repository a push reached: here the name itself looks like a token.
  const w = world({ out: () => ({ stdout: '', stderr: PUSHED.stderr.replace('octo/app', `octo/${MINE}`) }) })
  await push(on, $, w)
  expect(w.logs.some(l => l.includes('[hidden]'))).toBe(true)
  expect(w.logs.some(l => l.includes(MINE))).toBe(false)
})

// --- 7: a person's commit made elsewhere is followed, a bot's or [skip ci] is not; none opens the pane (0.12.5) ------------------------------------------

const commit = (sha: string, o: { message?: string; name?: string; author?: string; type?: string } = {}) => ({
  sha,
  commit: { message: o.message ?? 'work', author: { name: o.author ?? o.name ?? 'Me', date: iso(NOW + 60_000) }, committer: { name: o.name ?? 'Me', date: iso(NOW + 60_000) } },
  committer: { login: 'x', type: o.type ?? 'User' },
  html_url: 'https://github.com/octo/app/commit/x',
})

for (const [label, added, follows] of [
  ['a commit of a person', [commit('b')], true],
  ['a commit of a git bot on a person\'s account', [commit('b', { name: 'job-search-bot' })], false],
  ['a commit of GitHub Actions', [commit('b', { name: 'github-actions[bot]', type: 'Bot' })], false],
  ['a commit marked [skip ci]', [commit('b', { message: 'docs [skip ci]' })], false],
  ['a person\'s commit under a bot\'s', [commit('c', { name: 'release-bot' }), commit('b')], true],
  ['a bot\'s pull request merged by a person', [commit('b', { author: 'dependabot[bot]', name: 'GitHub' })], true],
  ['a person whose name ends in "bot"', [commit('b', { name: 'Anna Talbot' })], true],
] as const) {
  test(`0.12.1-7 ${label} ${follows ? 'is followed' : 'is not followed'}, the pane stays closed`, async ($, on) => {
    let list: unknown[] = [commit('a')]
    const w = world({ gh: github({ commits: () => list }) })
    w.store.set('s:A', { since: NOW - 60_000, known: ['octo/app'], at: NOW })
    const clock = engine(on, w)
    await $.session.start(START)
    await clock.advance(1000)
    expect(w.opens).toBe(0)
    list = [...added, commit('a')]
    await clock.advance(61_000)
    await clock.advance(1000)
    expect(w.logs.some(l => l.includes('watch octo/app (new commit)'))).toBe(follows)
    expect(w.opens).toBe(0)
  })
}
