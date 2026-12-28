import { expect, test } from 'bun:test'
import { WATCH_TOOL, type Ended } from '../src/desk.js'
import { squeeze, Tracker, WATCH, type ShellState } from '../src/tracker.js'

const tick = () => new Promise(r => setTimeout(r, 5))

function setup({ longMs, checkMs, state = async () => null }: { longMs?: number; checkMs?: number; state?: () => Promise<ShellState | null> } = {}) {
  const calls: { tool: string; input: any; ended?: Ended }[] = []
  const background: string[] = []
  let turns = 0
  const chat = {
    toolCall: async (tool: string, input: any, ended: Promise<Ended>) => {
      const call: (typeof calls)[number] = { tool, input }
      calls.push(call)
      return (call.ended = await ended)
    },
    backgroundEnded: async (id: string) => void background.push(id),
    turnEnded: async () => void (turns += 1),
  }
  const tracker = new Tracker(
    { chat: id => (id === 'ses_1' ? chat : undefined), folder: () => '/work/app', servers: () => ['git', 'my remote'], state, output: async id => `out of ${id}`, failed: (_, err) => { throw err } },
    longMs,
    checkMs,
  )
  const shell = (over: object = {}, sessionID = 'ses_1') =>
    tracker.handle({ type: 'shell.created', data: { info: { id: 'sh_1', command: 'git push', cwd: '/work/app', shell: '/bin/bash', metadata: { sessionID }, ...over } } })
  const exit = (over: object = {}) => tracker.handle({ type: 'shell.exited', data: { id: 'sh_1', status: 'exited', exit: 0, ...over } })
  const tool = (name: string, input: object, end: object | null = { type: 'session.tool.success' }) => {
    const data = { sessionID: 'ses_1', id: 'call_1' }
    tracker.handle({ type: 'session.tool.input.started', data: { ...data, name } })
    tracker.handle({ type: 'session.tool.called', data: { ...data, input } })
    if (end) tracker.handle({ type: (end as any).type, data: { ...data, content: [{ type: 'text', text: 'fine' }], ...end } })
  }
  return { tracker, calls, background, shell, exit, tool, turns: () => turns }
}

test('a command is seen at its start and ends with its output', async () => {
  const { calls, shell, exit } = setup()
  shell()
  expect(calls).toEqual([{ tool: 'Bash', input: { command: 'git push', startDir: '/work/app' } }])
  exit()
  await tick()
  expect(calls[0]!.ended).toEqual({ result: { stdout: 'out of sh_1', stderr: '' }, isError: false })
})

test('a failed, killed or timed out command is an error', async () => {
  for (const over of [{ exit: 1 }, { status: 'killed', exit: undefined }, { status: 'timeout' }]) {
    const { calls, shell, exit } = setup()
    shell()
    exit(over)
    await tick()
    expect(calls[0]!.ended!.isError).toBe(true)
  }
})

test('a command starts in its own folder', () => {
  const { calls, shell } = setup()
  shell({ cwd: 'C:\\my work\\' })
  expect(calls[0]!.input.startDir).toBe('C:/my work')
})

test('a background command gives its call back at once and tells of its end', async () => {
  const { calls, shell, exit, background } = setup()
  shell({ metadata: { sessionID: 'ses_1', callID: 'call_1', background: true } })
  await tick()
  expect(calls[0]!.ended).toEqual({ result: { stdout: '', stderr: '', backgroundTaskId: 'sh_1' } })
  expect(background).toEqual([])
  exit()
  await tick()
  expect(background).toEqual(['sh_1'])
})

test('a slow command that OpenCode moves to the background counts as one', async () => {
  const { tracker, calls, shell } = setup()
  shell({ metadata: { sessionID: 'ses_1', callID: 'call_1' } })
  tracker.handle({ type: 'session.tool.success', data: { sessionID: 'ses_1', id: 'call_1' } })
  await tick()
  expect((calls[0]!.ended!.result as any).backgroundTaskId).toBe('sh_1')
})

test("the user's own ! command is waited for", async () => {
  const { calls, shell, exit } = setup()
  shell({ metadata: { sessionID: 'ses_1', background: true } })
  await tick()
  expect(calls[0]!.ended).toBeUndefined()
  exit()
  await tick()
  expect(calls[0]!.ended!.result).toEqual({ stdout: 'out of sh_1', stderr: '' })
})

test('a missed end is found by asking', async () => {
  const { calls, shell } = setup({ checkMs: 10, state: async () => ({ status: 'exited', exit: 0 }) })
  shell()
  await new Promise(r => setTimeout(r, 40))
  expect(calls[0]!.ended).toEqual({ result: { stdout: 'out of sh_1', stderr: '' }, isError: false })
})

