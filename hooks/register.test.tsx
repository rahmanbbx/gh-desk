import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.now()

const RUN = {
  id: 1,
  repo: 'octo/app',
  name: 'scrape',
  event: 'workflow_dispatch',
  branch: 'main',
  sha: '6ca23a2',
  title: '🚀 notify: scrape summary',
  status: 'in_progress',
  conclusion: null,
  url: 'https://github.com/octo/app/actions/runs/1',
  startedAt: NOW - 60_000,
  endedAt: 0,
  jobs: [
    {
      id: 11,
      name: 'scrape',
      status: 'in_progress',
      conclusion: null,
      startedAt: NOW - 60_000,
      endedAt: 0,
      steps: [
        { name: 'Set up job', status: 'completed', conclusion: 'success', startedAt: NOW - 60_000, endedAt: NOW - 59_000 },
        { name: 'Run scrapers', status: 'in_progress', conclusion: null, startedAt: NOW - 50_000, endedAt: 0 },
      ],
    },
  ],
}

const DONE = { ...RUN, id: 2, repo: 'octo/site', name: 'pages build and deployment', status: 'completed', conclusion: 'failure', endedAt: NOW - 10_000, jobs: [] }

const INFO = {
  repo: 'octo/app',
  branch: 'main',
  commits: [
    {
      sha: '6ca23a2',
      title: 'notify: scrape summary in plain words',
      author: 'Octo',
      at: NOW - 120_000,
      url: 'https://github.com/octo/app/commit/6ca23a2',
      files: 4,
      additions: 71,
      deletions: 15,
      names: [],
      fileList: [
        { name: 'tools/tg_notify.py', status: 'modified', additions: 60, deletions: 15 },
        { name: 'docs/a.md', status: 'added', additions: 11, deletions: 0 },
        { name: 'old.py', status: 'removed', additions: 0, deletions: 5 },
        { name: 'x.py', status: 'modified', additions: 1, deletions: 1 },
      ],
    },
  ],
  pulls: [],
  pullsDenied: true,
  fetchedAt: NOW,
}

// An older saved shape: no pulls, no fileList, no jobs.
const OLD_INFO = { repo: 'octo/site', branch: 'main', commits: [{ sha: 'abc1234', title: 'old', author: 'O', at: NOW, url: '', files: 1, additions: 1, deletions: 0, names: ['README.md'] }], fetchedAt: NOW }

const STATE: Record<string, unknown> = {
  runs: [RUN, DONE],
  repos: [INFO, OLD_INFO],
  known: ['octo/app', 'octo/site'],
  watching: [],
  clock: { now: NOW },
  sections: {},
  since: NOW - 3_600_000,
}

const stateOf = (e: unknown) => {
  const text = JSON.stringify(e)
  for (const k of Object.keys(STATE)) if (text.includes(`"${k}"`)) return STATE[k]
  return undefined
}

const PANE = {
  plugin: 'gh-desk',
  component: 'Pane',
  requestId: 'github',
  props: { title: 'GitHub', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} },
} as const

test('the pane draws a block per repository on every surface', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: stateOf(e), version: 0 } }))

  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Text', text: /2 repositories/ }))?.text).toContain('2 repositories')
    expect(await ui.find({ type: 'Text', text: /app/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /Run scrapers/ })).toBeTruthy()
    await ui.unmount()
  }
})

test('a narrow pane still draws', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: stateOf(e), version: 0 } }))
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 12 } })
  expect(await ui.find({ type: 'Text', text: /GitHub/ })).toBeTruthy()
  await ui.unmount()
})

// The engine beneath the mod for a push: a git remote, a token file, GitHub answering.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engine = (on: any, seen: { runs: string[]; opens: number; urls: string[]; logs: string[]; withRun?: boolean; noRemote?: boolean; pushOut?: unknown }) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.id', () => ({ value: 'test-session' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => {
    seen.opens += 1
    return { value: { isPlaced: true } }
  })
  on('process.run', (_: unknown, e: unknown) => {
    seen.runs.push(JSON.stringify(e))
    if (seen.noRemote) return { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }
    return { value: { exitCode: 0, stdout: 'https://github.com/octo/app.git\n', stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', () => ({ value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }))
  on('http.fetch', (_: unknown, e: unknown) => {
    seen.urls.push(String((e as { url?: string }).url ?? JSON.stringify(e)))
    const url = String((e as { url?: string }).url ?? '')
    const run = { id: 77, name: 'scrape', event: 'push', head_branch: 'main', head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'https://github.com/x', created_at: new Date(clock.now()).toISOString(), run_started_at: new Date(clock.now()).toISOString() }
    const body = /\/jobs/.test(url)
      ? { jobs: [{ id: 5, name: 'scrape', status: 'in_progress', conclusion: null, steps: [{ name: 'Run scrapers', status: 'in_progress', conclusion: null }] }] }
      : { default_branch: 'main', full_name: 'octo/app', workflow_runs: seen.withRun ? [run] : [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('tool.call', () => ({ result: seen.pushOut ?? {} }))
  return clock
}

test('a push with no cd, from a chat whose root is not a repository, is read from its output', async ($, on) => {
  const pushOut = { stdout: 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main\nexit=0', stderr: '' }
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'PowerShell', command: 'git fetch origin; git push origin main 2>&1 | ForEach-Object { "$_" }' })
  expect(seen.logs.some(l => l.includes('watch octo/site (git push)'))).toBe(true)
  expect(seen.logs.some(l => l.includes('no repo for'))).toBe(false)
  expect(seen.opens).toBeGreaterThan(0)
})

test('an ssh push names its repository too', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: 'To git@github.com:octo/site.git\n * [new branch] x -> x' }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push -u origin x' })
  expect(seen.logs.some(l => l.includes('watch octo/site (git push)'))).toBe(true)
})

test('a git push starts watching its repository and opens the pane', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[] }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'cd /c/Users/X/app && git push origin main' })
  expect(seen.runs.some(r => r.includes('remote') && r.includes('C:/Users/X/app'))).toBe(true)
  // The token reaches GitHub, never the log.
  expect(seen.logs.some(l => l.includes('github_pat_'))).toBe(false)
  expect(seen.opens).toBeGreaterThan(0)
})

test('"git push" inside a message is not a push', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[] }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "then git push"' })
  await $.tool.call({ tool: 'PowerShell', command: 'echo "git push"' })
  expect(seen.runs.length).toBe(0)
  expect(seen.opens).toBe(0)
})

test('the run GitHub starts after a push shows up in the pane', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], withRun: true }
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git -C "C:/a b/app" push' })
  await clock.advance(3500)
  await clock.advance(5500)
  const ui = await $.ui.mount({ ...PANE, surface: 'desktop' })
  expect(await ui.find({ type: 'Text', text: /Run scrapers/ })).toBeTruthy()
  await ui.unmount()
})

test('the band shows the live run first', async ($, on) => {
  on('state.get', (_, e) => ({ value: { value: stateOf(e), version: 0 } }))
  const ui = await $.ui.mount({
    plugin: 'gh-desk',
    component: 'AbovePrompt',
    surface: 'desktop',
    props: { bodyColumns: 80, hasSurvey: false },
  } as never)
  expect((await ui.find({ type: 'Text', text: /app/ }))?.text).toContain('scrape')
  await ui.unmount()
})
