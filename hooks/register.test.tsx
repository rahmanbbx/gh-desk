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
const engine = (on: any, seen: { runs: string[]; opens: number; urls: string[]; logs: string[]; withRun?: boolean; noRemote?: boolean; pushOut?: unknown; failGitHub?: boolean; git?: Record<string, string> }) => {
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
  // A small file tree for git's own files: seen.git maps a path to its text.
  const isDir = (p: string) => Object.keys(seen.git ?? {}).some(f => f.startsWith(`${p}/`))
  on('fs.stat', (_: unknown, e: unknown) => {
    const p = (e as { path: string }).path.replace(/\\/g, '/')
    const text = seen.git?.[p]
    if (text !== undefined) return { value: { kind: 'file', size: text.length, mtimeMs: text.length, isLink: false } }
    if (isDir(p)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, e: unknown) => {
    const p = (e as { path: string }).path.replace(/\\/g, '/')
    if (!isDir(p)) throw new Error('ENOENT')
    const names = new Set(Object.keys(seen.git ?? {}).filter(f => f.startsWith(`${p}/`)).map(f => f.slice(p.length + 1).split('/')[0]!))
    return {
      value: [...names].map(name => {
        const text = seen.git?.[`${p}/${name}`]
        return text === undefined
          ? { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
          : { name, kind: 'file', size: text.length, mtimeMs: text.length, isLink: false }
      }),
    }
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    const { offset, length } = e as { offset?: number; length?: number }
    const path = (e as { path: string }).path.replace(/\\/g, '/')
    const text = seen.git?.[path]
    if (text !== undefined) return { value: text.slice(offset ?? 0, length === undefined ? undefined : (offset ?? 0) + length) }
    if (seen.git && !path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    seen.urls.push(String((e as { url?: string }).url ?? JSON.stringify(e)))
    const url = String((e as { url?: string }).url ?? '')
    if (seen.failGitHub) return { value: { status: 500, ok: false, headers: {}, text: '' } }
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

test('a push to a branch that is not the default one lists that branch\'s commits', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: 'To https://github.com/octo/site.git\n * [new branch]      feat/x -> feat/x' }
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push -u origin feat/x' })
  await clock.advance(3500)
  expect(seen.urls.some(u => u.includes('/repos/octo/site/commits?sha=feat%2Fx'))).toBe(true)
})

test('a GitHub MCP write lists the commits of the branch it wrote to', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[] }
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'mcp__github__create_or_update_file', owner: 'octo', repo: 'site', branch: 'test-push', path: 'a.md', content: 'x', message: 'm' } as never)
  await clock.advance(3500)
  expect(seen.logs.some(l => l.includes('watch octo/site (create_or_update_file)'))).toBe(true)
  expect(seen.urls.some(u => u.includes('/repos/octo/site/commits?sha=test-push'))).toBe(true)
})

test('a push behind GIT_CONFIG_* variables is still a push', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main' }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=http.https://github.com/.extraheader GIT_CONFIG_VALUE_0="AUTHORIZATION: basic x" git push origin main' })
  expect(seen.logs.some(l => l.includes('watch octo/site (git push)'))).toBe(true)
})

test('a push inside a PowerShell if block is a push', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main' }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'PowerShell', command: 'git commit -m x; if ($?) { git push }' })
  expect(seen.logs.some(l => l.includes('watch octo/site (git push)'))).toBe(true)
})

test('a rejected push, a dry run and an up-to-date push start nothing', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: 'To https://github.com/octo/site.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs' as string }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push 2>&1 | tail -3' })
  seen.pushOut = 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main'
  await $.tool.call({ tool: 'Bash', command: 'git push --dry-run' })
  seen.pushOut = 'Everything up-to-date'
  await $.tool.call({ tool: 'Bash', command: 'git push' })
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
  expect(seen.opens).toBe(0)
})

