import { expect, mock, test } from 'claude-code/testing'

// 0.12.5: the pane opens only in the chat that pushed, also when several chats are busy at that moment.

const NOW = Math.floor(Date.now() / 1000) * 1000
const LOG = 'C:/repo/app/.git/logs/refs/remotes/origin/main'
const REMOTE = '[remote "origin"]\n\turl = https://github.com/octo/app.git\n'
const line = (at: number, msg = 'update by push') => `${'a'.repeat(40)} ${'b'.repeat(40)} Me <me@x> ${Math.floor(at / 1000)} +0400\t${msg}\n`

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\/\/\?\//, '')

type W = { git: Record<string, string>; logs: string[]; opens: number; store: Record<string, any>; commits: unknown[]; runs: unknown[]; run: (command: string) => unknown }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function boot(on: any, $: any, run: (command: string, w: W) => unknown = () => '') {
  const w: W = { git: { 'C:/repo/app/.git/config': REMOTE, [LOG]: line(NOW - 3600_000) }, logs: [], opens: 0, commits: [], runs: [], store: { 's:B': { since: NOW, known: [], at: NOW } }, run: c => run(c, w) }
  const clock = mock.clock(on, { now: NOW })
  const under = (dir: string) => Object.keys(w.git).filter(f => f.startsWith(`${dir}/`))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('store.get', (_: unknown, e: any) => ({ value: w.store[e.key] }))
  on('store.set', (_: unknown, e: any) => {
    w.store[e.key] = e.value
    return { value: undefined }
  })
  on('store.delete', (_: unknown, e: any) => {
    delete w.store[e.key]
    return { value: undefined }
  })
  on('store.keys', () => ({ value: Object.keys(w.store) }))
  on('session.id', () => ({ value: 'A' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('session.cwd', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => {
    w.opens += 1
    return { value: { isPlaced: true } }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', (_: unknown, e: unknown) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:/Users/me' : /GITHUB_TOKEN|GH_TOKEN/.test(JSON.stringify(e)) ? 'test-token' : undefined }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', (_: unknown, e: { path: string }) => {
    if (under(norm(e.path)).length) return { value: { kind: 'dir', size: 0, mtimeMs: 1, isLink: false } }
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, { path }: { path: string }) => {
    const e = { path: norm(path) }
    const names = new Map<string, string>()
    for (const f of under(e.path)) {
      const rest = f.slice(e.path.length + 1)
      names.set(rest.split('/')[0]!, rest.includes('/') ? 'dir' : 'file')
    }
    if (!names.size) throw new Error('ENOENT')
    return { value: [...names].map(([name, kind]) => ({ name, kind, size: (w.git[`${e.path}/${name}`] ?? '').length, mtimeMs: (w.git[`${e.path}/${name}`] ?? '').length, isLink: false })) }
  })
  on('fs.write', (_: unknown, e: unknown) => {
    w.logs.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: { path: string; offset?: number }) => {
    const text = w.git[norm(e.path)]
    if (text === undefined) throw new Error('ENOENT')
    return { value: text.slice(e.offset ?? 0) }
  })
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on('http.fetch', (_: unknown, e: any) => { const u = String(e.url ?? e.input?.url ?? JSON.stringify(e)); const d = /\/commits\?/.test(u) ? w.commits : /\/repos\/octo\/app($|")/.test(u) ? { default_branch: 'main', full_name: 'octo/app' } : /actions/.test(u) ? /runs\?/.test(u) ? { workflow_runs: w.runs } : { jobs: [] } : []; return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(d) } } })
  on('tool.call', async (_: unknown, e: { command?: string }) => ({ result: await w.run(String(e.command ?? '')) }))
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(5000)
  return { w, clock }
}

const shown = (w: W) => w.logs.filter(l => l.slice(-80).includes('watch octo/app (git ref)')).length
const claims = (w: W) => Object.keys(w.store).filter(k => k.startsWith('p:'))
// The claim of chat B for the push this chat claimed too.
const rival = (w: W, score: number) => {
  for (const k of claims(w)) w.store[k.replace(/:A$/, ':B')] = { score, at: NOW }
}
const commit = (sha: string, at: number) => ({
  sha: sha.repeat(40),
  html_url: 'x',
  commit: { message: 'work', author: { name: 'Me', date: new Date(at).toISOString() }, committer: { name: 'Me', date: new Date(at).toISOString() } },
  author: { login: 'me', type: 'User' },
  parents: [],
})

// Runs `command` for 40 s; git records a push in the middle of it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function during(on: any, $: any, command: string) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let clk: any
  const { w, clock } = await boot(on, $, async (_c, x) => {
    await clk.advance(1000)
    x.git[LOG] += line(clk.now())
    await clk.advance(1000)
    return ''
  })
  clk = clock
  await $.tool.call({ tool: 'Bash', command })
  await clock.advance(1000)
  return { w, clock }
}

for (const [mine, other, opens] of [
  ['npm test', 3, 0],
  ['npm test', 0, 0],
  ['python deploy.py', 1, 0],
  ['cd app && python deploy.py', 0, 1],
  ['cd app && python deploy.py', 1, 0],
  ['git -C "$DIR" push -q', 1, 1],
] as const)
  test(`0.12.5 a push while "${mine}" ran, another chat claims ${other}: ${opens ? 'shown' : 'not shown'}`, async ($, on) => {
    const { w, clock } = await during(on, $, mine)
    expect(claims(w).length).toBe(1)
    rival(w, other)
    await clock.advance(30_000)
    expect(shown(w)).toBe(opens)
    expect(w.opens).toBe(opens)
  })

test('0.12.5 a push command in that repository is shown at once', async ($, on) => {
  const { w } = await during(on, $, 'cd app && git push -q')
  expect(w.opens).toBeGreaterThan(0)
})

test('0.12.5 a guess no other chat claims is shown a little later', async ($, on) => {
  const { w, clock } = await during(on, $, 'python deploy.py')
  expect(w.opens).toBe(0)
  await clock.advance(30_000)
  expect(w.opens).toBe(1)
})

test('0.12.5 with no other chat a guess is shown at once', async ($, on) => {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let world: any
  const { w, clock } = await boot(on, $, (_c, x) => {
    x.git[LOG] += line(NOW + 5000)
    return ''
  })
  world = w
  delete world.store['s:B']
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  await clock.advance(1000)
  expect(w.opens).toBe(1)
})

test('0.12.5 output that shows the push makes the claim sure', async ($, on) => {
  const { w } = await boot(on, $, (_c, x) => {
    x.git[LOG] += line(NOW + 5000)
    return 'To https://github.com/octo/app.git\n   aaaaaaa..bbbbbbb  main -> main\n'
  })
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(w.opens).toBeGreaterThan(0)
  expect(claims(w).map(k => w.store[k].score)).toEqual([3])
})

test('0.12.5 a commit of another chat in a followed repository is listed without opening the pane', async ($, on) => {
  const { w, clock } = await boot(on, $, (_c, x) => {
    x.git[LOG] += line(NOW + 5000)
    return ''
  })
  w.commits = [commit('b', NOW)]
  await $.tool.call({ tool: 'Bash', command: 'cd app && git push -q' })
  await clock.advance(5 * 60_000)
  const before = w.opens
  expect(before).toBeGreaterThan(0)
  w.commits = [commit('c', clock.now()), commit('b', NOW)]
  w.git[LOG] += line(clock.now())
  const at = new Date(clock.now()).toISOString()
  w.runs = [{ id: 7, name: 'CI', event: 'push', head_branch: 'main', head_sha: 'c'.repeat(40), display_title: 'work', status: 'in_progress', conclusion: null, html_url: 'x', created_at: at, updated_at: at, run_started_at: at, run_attempt: 1 }]
  await clock.advance(5 * 60_000)
  expect(w.logs.some(l => l.includes('run octo/app CI #7'))).toBe(true)
  expect(w.logs.some(l => l.includes('watch octo/app (new commit)'))).toBe(true)
  expect(w.opens).toBe(before)
})
