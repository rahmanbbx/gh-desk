import { afterEach, expect, test } from 'bun:test'
import { execFileSync } from 'node:child_process'
import { printable, WATCH_TOOL, type Desk } from '../src/desk.js'
import { pressables } from '../src/vnode.js'
import { clone, makeDesk, memoryShelf, PUSHED, REPO, until, words } from './helpers.js'

const open: Desk[] = []
const make = (...args: Parameters<typeof makeDesk>) => {
  const made = makeDesk(...args)
  open.push(made.desk)
  return made
}
afterEach(() => open.splice(0).forEach(d => d.close()))

const push = (desk: Desk) => desk.toolCall('Bash', { command: 'git push', startDir: '' }, Promise.resolve({ result: { stdout: PUSHED, stderr: '' } }))

test('a push opens the panel and shows its run, step by step', async () => {
  const { desk, seen } = make()
  await desk.start()
  await push(desk)
  expect(seen.opened).toEqual([false])
  await until(async () => words(await desk.pane(80)).includes('Checkout'))
  const text = words(await desk.pane(80))
  expect(text).toContain('demo')
  expect(text).toContain('push · main · aaaaaaa')
  expect(text).toContain('Step 1 of 1')
  expect(words(await desk.band(80))).toContain('demo · ping · 0/1 steps')
})

test('the end of a run is told once', async () => {
  const { desk, seen, github } = make()
  await desk.start()
  await push(desk)
  await until(async () => words(await desk.band(80)).includes('ping'))
  github.done = 'failure'
  await until(() => seen.toasts.length > 0, 8000)
  expect(seen.toasts).toEqual(['✗ demo · ping: failed at step "Checkout"'])
}, 12_000)

test('git status shows the clone and opens nothing', async () => {
  const { desk, seen, root } = make()
  await Bun.write(`${root}/new.txt`, 'x')
  await desk.start()
  await desk.toolCall('Bash', { command: 'git status', startDir: root }, Promise.resolve({ result: { stdout: '', stderr: '' } }))
  await until(async () => words(await desk.pane(80)).includes('1 file changed'))
  expect(words(await desk.pane(80))).toContain('new.txt')
  expect(seen.opened).toEqual([])
})

test('a rejected push opens nothing', async () => {
  const { desk, seen } = make()
  await desk.start()
  const said = `To https://github.com/${REPO}.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs\n`
  await desk.toolCall('Bash', { command: 'git push', startDir: '' }, Promise.resolve({ result: { stdout: said, stderr: '' }, isError: true }))
  expect(seen.opened).toEqual([])
})

test('/github shows a repository and says what it did', async () => {
  const { desk, seen } = make()
  await desk.start()
  expect(await desk.command('octo/demo')).toBe('Showing octo/demo.')
  expect(await desk.command('octo/none')).toContain('No repository "octo/none"')
  expect(seen.opened).toEqual([true, true])
})

test('the watch tool follows a repository', async () => {
  const { desk } = make()
  await desk.start()
  await desk.toolCall(WATCH_TOOL, { repo: REPO }, Promise.resolve({ result: '' }))
  await until(async () => words(await desk.pane(80)).includes('ping'))
})

test('a click opens and closes a section; ✕ hides the repository', async () => {
  const { desk } = make()
  await desk.start()
  await desk.command(REPO)
  await push(desk)
  await until(async () => words(await desk.pane(80)).includes('[▾ Actions 1]'))
  const button = async (label: string) => pressables(await desk.pane(80)).find(n => n.p.label === label)!
  await desk.press(await button('▾ Actions 1'))
  expect(words(await desk.pane(80))).toContain('[▸ Actions 1]')
  await desk.press(await button('✕'))
  expect(words(await desk.pane(80))).toContain('Nothing yet')
})

test('two chats do not share repositories, one chat gets its own back', async () => {
  const shelf = memoryShelf()
  const a = make({ shelf, sessionID: 'ses_a' })
  const b = make({ shelf, sessionID: 'ses_b' })
  await a.desk.start()
  await b.desk.start()
  await a.desk.command(REPO)
  expect(words(await a.desk.pane(80))).toContain('demo')
  expect(words(await b.desk.pane(80))).toContain('Nothing yet')
  a.desk.close()
  const again = make({ shelf, sessionID: 'ses_a' })
  await again.desk.start()
  expect(words(await again.desk.pane(80))).toContain('demo')
})

test('the token: the environment first, then gh', async () => {
  const env = make({ ghToken: async () => 'gho_' + 'x'.repeat(36) })
  await env.desk.start()
  await env.desk.command(REPO)
  expect(env.github.asked[0]!.headers.Authorization).toBe('Bearer env-token')
  const gh = make({ env: () => undefined, ghToken: async () => 'gho_' + 'x'.repeat(36) })
  await gh.desk.start()
  await gh.desk.command(REPO)
  expect(gh.github.asked[0]!.headers.Authorization).toBe(`Bearer gho_${'x'.repeat(36)}`)
})