test('gh api without a leading slash names its repository', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'gh api repos/octo/site/actions/workflows/ci.yml/dispatches -f ref=main' })
  await $.tool.call({ tool: 'PowerShell', command: 'gh.exe workflow run ci.yml -R octo/other.git' })
  expect(seen.logs.some(l => l.includes('watch octo/site (dispatch)'))).toBe(true)
  expect(seen.logs.some(l => l.includes('watch octo/other (dispatch)'))).toBe(true)
})

test('a watch whose polls fail still ends', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main', failGitHub: true }
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push' })
  for (let i = 0; i < 40; i++) await clock.advance(5000)
  const polls = () => seen.urls.filter(u => u.includes('/actions/runs')).length
  expect(polls()).toBeGreaterThan(0)
  const before = polls()
  for (let i = 0; i < 6; i++) await clock.advance(5000)
  // No more polling once the grace time is over.
  expect(polls()).toBe(before)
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
  // The commit makes the mod look at the clone (Local section), not for a push.
  expect(seen.runs.filter(r => r.includes('get-url')).length).toBe(0)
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

const REMOTE = '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/octo/site.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n'
const reflogLine = (at: number, msg: string) => `${'a'.repeat(40)} ${'b'.repeat(40)} Me <me@x> ${Math.floor(at / 1000)} +0400\t${msg}\n`

test('a push made by a script is read from the output it printed', async ($, on) => {
  const pushOut = { stdout: 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main\nHEAD 5b191de', stderr: '' }
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'PowerShell', command: 'C:\\Python313\\python.exe C:\\skills\\qa.py push' })
  expect(seen.logs.some(l => l.includes('watch octo/site (push output)'))).toBe(true)
})

test('an old "To" line with no ref in it is not a push', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: 'see To https://github.com/octo/site.git for details' }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'cat notes.txt' })
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
})

test('a quiet push from a script is found in the git reflog, an earlier one is not', async ($, on) => {
  const git: Record<string, string> = {
    'C:/repo/.git/config': REMOTE,
    'C:/repo/.git/logs/refs/remotes/origin/main': reflogLine(NOW - 3600_000, 'update by push'),
  }
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: '', git }
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
  // A fetch writes the same file: not a push.
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += reflogLine(clock.now(), 'fetch: fast-forward')
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
  git['C:/repo/.git/logs/refs/remotes/origin/feat/x'] = reflogLine(clock.now(), 'update by push')
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(seen.logs.some(l => l.includes('watch octo/site (git ref)'))).toBe(true)
  await clock.advance(3500)
  expect(seen.urls.some(u => u.includes('/repos/octo/site/commits?sha=feat%2Fx'))).toBe(true)
})

test('a push from a worktree is found in the main repository reflog', async ($, on) => {
  const git: Record<string, string> = {
    'C:/repo/.git/config': REMOTE,
    'C:/repo/.git/worktrees/wt/commondir': '../..\n',
    'C:/wt/.git': 'gitdir: C:/repo/.git/worktrees/wt\n',
    'C:/repo/.git/logs/refs/remotes/origin/main': reflogLine(NOW - 3600_000, 'update by push'),
  }
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: '', git }
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/elsewhere', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'Read', file_path: 'C:/wt/lib/a.dart' } as never)
  seen.pushOut = { stdout: '', stderr: '', backgroundTaskId: 'b1' } as never
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py', run_in_background: true } as never)
  await clock.advance(50)
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += reflogLine(clock.now(), 'update by push')
  // The timer looks too: a push from a background task.
  await clock.advance(16_000)
  expect(seen.logs.some(l => l.includes('watch octo/site (git ref)'))).toBe(true)
})

test('a branch made through GitHub MCP is watched', async ($, on) => {
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[] }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'mcp__github__create_branch', owner: 'octo', repo: 'site', branch: 'rel' } as never)
  expect(seen.logs.some(l => l.includes('watch octo/site (create_branch)'))).toBe(true)
})

test('the branch at the very end of a shell result is read without the JSON after it', async ($, on) => {
  const pushOut = { stdout: 'To https://github.com/octo/site.git\n * [new branch]      gh-desk-test -> gh-desk-test', stderr: '', interrupted: false }
  const seen = { runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut }
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'python push.py' })
  await clock.advance(3500)
  expect(seen.urls.some(u => u.includes('/repos/octo/site/commits?sha=gh-desk-test&'))).toBe(true)
})

