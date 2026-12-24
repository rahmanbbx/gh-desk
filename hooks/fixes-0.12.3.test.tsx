import { expect, mock, test } from 'claude-code/testing'

// 0.12.3: a push another chat made in a shared folder is not this chat's push.

const NOW = Math.floor(Date.now() / 1000) * 1000
const LOG = 'C:/repo/app/.git/logs/refs/remotes/origin/main'
const REMOTE = '[remote "origin"]\n\turl = https://github.com/octo/app.git\n'
const line = (at: number, msg = 'update by push') => `${'a'.repeat(40)} ${'b'.repeat(40)} Me <me@x> ${Math.floor(at / 1000)} +0400\t${msg}\n`

const norm = (p: string) => p.replace(/\\/g, '/').replace(/^\/\/\?\//, '')

type W = { git: Record<string, string>; logs: string[]; opens: number; run: (command: string) => unknown }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function boot(on: any, $: any, run: (command: string, w: W) => unknown = () => '') {
  const w: W = { git: { 'C:/repo/app/.git/config': REMOTE, [LOG]: line(NOW - 3600_000) }, logs: [], opens: 0, run: c => run(c, w) }
  const clock = mock.clock(on, { now: NOW })
  const under = (dir: string) => Object.keys(w.git).filter(f => f.startsWith(`${dir}/`))
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('store.get', () => ({ value: undefined }))
  on('store.set', () => ({ value: undefined }))
  on('store.delete', () => ({ value: undefined }))
  on('store.keys', () => ({ value: [] }))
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
  on('env.get', (_: unknown, e: unknown) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:\\Users\\me' : undefined }))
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
  on('http.fetch', () => ({ value: { status: 404, ok: false, headers: {}, text: '{}' } }))
  on('tool.call', async (_: unknown, e: { command?: string }) => ({ result: await w.run(String(e.command ?? '')) }))
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(5000)
  return { w, clock }
}
const seen = (w: W) => w.logs.filter(l => l.slice(-80).includes('watch octo/app (git ref)')).length
const bg = (id: string) => ({ stdout: '', stderr: '', interrupted: false, backgroundTaskId: id })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const ended = ($: any, id: string, status = 'completed') =>
  $.session.append({
    door: 'queue',
    origin: { kind: 'engine' },
    uuid: 'u1',
    message: { type: 'user', role: 'user', content: [{ type: 'text', text: `<task-notification>\n<task-id>${id}</task-id>\n<status>${status}</status>\n</task-notification>` }] },
  })

test('0.12.3 a push of another chat in the shared folder shows nothing here', async ($, on) => {
  const { w, clock } = await boot(on, $)
  w.git[LOG] += line(clock.now())
  await clock.advance(16_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(16_000)
  expect(seen(w)).toBe(0)
  expect(w.opens).toBe(0)
})

test('0.12.3 commands of this chat before and after do not claim that push', async ($, on) => {
  const { w, clock } = await boot(on, $)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(5000)
  w.git[LOG] += line(clock.now())
  await clock.advance(5000)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  await clock.advance(16_000)
  expect(seen(w)).toBe(0)
})

for (const tool of ['Bash', 'PowerShell', 'mcp__git__push'] as const) {
  test(`0.12.3 a quiet push during this chat's own ${tool} call is shown`, async ($, on) => {
    const { w, clock } = await boot(on, $, (_, x) => {
      x.git[LOG] += line(clock.now())
      return ''
    })
    await $.tool.call({ tool, command: 'python deploy.py' } as never)
    await clock.advance(16_000)
    expect(seen(w)).toBe(1)
    expect(w.opens).toBeGreaterThan(0)
  })
}

test("0.12.3 a push by this chat's running background task is shown", async ($, on) => {
  const { w, clock } = await boot(on, $, () => bg('b1'))
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py', run_in_background: true } as never)
  await clock.advance(120_000)
  w.git[LOG] += line(clock.now())
  await clock.advance(16_000)
  expect(seen(w)).toBe(1)
})

for (const status of ['completed', 'failed', 'stopped']) {
  test(`0.12.3 a push after the background task ${status} is another chat's`, async ($, on) => {
    const { w, clock } = await boot(on, $, () => bg('b1'))
    await $.tool.call({ tool: 'Bash', command: 'python x.py', run_in_background: true } as never)
    await clock.advance(20_000)
    await ended($, 'b1', status)
    await clock.advance(5000)
    w.git[LOG] += line(clock.now())
    await clock.advance(16_000)
    expect(seen(w)).toBe(0)
  })
}

test('0.12.3 a push just before the background task ended is still shown', async ($, on) => {
  const { w, clock } = await boot(on, $, () => bg('b1'))
  await $.tool.call({ tool: 'Bash', command: 'python x.py', run_in_background: true } as never)
  await clock.advance(20_000)
  w.git[LOG] += line(clock.now())
  await ended($, 'b1')
  await clock.advance(16_000)
  expect(seen(w)).toBe(1)
})

test('0.12.3 the end of another task does not end this one', async ($, on) => {
  const { w, clock } = await boot(on, $, () => bg('b1'))
  await $.tool.call({ tool: 'Bash', command: 'python x.py', run_in_background: true } as never)
  await ended($, 'b2')
  await clock.advance(20_000)
  w.git[LOG] += line(clock.now())
  await clock.advance(16_000)
  expect(seen(w)).toBe(1)
})

test('0.12.3 a server left running in the background stops claiming pushes after an hour', async ($, on) => {
  const { w, clock } = await boot(on, $, () => bg('b1'))
  await $.tool.call({ tool: 'Bash', command: 'npm run dev', run_in_background: true } as never)
  await clock.advance(61 * 60_000)
  w.git[LOG] += line(clock.now())
  await clock.advance(16_000)
  expect(seen(w)).toBe(0)
})

for (const [tool, command, own] of [
  ['Bash', 'nohup python deploy.py > /dev/null 2>&1 &', true],
  ['Bash', 'python deploy.py &', true],
  ['PowerShell', 'Start-Process python deploy.py', true],
  ['PowerShell', 'Start-Process python deploy.py -Wait', false],
  ['Bash', 'npm test && npm run lint 2>&1', false],
  ['Bash', 'curl "https://x.test/?a=1&b=2"', false],
  ['PowerShell', '& "C:/x/git.exe" status', false],
] as const) {
  test(`0.12.3 a push a minute after "${command}" is ${own ? 'shown' : "another chat's"}`, async ($, on) => {
    const { w, clock } = await boot(on, $)
    await $.tool.call({ tool, command })
    await clock.advance(60_000)
    w.git[LOG] += line(clock.now())
    await clock.advance(16_000)
    expect(seen(w)).toBe(own ? 1 : 0)
  })
}

test('0.12.3 git remote rename is no push, a push after it is', async ($, on) => {
  let step = 0
  const NEW = LOG.replace('/origin/', '/old/')
  const { w, clock } = await boot(on, $, (_, x) => {
    step += 1
    if (step === 1) x.git[LOG] += line(clock.now())
    if (step === 2) {
      x.git[NEW] = x.git[LOG]! + line(clock.now(), 'remote: renamed refs/remotes/origin/main to refs/remotes/old/main')
      delete x.git[LOG]
      x.git['C:/repo/app/.git/config'] = REMOTE.replace('origin', 'old')
    }
    if (step === 3) x.git[NEW] += line(clock.now())
    return ''
  })
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  await clock.advance(16_000)
  expect(seen(w)).toBe(1)
  await $.tool.call({ tool: 'Bash', command: 'git remote rename origin old' })
  await clock.advance(16_000)
  expect(seen(w)).toBe(1)
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  await clock.advance(16_000)
  expect(seen(w)).toBe(2)
})
