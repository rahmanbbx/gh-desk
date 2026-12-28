import { expect, mock, test } from 'claude-code/testing'

// 0.13.1: GitHub's newer long tokens, with dots and dashes, are read and hidden whole.

// Made up here, put together at run time so that no scanner takes them for real ones.
const LONG = ['ghs', `${'A1b2'.repeat(10)}.${'c3-D'.repeat(10)}.${'e_5F'.repeat(6)}-Zz9`].join('_')
const LONG_PAT = ['github', 'pat', `${'K7'.repeat(20)}.${'m-8'.repeat(12)}-Qq`].join('_')
const PLAIN = ['ghp', 'O'.repeat(36)].join('_')

type World = { auth: string[]; logs: string[] }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function push(on: any, $: any, header: string, runName = 'ci'): Promise<World> {
  const w: World = { auth: [], logs: [] }
  const now = Date.now()
  const at = new Date(now + 1000).toISOString()
  // The log names every run it follows: the name is how a test puts a text of its own there.
  const run = { id: 1, name: runName, event: 'push', head_branch: 'main', head_sha: '5b191de'.padEnd(40, '0'), display_title: 'work', status: 'in_progress', conclusion: null, html_url: 'x', created_at: at, updated_at: at, run_started_at: at, run_attempt: 1 }
  const clock = mock.clock(on, { now })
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
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', () => ({ value: undefined }))
  on('env.get', (_: unknown, e: unknown) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:/Users/me' : undefined }))
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'https://github.com/octo/app.git\n', stderr: '' } }))
  on('fs.exists', () => ({ value: false }))
  for (const ev of ['fs.stat', 'fs.list'])
    on(ev, () => {
      throw new Error('ENOENT')
    })
  on('fs.read', (_: unknown, e: { path: string }) => {
    if (!e.path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: header } } } }) }
  })
  on('fs.write', (_: unknown, e: unknown) => {
    w.logs.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('http.fetch', (_: unknown, e: { url: string; init?: { headers?: Record<string, string> } }) => {
    w.auth.push(String(e.init?.headers?.Authorization ?? JSON.stringify(e)))
    const body = /\/jobs/.test(e.url) ? { jobs: [] } : /\/actions\/runs/.test(e.url) ? { workflow_runs: [run] } : /\/(?:commits|pulls)\?/.test(e.url) ? [] : { default_branch: 'main', full_name: 'octo/app' }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('tool.call', () => ({ result: { stdout: '', stderr: 'To https://github.com/octo/app.git\n   37846b8..5b191de  main -> main\n' } }))
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  return w
}

for (const [name, token] of [['a long app token', LONG], ['a long personal token', LONG_PAT], ['a classic token', PLAIN]] as const) {
  test(`0.13.1 ${name} from ~/.claude.json reaches GitHub whole`, async ($, on) => {
    expect([...new Set((await push(on, $, `Bearer ${token}`)).auth)]).toEqual([`Bearer ${token}`])
  })

  test(`0.13.1 ${name} in the log is hidden to its end`, async ($, on) => {
    const { logs } = await push(on, $, `Bearer ${token}`, `deploy ${token} (eu)`)
    const log = logs.join('\n')
    expect(log).toContain('deploy [hidden] (eu)')
    expect(log.includes(token.slice(-8))).toBe(false)
  })
}

for (const kind of ['Bearer', 'basic', 'token']) {
  test(`0.13.1 "${kind} ..." in the log is hidden, whatever the token looks like`, async ($, on) => {
    const { logs } = await push(on, $, `Bearer ${PLAIN}`, `deploy ${kind} some-other.secret== (eu)`)
    const log = logs.join('\n')
    expect(log).toContain('deploy [hidden] (eu)')
    expect(log).not.toContain('some-other')
  })
}
