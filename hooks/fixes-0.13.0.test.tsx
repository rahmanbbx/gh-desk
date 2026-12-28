import { expect, mock, test } from 'claude-code/testing'

// 0.13.0: the Local section (git status, diff, log of unpushed commits), `gh run watch` and `gh pr checks`.

const NOW = Math.floor(Date.now() / 1000) * 1000
const H = '0'.repeat(40)
// What git 2.41 printed for a real clone.
const STATUS = [
  `# branch.oid ${H}`, '# branch.head main', '# branch.upstream origin/main', '# branch.ab +1 -0',
  `1 .M N... 100644 100644 100644 ${H} ${H} a.txt`,
  `1 .M N... 100644 100644 100644 ${H} ${H} bin.dat`,
  `1 .D N... 100644 100644 000000 ${H} ${H} del.txt`,
  `1 A. N... 000000 100644 100644 ${H} ${H} staged.txt`,
  `2 R. N... 100644 100644 100644 ${H} ${H} R100 new file.txt`, 'old.txt', '? d/', '',
].join('\0')
const DIFF = ['1\t0\ta.txt', '-\t-\tbin.dat', '0\t1\tdel.txt', '1\t0\tstaged.txt', '7\t0\t', 'old.txt', 'new file.txt', ''].join('\0')