test('a deleted record after the end loses nothing', async () => {
  const { tracker, calls, shell, exit } = setup()
  shell()
  exit()
  tracker.handle({ type: 'shell.deleted', data: { id: 'sh_1' } })
  await tick()
  expect(calls[0]!.ended!.isError).toBe(false)
})

test('commands already running when the chat opens are taken in', () => {
  const { tracker, calls } = setup()
  const info = { id: 'sh_1', command: 'npm test', cwd: '/w', shell: 'bash', metadata: { sessionID: 'ses_1' } }
  tracker.adopt([{ ...info, status: 'running' }, { ...info, id: 'sh_2', status: 'exited' }])
  expect(calls.map(c => c.input.command)).toEqual(['npm test'])
})

test('long runs of empty lines are cut', () => {
  expect(squeeze('a\n\nb\n\n\n \n\nc')).toBe('a\n\nb\n\nc')
  const start = performance.now()
  expect(squeeze('\n'.repeat(1_000_000)).length).toBeLessThan(3)
  expect(performance.now() - start).toBeLessThan(1000)
})

test('PowerShell is told from bash by its program', () => {
  for (const [shell, tool] of [['C:\\Program Files\\PowerShell\\7\\pwsh.exe', 'PowerShell'], ['powershell', 'PowerShell'], ['C:\\Program Files\\Git\\bin\\bash.exe', 'Bash'], ['/bin/zsh', 'Bash']]) {
    const t = setup()
    t.shell({ shell })
    expect(t.calls[0]!.tool).toBe(tool!)
  }
})

test('a command of a chat that is not open is left alone', () => {
  const { calls, shell } = setup()
  shell({}, 'ses_other')
  shell({ metadata: {} })
  expect(calls).toEqual([])
})

test('a command that never ends stops counting', async () => {
  const { calls, shell } = setup({ longMs: 10 })
  shell()
  await new Promise(r => setTimeout(r, 40))
  expect(calls[0]!.ended).toEqual({ result: '', isError: true })
})

test('written files are named by their full path', async () => {
  const { calls, tool } = setup()
  tool('write', { path: 'src/a.ts', content: '' })
  tool('edit', { path: '/else/b.ts' })
  tool('patch', { patchText: '*** Begin Patch\n*** Update File: c.ts\n@@\n*** Add File: d/e.ts\n+x\n*** End Patch' })
  tool('read', { path: 'z.ts' })
  expect(calls.map(c => [c.tool, c.input.file_path])).toEqual([['Edit', '/work/app/src/a.ts'], ['Edit', '/else/b.ts'], ['Edit', '/work/app/c.ts'], ['Edit', '/work/app/d/e.ts']])
})

test('a GitHub MCP write is handed over from its start', async () => {
  const { calls, tool } = setup()
  const input = { owner: 'octo', repo: 'demo' }
  tool('github_create_pull_request', input, null)
  expect(calls).toEqual([{ tool: 'mcp__github__create_pull_request', input }])
  tool('github_merge_pull_request', input, { type: 'session.tool.failed', error: { message: 'no' } })
  await tick()
  expect(calls[1]!.ended).toEqual({ result: 'no', isError: true })
  tool('git_git_push', { repo_path: '/w' })
  tool('my_remote_run', {})
  expect(calls.slice(2).map(c => c.tool)).toEqual(['mcp__git__git_push', 'mcp__my_remote__run'])
  tool('gitlab_create_pull_request', input)
  tool('github_list_issues', input)
  expect(calls.length).toBe(4)
})

test('Code Mode: the tools of a script count, its shell commands only once', () => {
  const { calls, tool } = setup()
  tool('execute', { code: '...' }, {
    type: 'session.tool.success',
    metadata: { toolCalls: [
      { tool: 'shell', status: 'completed', input: { command: 'git push' } },
      { tool: 'github.push_files', status: 'completed', input: { owner: 'octo' } },
      { tool: 'github.push_files', status: 'error', input: { owner: 'octo' } },
      { tool: 'write', status: 'completed', input: { path: 'a.ts' } },
    ] },
  })
  expect(calls.map(c => c.tool)).toEqual(['mcp__github__push_files', 'Edit'])
})

test('the watch tool and the end of a turn', () => {
  const { tracker, calls, tool, turns } = setup()
  tool(WATCH, { repo: 'octo/demo' })
  expect(calls[0]!.tool).toBe(WATCH_TOOL)
  tracker.handle({ type: 'session.execution.succeeded', data: { sessionID: 'ses_1' } })
  tracker.handle({ type: 'session.execution.succeeded', data: { sessionID: 'ses_other' } })
  expect(turns()).toBe(1)
})