test("GitHub's longer tokens, with dots and dashes, are sent whole and hidden whole", async () => {
  const token = 'ghs_123456_' + 'x'.repeat(30) + '.eyJ-' + 'y'.repeat(30) + '.sig-_' + 'z'.repeat(30)
  const { desk, github, seen } = make({
    env: () => undefined,
    ghToken: async () => token,
    fetch: async (url, headers) => {
      github.asked.push({ url, headers })
      throw new Error(`refused ${token}`)
    },
  })
  await desk.start()
  await push(desk)
  await until(() => github.asked.length > 0 && seen.log.includes('[hidden]'))
  expect(github.asked[0]!.headers.Authorization).toBe(`Bearer ${token}`)
  expect(seen.log).not.toContain('zzz')
})

test('a header with a token of an unknown shape is hidden in the log', async () => {
  const { desk, seen } = make({ fetch: async () => Promise.reject(new Error('refused: Bearer env-token-zzz')) })
  await desk.start()
  await push(desk)
  await until(() => seen.log.includes('refused'))
  expect(seen.log).toContain('refused: [hidden]')
  expect(seen.log).not.toContain('zzz')
})

test('no token: the panel says what to do', async () => {
  const { desk, github } = make({ env: () => undefined })
  await desk.start()
  await push(desk)
  await until(async () => words(await desk.pane(80)).includes('run gh auth login'))
  expect(github.asked).toEqual([])
})

test('a closed desk is silent', async () => {
  const { desk, seen, github } = make()
  await desk.start()
  await push(desk)
  desk.close()
  await new Promise(r => setTimeout(r, 100))
  const { changes } = seen
  github.done = 'success'
  const asked = github.asked.length
  await new Promise(r => setTimeout(r, 5500))
  expect(github.asked.length).toBe(asked)
  expect(seen.changes).toBe(changes)
  expect(seen.toasts).toEqual([])
}, 10_000)

test('a quiet push is looked up in the folder the command ran in', async () => {
  const other = clone()
  execFileSync('git', ['-C', other, 'remote', 'set-url', 'origin', 'https://github.com/octo/other.git'])
  const { desk, github } = make()
  await desk.start()
  const quiet = (startDir: string) => desk.toolCall('Bash', { command: 'git push -q', startDir }, Promise.resolve({ result: { stdout: '', stderr: '' } }))
  await quiet(other)
  await until(() => github.asked.some(a => a.url.endsWith('/repos/octo/other')))
  expect(github.asked.some(a => a.url.includes('/octo/demo'))).toBe(false)
})

test('reading a file that quotes a push opens nothing', async () => {
  const { desk, seen, root } = make()
  await desk.start()
  await desk.toolCall('Bash', { command: 'cat README.md', startDir: root }, Promise.resolve({ result: { stdout: PUSHED, stderr: '' } }))
  expect(seen.opened).toEqual([])
})

test('a push in a command left running opens the panel once', async () => {
  const { desk, seen, root, github } = make()
  await desk.start()
  await desk.toolCall('Bash', { command: 'git push && npm run dev', startDir: root }, Promise.resolve({ result: { stdout: '', stderr: '', backgroundTaskId: 'sh_1' } }))
  expect(seen.opened).toEqual([false])
  await until(async () => words(await desk.band(80)).includes('ping'))
  const opened = seen.opened.length
  github.done = 'success'
  await desk.backgroundEnded('sh_1')
  await new Promise(r => setTimeout(r, 200))
  expect(seen.opened.length).toBe(opened)
})

test('a desk closed during a command writes nothing over the next one', async () => {
  const shelf = memoryShelf()
  const old = make({ shelf })
  await old.desk.start()
  let end = (_: any) => {}
  const call = old.desk.toolCall('Bash', { command: 'git push', startDir: old.root }, new Promise(r => (end = r)))
  expect(old.desk.isBusy).toBe(true)
  old.desk.close()
  const next = make({ shelf })
  await next.desk.start()
  await next.desk.command(REPO)
  end({ result: { stdout: PUSHED, stderr: '' } })
  await call
  expect((shelf.get('s:ses_1') as any).known).toEqual([REPO])
  expect(old.github.asked).toEqual([])
})

test("gh's sign-in is found whatever HOME says", async () => {
  const { desk, github } = make({ env: name => (/^HOME$|^USERPROFILE$/.test(name) ? '/some/where/' : undefined), ghToken: async () => 'gho_' + 'y'.repeat(36) })
  await desk.start()
  await desk.command(REPO)
  expect(github.asked.length).toBeGreaterThan(0)
})

test('the log holds no control characters', () => {
  expect(printable('a\x1b]0;x\x07b\nc\td')).toBe('a ]0;x b\nc\td')
})