const pull = (number: number, head: string) => ({
  number, title: `PR ${number}`, state: 'open', html_url: `https://github.com/octo/app/pull/${number}`,
  head: { ref: head, sha: 'e'.repeat(40), repo: { full_name: 'octo/app' } }, base: { ref: 'main' },
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', changed_files: 2,
})
const run = (id: number, name: string, status: string, conclusion: string | null, at: number) => ({
  id, name, event: 'pull_request', head_branch: 'feat', head_sha: 'e'.repeat(40), display_title: 'work', status, conclusion, html_url: 'x',
  created_at: new Date(at).toISOString(), updated_at: new Date(at).toISOString(), run_started_at: new Date(at).toISOString(), run_attempt: 1,
})

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function boot(on: any, $: any) {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const w = { opens: 0, urls: [] as string[], git: [] as string[], status: STATUS, diff: DIFF, log: 'abc1234\tSecond change\n', remote: 'https://github.com/octo/app.git\n', pulls: [] as any[], runs: [] as any[], tool: async (_c: string): Promise<unknown> => ({ result: '' }) }
  const clock = mock.clock(on, { now: NOW })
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
  on('env.get', (_: unknown, e: unknown) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:/Users/me' : /GITHUB_TOKEN|GH_TOKEN/.test(JSON.stringify(e)) ? 'test-token' : undefined }))
  on('process.run', (_: unknown, e: { argv: string[] }) => {
    const a = e.argv.join(' ')
    w.git.push(a)
    const out = / remote get-url /.test(a) ? w.remote : / remote -v$/.test(a) ? `origin\t${w.remote.trim()} (fetch)\norigin\t${w.remote.trim()} (push)\n` : / rev-parse /.test(a) ? 'C:/repo\n' : / symbolic-ref /.test(a) ? 'feat\n' : / status /.test(a) ? w.status : / diff /.test(a) ? w.diff : / log /.test(a) ? w.log : null
    return { value: { exitCode: out === null ? 1 : 0, stdout: out ?? '', stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  for (const ev of ['fs.stat', 'fs.list', 'fs.read'])
    on(ev, () => {
      throw new Error('ENOENT')
    })
  on('fs.write', () => ({ value: undefined }))
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  on('http.fetch', (_: unknown, e: any) => {
    const u = String(e.url ?? '')
    w.urls.push(u)
    const one = /\/pulls\/(\d+)$/.exec(u)
    const d = one ? w.pulls.find(p => p.number === Number(one[1])) ?? {} : /\/pulls\?/.test(u) ? w.pulls.filter(p => p.number < 100) : /\/commits\?/.test(u) ? [] : /runs\?/.test(u) ? { workflow_runs: w.runs } : /\/jobs/.test(u) ? { jobs: [] } : { default_branch: 'main', full_name: 'octo/app' }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(d) } }
  })
  on('tool.call', (_: unknown, e: { command?: string }) => w.tool(String(e.command ?? '')))
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(5000)
  return { w, clock }
}

const PANE = { plugin: 'gh-desk', component: 'Pane', requestId: 'github', surface: 'desktop', props: { title: 'GitHub', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40, contentRows: 40 } } } as never
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const drawn = async ($: any): Promise<string> => {
  const ui = await $.ui.mount(PANE)
  try {
    return JSON.stringify(await ui.drawn())
  } finally {
    await ui.unmount()
  }
}

for (const command of ['git status', 'git log --oneline', 'git diff', 'git -C C:/repo status'])
  test(`0.13.0 ${command}: the clone's state is listed, the pane stays closed, GitHub is not asked`, async ($, on) => {
    const { w, clock } = await boot(on, $)
    await $.tool.call({ tool: 'Bash', command })
    await clock.advance(3000)
    const s = await drawn($)
    for (const t of ['6 files changed', 'main · origin/main: 1 ahead', 'a.txt', 'Second change', 'abc1234', 'Not pushed: 1 commit', 'Local 7']) expect(s).toContain(t)
    expect(w.opens).toBe(0)
    expect(w.urls.filter(u => u.includes('octo/app'))).toEqual([])
  })

test('0.13.0 every kind of change is read: rename, binary, deleted, staged, untracked', async ($, on) => {
  const { clock } = await boot(on, $)
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  await clock.advance(3000)
  const ui = await $.ui.mount(PANE)
  await ui.press({ key: 'morel-octo/app' })
  const tree = JSON.stringify(await ui.drawn())
  await ui.unmount()
  // Mark, name and sizes, in the order drawn.
  const texts = [...tree.matchAll(/"((?:[AMDRU?] )|(?:a\.txt|bin\.dat|del\.txt|staged\.txt|new file\.txt|old\.txt|d\/)|[+−]\d+)"/g)].map(m => m[1]!.trim())
  expect(texts).toEqual(['M', 'a.txt', '+1', 'M', 'bin.dat', 'D', 'del.txt', '−1', 'A', 'staged.txt', '+1', 'R', 'new file.txt', '+7', '?', 'd/'])
})

test('0.13.0 an edit afterwards refreshes it; a clean clone says so', async ($, on) => {
  const { w, clock } = await boot(on, $)
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  await clock.advance(3000)
  w.status = '# branch.head main\0# branch.upstream origin/main\0# branch.ab +0 -0\0'
  w.diff = ''
  w.log = ''
  await $.tool.call({ tool: 'Write', file_path: 'C:/repo/a.txt', content: 'x' })
  await clock.advance(3000)
  expect(await drawn($)).toContain('No local changes')
})

test('0.13.0 a clone that is not on GitHub is not listed', async ($, on) => {
  const { w, clock } = await boot(on, $)
  w.remote = 'https://gitlab.com/octo/app.git\n'
  await $.tool.call({ tool: 'Bash', command: 'git status' })
  await clock.advance(3000)
  expect(await drawn($)).toContain('Nothing yet')
})

for (const command of ['gh run watch 7 --exit-status', 'gh run watch 7 -R octo/app', 'gh pr checks 3 --watch'])
  test(`0.13.0 ${command}: an older live run shows while the command still runs`, async ($, on) => {
    const { w, clock } = await boot(on, $)
    w.pulls = [pull(3, 'feat')]
    w.runs = [run(7, 'CI', 'in_progress', null, NOW - 20 * 60_000)]
    let end = () => {}
    w.tool = () => new Promise(r => { end = () => r({ result: '' }) })
    const call = $.tool.call({ tool: 'Bash', command })
    await clock.advance(10_000)
    expect(w.opens).toBeGreaterThan(0)
    expect(await drawn($)).toContain('● CI')
    end()
    await call
  })

for (const [command, number] of [['gh pr checks 3', 3], ['gh pr checks', 3], ['gh pr checks --json name 200', 200]] as const)
  test(`0.13.0 ${command}: an old PR shows with each check, also when the command fails; no pane`, async ($, on) => {
    const { w, clock } = await boot(on, $)
    w.pulls = [pull(3, 'feat'), pull(200, 'other')]
    w.runs = [run(8, 'lint', 'completed', 'failure', NOW - 3600_000), run(7, 'tests', 'completed', 'success', NOW - 3600_000)]
    w.tool = async () => ({ result: 'lint fail', isError: true })
    await $.tool.call({ tool: 'Bash', command })
    await clock.advance(5000)
    const s = await drawn($)
    for (const t of [`#${number} PR ${number}`, '✗ checks', '✗ lint', '✓ tests']) expect(s).toContain(t)
    expect(s).not.toContain(`PR ${number === 3 ? 200 : 3}"`)
    expect(w.opens).toBe(0)
  })

test('0.13.0 gh run list and gh pr view do nothing new', async ($, on) => {
  const { w, clock } = await boot(on, $)
  for (const command of ['gh run list', 'gh pr view 3', 'gh run watch --help', 'echo "gh run watch 7"']) await $.tool.call({ tool: 'Bash', command })
  await clock.advance(5000)
  expect(w.opens).toBe(0)
  expect(await drawn($)).toContain('Nothing yet')
})