// ---- which sections a block shows ----
const PULL = { number: 7, title: 'Add a filter', head: 'feat', base: 'main', at: NOW - 30_000, url: 'https://github.com/octo/app/pull/7', files: 2, checks: 'none' }
const OK_RUN = { ...RUN, id: 3, status: 'completed', conclusion: 'success', endedAt: NOW - 10_000 }
const FAILED_RUN = { ...OK_RUN, id: 4, conclusion: 'failure', startedAt: NOW - 90_000 }

const SECTION_CASES: Array<[string, Record<string, unknown>, Record<string, string | null>]> = [
  ['only commits', { runs: [], repos: [INFO] }, { pulls: null, actions: null, commits: '▾ Commits 1' }],
  ['a PR folds the commits', { runs: [], repos: [{ ...INFO, pulls: [PULL], pullsDenied: false }] }, { pulls: '▾ PR 1', actions: null, commits: '▸ Commits 1' }],
  ['a live run', { runs: [RUN], repos: [INFO] }, { pulls: null, actions: '▾ Actions 1', commits: '▾ Commits 1' }],
  ['an awaited run', { runs: [], watching: ['octo/app'], repos: [INFO] }, { pulls: null, actions: '▾ Actions 0', commits: '▾ Commits 1' }],
  ['a good run', { runs: [OK_RUN], repos: [INFO] }, { pulls: null, actions: '▸ Actions 1', commits: '▾ Commits 1' }],
  ['a failed run', { runs: [FAILED_RUN], repos: [INFO] }, { pulls: null, actions: '▾ Actions 1', commits: '▾ Commits 1' }],
  ['a failed run, then a good one', { runs: [OK_RUN, FAILED_RUN], repos: [INFO] }, { pulls: null, actions: '▸ Actions 2', commits: '▾ Commits 1' }],
  ['a click wins', { runs: [RUN], repos: [{ ...INFO, pulls: [PULL], pullsDenied: false }], sections: { 'octo/app': { actions: false, commits: true, pulls: false } } }, { pulls: '▸ PR 1', actions: '▸ Actions 1', commits: '▾ Commits 1' }],
  ['no access to commits', { runs: [], repos: [{ ...INFO, commits: [], commitsDenied: true }] }, { pulls: null, actions: null, commits: '▾ Commits 0' }],
  ['nothing yet', { runs: [], repos: [{ ...INFO, commits: [] }] }, { pulls: null, actions: null, commits: null }],
]

for (const [name, change, want] of SECTION_CASES) {
  test(`sections: ${name}`, async ($, on) => {
    const state: Record<string, unknown> = { ...STATE, known: ['octo/app'], ...change }
    on('state.get', (_, e) => {
      const text = JSON.stringify(e)
      const key = Object.keys(state).find(k => text.includes(`"${k}"`))
      return { value: { value: key ? state[key] : undefined, version: 0 } }
    })
    const ui = await $.ui.mount({ ...PANE, surface: 'desktop', props: { ...PANE.props, bodyColumns: 80 } })
    for (const [section, label] of Object.entries(want)) {
      const button = await ui.find({ key: `tab-octo/app-${section}` })
      if (label === null) expect(button).toBeFalsy()
      else expect(JSON.stringify(button) ?? '').toContain(label)
    }
    expect(Boolean(await ui.find({ type: 'Text', text: /Add a filter/ }))).toBe(Boolean(want.pulls?.startsWith('▾')))
    expect(Boolean(await ui.find({ type: 'Text', text: /Nothing in this chat yet/ }))).toBe(name === 'nothing yet')
    if (name === 'no access to commits') expect(await ui.find({ type: 'Text', text: /Contents \(read\)/ })).toBeTruthy()
    if (name === 'only commits') expect(await ui.find({ type: 'Text', text: /PRs hidden/ })).toBeTruthy()
    await ui.unmount()
  })
}
