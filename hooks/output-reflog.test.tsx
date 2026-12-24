import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.now()

type Seen = { opens: number; urls: string[]; logs: string[]; noRemote?: boolean; pushOut?: unknown; git?: Record<string, string>; mtime?: number }

// The engine beneath the mod for a push: GitHub answering, a small file tree for git's own files.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engine = (on: any, seen: Seen) => {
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
  on('process.run', () => {
    if (seen.noRemote) return { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }
    return { value: { exitCode: 0, stdout: 'https://github.com/octo/app.git\n', stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  const isDir = (p: string) => Object.keys(seen.git ?? {}).some(f => f.startsWith(`${p}/`))
  on('fs.stat', (_: unknown, e: unknown) => {
    const p = (e as { path: string }).path.replace(/\\/g, '/')
    const text = seen.git?.[p]
    if (text !== undefined) return { value: { kind: 'file', size: text.length, mtimeMs: seen.mtime ?? text.length, isLink: false } }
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
          : { name, kind: 'file', size: text.length, mtimeMs: seen.mtime ?? text.length, isLink: false }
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
    const body = /\/jobs/.test(url) ? { jobs: [] } : { default_branch: 'main', full_name: 'octo/app', workflow_runs: [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('tool.call', () => ({ result: seen.pushOut ?? {} }))
  return clock
}

const fresh = (pushOut: unknown, extra: Partial<Seen> = {}): Seen => ({ opens: 0, urls: [], logs: [], noRemote: true, pushOut, ...extra })
const watched = (s: Seen, repo = 'octo/') => s.logs.some(l => l.includes(`watch ${repo}`))
const asked = (s: Seen, branch: string) => s.urls.some(u => u.includes(`/commits?sha=${branch}`))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(on: unknown, $: any, pushOut: unknown, cmd: string, extra: Partial<Seen> = {}) {
  const seen = fresh(pushOut, extra)
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: cmd })
  await clock.advance(3500)
  return seen
}

const OK = 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main\n'
const REMOTE = '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/octo/site.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n'
const reflogLine = (at: number, msg: string) => `${'a'.repeat(40)} ${'b'.repeat(40)} Me <me@x> ${Math.floor(at / 1000)} +0400\t${msg}\n`

// --- R1-T4-01: -n belongs to git push only ---------------------------------------------

// One test per case: an engine is set up once per test.
for (const cmd of ['git push origin main 2>&1 | tail -n 5', 'git push origin main && git log -n 1 --oneline', 'git commit -n -m x && git push origin main', 'git push origin main; ls -n']) {
  test(`a -n of tail, git log, git commit or ls is not a dry run: ${cmd}`, async ($, on) => {
    expect(watched(await run(on, $, OK, cmd))).toBe(true)
  })
}

for (const cmd of ['git push -n origin main', 'git push -nf origin main', 'git push origin main -fn', 'git push --dry-run origin main']) {
  test(`-n, -nf and --dry-run of git push itself are dry runs: ${cmd}`, async ($, on) => {
    expect(watched(await run(on, $, OK, cmd))).toBe(false)
  })
}

// --- R1-T4-02: GitHub spelled in other ways --------------------------------------------

for (const to of [
  'ssh://git@ssh.github.com:443/octo/site.git',
  'https://www.github.com/octo/site.git',
  'org-123456@github.com:octo/site.git',
  'ssh://github.com/octo/site.git',
  'https://GitHub.com/octo/site.git',
]) {
  test(`a push whose To line spells GitHub another way is still a push: ${to}`, async ($, on) => {
    const s = await run(on, $, `To ${to}\n   37846b8..5b191de  main -> main\n`, 'git push origin main')
    expect(watched(s, 'octo/site')).toBe(true)
  })
}

test('a push to another host is still not a GitHub push', async ($, on) => {
  const s = await run(on, $, 'To https://gitlab.com/octo/site.git\n   37846b8..5b191de  main -> main\n', 'git push origin main')
  expect(watched(s)).toBe(false)
})

// --- R1-T4-03: the fetch before the push is not the push -------------------------------

test('a fetch ahead of the push does not name the pushed branch', async ($, on) => {
  const out = 'From https://github.com/octo/site\n   111aaaa..222bbbb  main       -> origin/main\n * [new branch]      other      -> origin/other\nTo https://github.com/octo/site.git\n   37846b8..5b191de  feat -> feat\n'
  const s = await run(on, $, out, 'git fetch origin && git push origin feat')
  expect(asked(s, 'feat&')).toBe(true)
  expect(s.urls.some(u => u.includes('origin%2F'))).toBe(false)
})

// --- R1-T4-04: a repository made later in the chat -------------------------------------

test('a repository made after the folder was first looked at is found in the reflog', async ($, on) => {
  const git: Record<string, string> = { 'C:/other/x': '' }
  const seen = fresh('', { git, mtime: NOW + 100 })
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'Write', file_path: 'C:/repo/README.md' } as never)
  await clock.advance(50)
  // git init, remote add and a quiet push
  git['C:/repo/.git/config'] = REMOTE
  git['C:/repo/.git/logs/refs/remotes/origin/main'] = reflogLine(clock.now(), 'update by push')
  await $.tool.call({ tool: 'Bash', command: 'bash push.sh' })
  await clock.advance(16_000)
  expect(seen.logs.some(l => l.includes('watch octo/site (git ref)'))).toBe(true)
})

// --- R1-T4-05: deleting a branch starts no run -----------------------------------------

test('deleting a branch starts nothing', async ($, on) => {
  const s = await run(on, $, 'To https://github.com/octo/site.git\n - [deleted]         feat/x\n', 'git push origin :feat/x')
  expect(watched(s)).toBe(false)
})

test('deleting a branch with --porcelain starts nothing', async ($, on) => {
  const s = await run(on, $, 'To https://github.com/octo/site.git\n-\t:refs/heads/feat/x\t[deleted]\nDone\n', 'git push --porcelain --delete origin feat/x')
  expect(watched(s)).toBe(false)
})

// --- R1-T4-06: --porcelain -------------------------------------------------------------

test('--porcelain: an up to date push starts nothing', async ($, on) => {
  const s = await run(on, $, 'To https://github.com/octo/site.git\n=\trefs/heads/main:refs/heads/main\t[up to date]\nDone\n', 'git push --porcelain origin main')
  expect(watched(s)).toBe(false)
})

test('--porcelain: a rejected push starts nothing', async ($, on) => {
  const s = await run(on, $, 'To https://github.com/octo/site.git\n!\trefs/heads/main:refs/heads/main\t[rejected] (non-fast-forward)\nDone\n', 'git push --porcelain origin main')
  expect(watched(s)).toBe(false)
})

test('--porcelain: an update names its branch', async ($, on) => {
  const s = await run(on, $, 'To https://github.com/octo/site.git\n \trefs/heads/feat/x:refs/heads/feat/x\t6bc5cef..9bf1f21\nDone\n', 'git push --porcelain origin feat/x')
  expect(watched(s, 'octo/site')).toBe(true)
  expect(asked(s, 'feat%2Fx')).toBe(true)
})

test('--porcelain: a new branch names itself', async ($, on) => {
  const s = await run(on, $, 'To https://github.com/octo/site.git\n*\trefs/heads/feat/n:refs/heads/feat/n\t[new branch]\nDone\n', 'git push --porcelain -u origin feat/n')
  expect(asked(s, 'feat%2Fn')).toBe(true)
})

// --- R1-T4-07: two push URLs -----------------------------------------------------------

test('two To blocks: the repository whose ref was updated is watched, not the rejected one', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n ! [rejected]        main -> main (fetch first)\nTo https://github.com/octo/mirror.git\n   37846b8..5b191de  main -> main\n'
  const s = await run(on, $, out, 'git push origin main 2>&1 | cat')
  expect(watched(s, 'octo/mirror')).toBe(true)
  expect(watched(s, 'octo/site')).toBe(false)
})

test('two To blocks that both updated a ref: both repositories are watched', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main\nTo https://github.com/octo/mirror.git\n   37846b8..5b191de  main -> main\n'
  const s = await run(on, $, out, 'git push origin main')
  expect(watched(s, 'octo/mirror')).toBe(true)
  expect(watched(s, 'octo/site')).toBe(true)
})

// --- R1-T4-08: insteadOf ---------------------------------------------------------------

test('a remote url written with an insteadOf alias is read through it', async ($, on) => {
  const config = '[url "git@github.com:"]\n\tinsteadOf = gh:\n[remote "origin"]\n\turl = gh:octo/site.git\n'
  const git: Record<string, string> = { 'C:/repo/.git/config': config, 'C:/repo/.git/logs/refs/remotes/origin/main': reflogLine(NOW - 3600_000, 'update by push') }
  const seen = fresh('', { git })
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += reflogLine(clock.now(), 'update by push')
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(seen.logs.some(l => l.includes('watch octo/site (git ref)'))).toBe(true)
})

// --- R1-T4-09: a failed ref is not a pushed branch -------------------------------------

test('a "[remote failure]" ref alone starts nothing', async ($, on) => {
  const only = await run(on, $, 'To https://github.com/octo/site.git\n ! [remote failure] feat/z -> feat/z (remote failed to report status)\n', 'git push origin feat/z')
  expect(watched(only)).toBe(false)
})

test('a "[remote failure]" ref is not the pushed branch', async ($, on) => {
  const mixed = await run(on, $, 'To https://github.com/octo/site.git\n ! [remote failure] feat/z -> feat/z (remote failed to report status)\n   37846b8..5b191de  main -> main\n', 'git push origin feat/z main')
  expect(asked(mixed, 'feat%2Fz')).toBe(false)
})

// --- R1-T4-10: a remote name with a slash ----------------------------------------------

test('a remote whose name holds a slash is found in the reflog', async ($, on) => {
  const config = '[remote "team/origin"]\n\turl = https://github.com/octo/site.git\n'
  const git: Record<string, string> = { 'C:/repo/.git/config': config, 'C:/repo/.git/logs/refs/remotes/team/origin/main': reflogLine(NOW - 3600_000, 'update by push') }
  const seen = fresh('', { git })
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  git['C:/repo/.git/logs/refs/remotes/team/origin/main'] += reflogLine(clock.now(), 'update by push')
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(seen.logs.some(l => l.includes('watch octo/site (git ref)'))).toBe(true)
  await clock.advance(3500)
  expect(asked(seen, 'main&')).toBe(true)
})

// =======================================================================================
// Round 2, fixer 4: reflog and remote reading
// =======================================================================================

const cp2 = (p: string) => {
  const q = p.replace(/\\/g, '/').replace(/^\/\/\?\//, '')
  return /^[a-z]:/i.test(q) ? q[0]!.toUpperCase() + q.slice(1) : q
}

type Seen2 = Seen & { pushUrl?: string; failReads?: number; proc?: (cmd: string) => string | undefined }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engine2 = (on: any, seen: Seen2) => {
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
    const j = JSON.stringify(e)
    const own = seen.proc?.(j)
    if (own !== undefined) return { value: { exitCode: 0, stdout: own, stderr: '' } }
    if (seen.pushUrl && j.includes('--push')) return { value: { exitCode: 0, stdout: `${seen.pushUrl}\n`, stderr: '' } }
    if (seen.noRemote) return { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }
    return { value: { exitCode: 0, stdout: 'https://github.com/octo/app.git\n', stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  const isDir = (p: string) => Object.keys(seen.git ?? {}).some(f => f.startsWith(`${p}/`))
  on('fs.stat', (_: unknown, e: unknown) => {
    const p = cp2((e as { path: string }).path)
    const text = seen.git?.[p]
    if (text !== undefined) return { value: { kind: 'file', size: text.length, mtimeMs: seen.mtime ?? text.length, isLink: false } }
    if (isDir(p)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, e: unknown) => {
    const p = cp2((e as { path: string }).path)
    if (!isDir(p)) throw new Error('ENOENT')
    const names = new Set(Object.keys(seen.git ?? {}).filter(f => f.startsWith(`${p}/`)).map(f => f.slice(p.length + 1).split('/')[0]!))
    return {
      value: [...names].map(name => {
        const text = seen.git?.[`${p}/${name}`]
        return text === undefined
          ? { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
          : { name, kind: 'file', size: text.length, mtimeMs: seen.mtime ?? text.length, isLink: false }
      }),
    }
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    const { offset, length } = e as { offset?: number; length?: number }
    const path = cp2((e as { path: string }).path)
    const text = seen.git?.[path]
    if (text !== undefined && seen.failReads && path.includes('/logs/')) {
      seen.failReads -= 1
      throw new Error('EBUSY')
    }
    if (text !== undefined) return { value: text.slice(offset ?? 0, length === undefined ? undefined : (offset ?? 0) + length) }
    if (seen.git && !path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    seen.urls.push(String((e as { url?: string }).url ?? JSON.stringify(e)))
    const url = String((e as { url?: string }).url ?? '')
    const body = /\/jobs/.test(url) ? { jobs: [] } : { default_branch: 'main', full_name: 'octo/app', workflow_runs: [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('tool.call', () => ({ result: seen.pushOut ?? {} }))
  return clock
}

const REMOTE_SITE = '[remote "origin"]\n\turl = https://github.com/octo/site.git\n'
const pushedRef = (s: Seen, repo: string) => s.logs.some(l => l.includes(`watch ${repo} (git ref)`))
const lineAt2 = (at: number, msg = 'update by push', tz = '+0400') => `${'a'.repeat(40)} ${'b'.repeat(40)} Me <me@x> ${Math.floor(at / 1000)} ${tz}\t${msg}\n`

// A chat at C:/repo whose files git has in `git`; every file has `mtime`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function boot2(on: any, $: any, git: Record<string, string>, mtime: number, extra: Partial<Seen2> = {}) {
  const seen: Seen2 = { opens: 0, urls: [], logs: [], noRemote: true, pushOut: '', git, mtime, ...extra }
  const clock = engine2(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  return { seen, clock }
}

// A chat at C:/repo that runs one push command and sees `pushOut`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function push2(on: any, $: any, cmd: string, extra: Partial<Seen2>) {
  const seen: Seen2 = { opens: 0, urls: [], logs: [], pushOut: '', ...extra }
  const clock = engine2(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: cmd })
  await clock.advance(3500)
  return seen
}

// --- R2-T4-01: a push goes to the push url, to the push remote ----------------------------

test('R2-T4-01 a quiet push to a remote with a pushurl watches the push url, not the fetch url', async ($, on) => {
  const s = await push2(on, $, 'git push -q origin main', { pushUrl: 'https://github.com/me/fork.git' })
  expect(watched(s, 'octo/app')).toBe(false)
  expect(watched(s, 'me/fork')).toBe(true)
})

test('R2-T4-01 a quiet push with no remote name goes to remote.pushDefault', async ($, on) => {
  const s = await push2(on, $, 'git push -q', {
    proc: j => {
      if (j.includes('--get-regexp')) return 'remote.pushdefault fork\n'
      if (j.includes('get-url') && j.includes('"fork"')) return 'https://github.com/me/fork.git\n'
      return undefined
    },
  })
  expect(watched(s, 'octo/app')).toBe(false)
  expect(watched(s, 'me/fork')).toBe(true)
})

test('R2-T4-01 a quiet push with no remote name goes to branch.<b>.pushRemote before the default', async ($, on) => {
  const s = await push2(on, $, 'git push -q', {
    proc: j => {
      if (j.includes('--get-regexp')) return 'remote.pushdefault other\nbranch.feat.pushremote fork\nbranch.main.remote up\n'
      if (j.includes('symbolic-ref')) return 'feat\n'
      if (j.includes('get-url') && j.includes('"fork"')) return 'https://github.com/me/fork.git\n'
      return undefined
    },
  })
  expect(watched(s, 'me/fork')).toBe(true)
})

// --- R2-T4-02: a reflog file that came back -------------------------------------------------

test('R2-T4-02 a branch deleted and pushed again: the new reflog file of the same size is read', async ($, on) => {
  const git: Record<string, string> = { 'C:/repo/.git/config': REMOTE_SITE, 'C:/repo/.git/logs/refs/remotes/origin/feat': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot2(on, $, git, 1)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  // git push origin --delete feat: the file goes (another branch keeps the folder).
  delete git['C:/repo/.git/logs/refs/remotes/origin/feat']
  git['C:/repo/.git/logs/refs/remotes/origin/other'] = lineAt2(NOW - 3600_000)
  await $.tool.call({ tool: 'Bash', command: 'ls' })
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/feat'] = lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

test('R2-T4-02 a reflog rewritten by expire plus one push keeps its size and is read', async ($, on) => {
  const t = (k: number) => NOW - 3600_000 * (10 - k)
  const git: Record<string, string> = { 'C:/repo/.git/config': REMOTE_SITE, 'C:/repo/.git/logs/refs/remotes/origin/main': lineAt2(t(1)) + lineAt2(t(2)) + lineAt2(t(3)) }
  const { seen, clock } = await boot2(on, $, git, 1)
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/main'] = lineAt2(t(2)) + lineAt2(t(3)) + lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

// --- R2-T4-03: several urls of one remote ---------------------------------------------------

test('R2-T4-03 a remote with two push urls: the GitHub one second is watched', async ($, on) => {
  const cfg = '[remote "origin"]\n\turl = https://gitlab.com/octo/site.git\n\tpushurl = https://gitlab.com/octo/site.git\n\tpushurl = https://github.com/octo/site.git\n'
  const git: Record<string, string> = { 'C:/repo/.git/config': cfg, 'C:/repo/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot2(on, $, git, 1)
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

test('R2-T4-03 a remote with two GitHub push urls: both repositories are watched', async ($, on) => {
  const cfg = '[remote "origin"]\n\turl = https://github.com/octo/site.git\n\tpushurl = https://github.com/octo/site.git\n\tpushurl = https://github.com/octo/mirror.git\n'
  const git: Record<string, string> = { 'C:/repo/.git/config': cfg, 'C:/repo/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot2(on, $, git, 1)
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(pushedRef(seen, 'octo/site')).toBe(true)
  expect(pushedRef(seen, 'octo/mirror')).toBe(true)
})

// --- R2-T4-04: more than 40 repositories ---------------------------------------------------

test('R2-T4-04 the 45th repository under the chat folder is looked at once a command names it', async ($, on) => {
  const git: Record<string, string> = {}
  for (let k = 0; k < 45; k++) {
    const n = `r${String(k).padStart(2, '0')}`
    git[`C:/repo/${n}/.git/config`] = `[remote "origin"]\n\turl = https://github.com/octo/${n}.git\n`
    git[`C:/repo/${n}/.git/logs/refs/remotes/origin/main`] = lineAt2(NOW - 3600_000)
  }
  const { seen, clock } = await boot2(on, $, git, 1)
  await clock.advance(500)
  seen.mtime = NOW + 100
  git['C:/repo/r44/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'cd r44 && bash push.sh' })
  await clock.advance(16_000)
  expect(pushedRef(seen, 'octo/r44')).toBe(true)
})

test('R2-T4-04 the chat folder repository is not the one dropped to make room', async ($, on) => {
  const git: Record<string, string> = { 'C:/repo/.git/config': REMOTE_SITE, 'C:/repo/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000) }
  for (let k = 0; k < 44; k++) {
    const n = `r${String(k).padStart(2, '0')}`
    git[`C:/repo/${n}/.git/config`] = `[remote "origin"]\n\turl = https://github.com/octo/${n}.git\n`
  }
  const { seen, clock } = await boot2(on, $, git, 1)
  await clock.advance(500)
  await $.tool.call({ tool: 'Bash', command: 'cd r43 && ls' })
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await clock.advance(16_000)
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

// --- R2-T4-05: a reflog over 1 MiB ---------------------------------------------------------

test('R2-T4-05 a reflog over 1 MiB: a push at its end is read', async ($, on) => {
  const old = Array.from({ length: 9000 }, (_, k) => lineAt2(NOW - 86_400_000 * 30 + k * 1000)).join('')
  const git: Record<string, string> = { 'C:/other/.git/config': REMOTE_SITE, 'C:/other/.git/logs/refs/remotes/origin/main': old }
  const { seen, clock } = await boot2(on, $, git, NOW + 100)
  git['C:/other/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'cd C:/other && python deploy.py' })
  expect(old.length).toBeGreaterThan(1 << 20)
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

// --- R2-T4-06: a repository made inside a folder that was looked at -------------------------

test('R2-T4-06 a repository made inside a folder already looked at is its own repository', async ($, on) => {
  const git: Record<string, string> = { 'C:/repo/.git/config': '[remote "origin"]\n\turl = https://github.com/octo/outer.git\n', 'C:/repo/sub/readme': '' }
  const { seen, clock } = await boot2(on, $, git, NOW + 100)
  await $.tool.call({ tool: 'Write', file_path: 'C:/repo/sub/readme' } as never)
  await clock.advance(50)
  git['C:/repo/sub/.git/config'] = '[remote "origin"]\n\turl = https://github.com/octo/inner.git\n'
  git['C:/repo/sub/.git/logs/refs/remotes/origin/main'] = lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'cd sub && bash push.sh' })
  await clock.advance(16_000)
  expect(pushedRef(seen, 'octo/inner')).toBe(true)
})

// --- R2-T4-07: an ssh Host alias for GitHub -------------------------------------------------

test('R2-T4-07 a To line with an ssh Host alias that ssh says is GitHub is a GitHub push', async ($, on) => {
  const s = await push2(on, $, 'git push origin main', {
    pushOut: 'To git@github-work:octo/site.git\n   37846b8..5b191de  main -> main\n',
    proc: j => (j.includes('"-G"') && j.includes('github-work') ? 'user git\nhostname github.com\nport 22\n' : undefined),
  })
  expect(watched(s, 'octo/site')).toBe(true)
})

test('R2-T4-07 a To line with a host ssh does not send to GitHub is still not a GitHub push', async ($, on) => {
  const s = await push2(on, $, 'git push origin main', {
    pushOut: 'To git@git-work:octo/site.git\n   37846b8..5b191de  main -> main\n',
    proc: j => (j.includes('"-G"') ? 'user git\nhostname git.example.org\n' : undefined),
  })
  expect(watched(s)).toBe(false)
})

test('R2-T4-07 a remote url with an ssh Host alias for GitHub is read in the reflog', async ($, on) => {
  const cfg = '[remote "origin"]\n\turl = git@github-work:octo/site.git\n'
  const git: Record<string, string> = { 'C:/repo/.git/config': cfg, 'C:/repo/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot2(on, $, git, 1, { proc: j => (j.includes('"-G"') && j.includes('github-work') ? 'hostname github.com\n' : undefined) })
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

// --- R2-T4-08: a read that fails once -------------------------------------------------------

test('R2-T4-08 a reflog read that fails once does not lose the push', async ($, on) => {
  const git: Record<string, string> = { 'C:/repo/.git/config': REMOTE_SITE, 'C:/repo/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot2(on, $, git, 1)
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  seen.failReads = 1
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  await clock.advance(31_000)
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

// --- R2-T4-09: UNC and long-path folders ----------------------------------------------------

for (const dir of ['\\\\?\\C:\\other', '\\\\?\\C:\\other\\', '//?/C:/other', 'c:\\other']) {
  test(`R2-T4-09 a folder spelled ${dir} is found`, async ($, on) => {
    const git: Record<string, string> = { 'C:/other/.git/config': REMOTE_SITE, 'C:/other/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000) }
    const { seen, clock } = await boot2(on, $, git, NOW + 100)
    git['C:/other/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
    await $.tool.call({ tool: 'Bash', command: `cd '${dir}' && bash push.sh` })
    expect(pushedRef(seen, 'octo/site')).toBe(true)
  })
}

test('R2-T4-09 a UNC folder is an absolute folder', async ($, on) => {
  const git: Record<string, string> = { '//srv/share/repo/.git/config': REMOTE_SITE, '//srv/share/repo/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot2(on, $, git, NOW + 100)
  git['//srv/share/repo/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: "cd '\\\\srv\\share\\repo' && bash push.sh" })
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

// --- R2-T4-10: included config files --------------------------------------------------------

test('R2-T4-10 an alias in a file the repository config includes counts', async ($, on) => {
  const cfg = '[include]\n\tpath = aliases.cfg\n[remote "origin"]\n\turl = gh:octo/site.git\n'
  const git: Record<string, string> = { 'C:/repo/.git/config': cfg, 'C:/repo/.git/aliases.cfg': '[url "git@github.com:"]\n\tinsteadOf = gh:\n', 'C:/repo/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot2(on, $, git, 1)
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

test('R2-T4-10 an alias in an includeIf file of the system config counts', async ($, on) => {
  const cfg = '[remote "origin"]\n\turl = gh:octo/site.git\n'
  const git: Record<string, string> = {
    'C:/repo/.git/config': cfg,
    'C:/Program Files/Git/etc/gitconfig': '[includeIf "gitdir:C:/repo/"]\n\tpath = C:/cfg/work.cfg\n',
    'C:/cfg/work.cfg': '[url "git@github.com:"]\n\tinsteadOf = gh:\n',
    'C:/repo/.git/logs/refs/remotes/origin/main': lineAt2(NOW - 3600_000),
  }
  const { seen, clock } = await boot2(on, $, git, 1)
  seen.mtime = 2
  git['C:/repo/.git/logs/refs/remotes/origin/main'] += lineAt2(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'python deploy.py' })
  expect(pushedRef(seen, 'octo/site')).toBe(true)
})

// --- Round 3, tester 4 -----------------------------------------------------------------------
// A second engine with a small file tree, a chat root and a clock the tests move.

const R3_NOW = Date.now()

const r3path = (p: string) => {
  const q = p.replace(/\\/g, '/').replace(/^\/\/\?\//, '')
  return /^[a-z]:/i.test(q) ? q[0]!.toUpperCase() + q.slice(1) : q
}

type R3Seen = { urls: string[]; logs: string[]; git: Record<string, string>; mtime: number; pushOut: unknown; root: string }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const r3engine = (on: any, seen: R3Seen) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  const clock = mock.clock(on, { now: R3_NOW })
  mock.store(on)
  on('session.id', () => ({ value: 's1' }))
  on('session.root', () => ({ value: seen.root }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }))
  on('fs.exists', () => ({ value: false }))
  const isDir = (p: string) => Object.keys(seen.git).some(f => f.startsWith(`${p}/`))
  on('fs.stat', (_: unknown, e: unknown) => {
    const p = r3path((e as { path: string }).path)
    const text = seen.git[p]
    if (text !== undefined) return { value: { kind: 'file', size: text.length, mtimeMs: seen.mtime, isLink: false } }
    if (isDir(p)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, e: unknown) => {
    const p = r3path((e as { path: string }).path)
    if (!isDir(p)) throw new Error('ENOENT')
    const names = new Set(Object.keys(seen.git).filter(f => f.startsWith(`${p}/`)).map(f => f.slice(p.length + 1).split('/')[0]!))
    return {
      value: [...names].map(name => {
        const text = seen.git[`${p}/${name}`]
        return text === undefined
          ? { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
          : { name, kind: 'file', size: text.length, mtimeMs: seen.mtime, isLink: false }
      }),
    }
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    const { offset, length } = e as { offset?: number; length?: number }
    const path = r3path((e as { path: string }).path)
    const text = seen.git[path]
    if (text !== undefined) return { value: text.slice(offset ?? 0, length === undefined ? undefined : (offset ?? 0) + length) }
    if (!path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    seen.urls.push(String((e as { url?: string }).url ?? JSON.stringify(e)))
    const url = String((e as { url?: string }).url ?? '')
    const body = /\/jobs/.test(url) ? { jobs: [] } : { default_branch: 'main', full_name: 'octo/app', workflow_runs: [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  // The home folder of the made-up PC, not of the one that runs the tests.
  on('env.get', (_: unknown, e: unknown) => ({ value: JSON.stringify(e).includes('USERPROFILE') ? 'C:\\Users\\me' : undefined }))
  on('tool.call', () => ({ result: seen.pushOut ?? {} }))
  return clock
}

const R3_SITE = '[remote "origin"]\n\turl = https://github.com/octo/site.git\n'
const r3remote = (name: string) => `[remote "origin"]\n\turl = https://github.com/octo/${name}.git\n`
const r3line = (at: number) => `${'a'.repeat(40)} ${'b'.repeat(40)} Me <me@x> ${Math.floor(at / 1000)} +0400\tupdate by push\n`
const r3viaRef = (s: R3Seen, repo: string) => s.logs.some(l => l.includes(`watch ${repo} (git ref)`))
const r3watched = (s: R3Seen, repo: string) => s.logs.some(l => l.includes(`watch ${repo} (`))

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function r3boot(on: any, $: any, git: Record<string, string>, extra: Partial<R3Seen> = {}) {
  const seen: R3Seen = { urls: [], logs: [], git, root: 'C:/repo', pushOut: '', mtime: 1, ...extra }
  const clock = r3engine(on, seen)
  await $.session.start({ cwd: seen.root, surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  return { seen, clock }
}

const r3base = () => ({ 'C:/repo/.git/config': R3_SITE, 'C:/repo/.git/logs/refs/remotes/origin/main': r3line(R3_NOW - 3600_000) })

// --- R3-T4-01: a command that only prints text is not a push ---------------------------------

const R3_OK = 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main\n'

for (const [label, tool, cmd, out] of [
  ['cat of a README', 'Bash', 'cat README.md', `# Deploy\n\nExpected output:\n\n${R3_OK}`],
  ['grep of test source (a plain line of text)', 'Bash', 'grep -rn 37846b8 hooks', `hooks/a.test.tsx:83:const OK = '${R3_OK.replace(/\n/g, '\\n')}'\n`],
  ['grep with a literal backslash-n on one line, as a JSON string', 'Bash', 'grep -n "const OK" hooks/a.test.tsx', JSON.stringify(`hooks/a.test.tsx:83:const OK = '${R3_OK.replace(/\n/g, '\\n')}'\n`)],
  ['git log of a commit message holding a transcript', 'Bash', 'git -C C:/repo log -3', `commit abc\n\n    ${R3_OK.replace(/\n/g, '\n    ')}`],
  ['cd then cat', 'Bash', 'cd docs && cat deploy.md | head -n 20', R3_OK],
  ['PowerShell Get-Content', 'PowerShell', 'Get-Content README.md | Select-Object -First 20', R3_OK],
  ['sed of a file', 'Bash', "sed -n '1,40p' deploy.md", R3_OK],
] as const) {
  test(`R3-T4-01 ${label} is not a push`, async ($, on) => {
    const { seen } = await r3boot(on, $, {}, { pushOut: { stdout: out, stderr: '' } })
    await $.tool.call({ tool, command: cmd })
    expect(r3watched(seen, 'octo/site')).toBe(false)
  })
}

for (const [label, tool, cmd] of [
  ['a script', 'Bash', 'python deploy.py'],
  ['a script after a cat', 'Bash', 'cat notes.txt && bash deploy.sh'],
  ['a script piped through tail', 'Bash', 'bash deploy.sh 2>&1 | tail -n 20'],
  ['git push after git log', 'Bash', 'git log -1 && git push origin main'],
  ['PowerShell script', 'PowerShell', '& .\\deploy.ps1 | Select-Object -Last 5'],
  ['a wrapper of an unknown name', 'Bash', 'FOO=1 ./ship'],
] as const) {
  test(`R3-T4-01 control: ${label} that prints a push transcript is still a push`, async ($, on) => {
    const { seen } = await r3boot(on, $, {}, { pushOut: { stdout: R3_OK, stderr: '' } })
    await $.tool.call({ tool, command: cmd })
    expect(r3watched(seen, 'octo/site')).toBe(true)
  })
}

// --- R3-T4-02: a script named with a space, ~, $HOME, a relative path ------------------------

for (const [label, tool, cmd] of [
  ['bash, quoted', 'Bash', 'bash "C:/my work/app/tools/push.sh"'],
  ['python, quoted with backslashes', 'Bash', 'python "C:\\my work\\app\\tools\\push.py"'],
  ['PowerShell call operator', 'PowerShell', '& "C:\\my work\\app\\tools\\push.ps1"'],
  ['single quoted', 'Bash', "python 'C:/my work/app/push.py'"],
] as const) {
  test(`R3-T4-02 a quiet push by a script named with a space in its folder is seen: ${label}`, async ($, on) => {
    const git: Record<string, string> = {
      ...r3base(),
      'C:/my work/app/.git/config': r3remote('app'),
      'C:/my work/app/.git/logs/refs/remotes/origin/main': r3line(R3_NOW - 3600_000),
    }
    const { seen, clock } = await r3boot(on, $, git)
    await clock.advance(500)
    seen.mtime = clock.now()
    git['C:/my work/app/.git/logs/refs/remotes/origin/main'] += r3line(clock.now())
    await $.tool.call({ tool, command: cmd })
    await clock.advance(31_000)
    expect(r3viaRef(seen, 'octo/app')).toBe(true)
  })
}

for (const [label, repoDir, tool, cmd] of [
  ['tilde', 'C:/Users/me/clones/app', 'Bash', 'bash ~/clones/app/tools/push.sh'],
  ['relative sibling', 'C:/app', 'Bash', 'bash ../app/tools/push.sh'],
  ['$env:USERPROFILE', 'C:/Users/me/clones/app', 'PowerShell', '& "$env:USERPROFILE\\clones\\app\\tools\\push.ps1"'],
  ['$HOME', 'C:/Users/me/clones/app', 'Bash', 'bash "$HOME/clones/app/tools/push.sh"'],
  ['%USERPROFILE%', 'C:/Users/me/clones/app', 'Bash', 'cmd /c %USERPROFILE%\\clones\\app\\push.bat'],
] as const) {
  test(`R3-T4-02 a quiet push by a script named from home or relatively is seen: ${label}`, async ($, on) => {
    const git: Record<string, string> = {
      ...r3base(),
      [`${repoDir}/.git/config`]: r3remote('app'),
      [`${repoDir}/.git/logs/refs/remotes/origin/main`]: r3line(R3_NOW - 3600_000),
    }
    const { seen, clock } = await r3boot(on, $, git)
    await clock.advance(500)
    seen.mtime = clock.now()
    git[`${repoDir}/.git/logs/refs/remotes/origin/main`] += r3line(clock.now())
    await $.tool.call({ tool, command: cmd })
    await clock.advance(31_000)
    expect(r3viaRef(seen, 'octo/app')).toBe(true)
  })
}

// --- R3-T4-03: folders waiting for a git init make room for newer ones ------------------------

const r3newProject = async (on: unknown, $: any, before: (seen: R3Seen, clock: any) => Promise<void>) => {
  const git: Record<string, string> = r3base()
  const { seen, clock } = await r3boot(on, $, git)
  await before(seen, clock)
  await $.tool.call({ tool: 'Bash', command: 'mkdir -p C:/work/new && cd C:/work/new' })
  await clock.advance(100)
  git['C:/work/new/.git/config'] = r3remote('newapp')
  await $.tool.call({ tool: 'Bash', command: 'git init' })
  await clock.advance(100)
  seen.mtime = clock.now()
  git['C:/work/new/.git/logs/refs/remotes/origin/main'] = r3line(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'git push -q -u origin main' })
  await clock.advance(31_000)
  return seen
}

test('R3-T4-03 25 commands that only name other folders do not keep a later project folder out', async ($, on) => {
  const seen = await r3newProject(on, $, async (_s, clock) => {
    for (let k = 0; k < 25; k++) {
      await $.tool.call({ tool: 'Bash', command: `cat C:/logs/job${k}/out.txt` })
      await clock.advance(100)
    }
  })
  expect(r3viaRef(seen, 'octo/newapp')).toBe(true)
})

test('R3-T4-03 25 Write calls to scratch folders make room: the oldest folder goes, the project folder stays', async ($, on) => {
  const seen = await r3newProject(on, $, async (_s, clock) => {
    for (let k = 0; k < 25; k++) {
      await $.tool.call({ tool: 'Write', file_path: `C:/scratch/t${k}/notes.md` } as never)
      await clock.advance(100)
    }
  })
  expect(r3viaRef(seen, 'octo/newapp')).toBe(true)
})

test('R3-T4-03 a folder named by a Write call and made a repository after 15 other folders is still found', async ($, on) => {
  const git: Record<string, string> = r3base()
  const { seen, clock } = await r3boot(on, $, git)
  await $.tool.call({ tool: 'Write', file_path: 'C:/work/new/README.md' } as never)
  for (let k = 0; k < 15; k++) await $.tool.call({ tool: 'Write', file_path: `C:/scratch/t${k}/notes.md` } as never)
  // The push comes from a background task of this chat.
  seen.pushOut = { stdout: '', stderr: '', backgroundTaskId: 'b1' }
  await $.tool.call({ tool: 'Bash', command: 'python make.py', run_in_background: true } as never)
  await clock.advance(100)
  git['C:/work/new/.git/config'] = r3remote('newapp')
  seen.mtime = clock.now()
  git['C:/work/new/.git/logs/refs/remotes/origin/main'] = r3line(clock.now())
  await clock.advance(31_000)
  expect(r3viaRef(seen, 'octo/newapp')).toBe(true)
})

// --- R3-T4-04: the look a command triggers is not blocked by the "no repository" cache ----------

test('R3-T4-04 a quiet push from a repository made seconds after its folder was named is seen at once', async ($, on) => {
  const git: Record<string, string> = r3base()
  const { seen, clock } = await r3boot(on, $, git)
  await $.tool.call({ tool: 'Write', file_path: 'C:/work/new/README.md' } as never)
  await clock.advance(3000)
  git['C:/work/new/.git/config'] = r3remote('newapp')
  seen.mtime = clock.now()
  git['C:/work/new/.git/logs/refs/remotes/origin/main'] = r3line(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'cd C:/work/new && git init && git push -q -u origin main' })
  expect(r3viaRef(seen, 'octo/newapp')).toBe(true)
})

test('R3-T4-04 a script path inside a folder made a repository seconds ago is looked at at once', async ($, on) => {
  const git: Record<string, string> = r3base()
  const { seen, clock } = await r3boot(on, $, git)
  await $.tool.call({ tool: 'Write', file_path: 'C:/work/new/README.md' } as never)
  await clock.advance(3000)
  git['C:/work/new/.git/config'] = r3remote('newapp')
  seen.mtime = clock.now()
  git['C:/work/new/.git/logs/refs/remotes/origin/main'] = r3line(clock.now())
  await $.tool.call({ tool: 'Bash', command: 'bash C:/work/new/tools/push.sh' })
  expect(r3viaRef(seen, 'octo/newapp')).toBe(true)
})

// =======================================================================================
// Round 4, fixer 4: two branches of one repository, a pull after a rejected push, wikis,
// scripts told to dry-run, ssh aliases behind PowerShell wrapper, a home outside the mods place
// =======================================================================================

const cp4 = (p: string) => {
  const q = p.replace(/\\/g, '/').replace(/^\/\/\?\//, '')
  return /^[a-z]:/i.test(q) ? q[0]!.toUpperCase() + q.slice(1) : q
}

type Seen4 = Seen & { runs?: unknown[]; home?: string; pushUrl?: string; failReads?: number; proc?: (cmd: string) => string | undefined }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engine4 = (on: any, seen: Seen4) => {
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
    const j = JSON.stringify(e)
    const own = seen.proc?.(j)
    if (own !== undefined) return { value: { exitCode: 0, stdout: own, stderr: '' } }
    if (seen.pushUrl && j.includes('--push')) return { value: { exitCode: 0, stdout: `${seen.pushUrl}\n`, stderr: '' } }
    if (seen.noRemote) return { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }
    return { value: { exitCode: 0, stdout: 'https://github.com/octo/app.git\n', stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  const isDir = (p: string) => Object.keys(seen.git ?? {}).some(f => f.startsWith(`${p}/`))
  on('fs.stat', (_: unknown, e: unknown) => {
    const p = cp4((e as { path: string }).path)
    const text = seen.git?.[p]
    if (text !== undefined) return { value: { kind: 'file', size: text.length, mtimeMs: seen.mtime ?? text.length, isLink: false } }
    if (isDir(p)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, e: unknown) => {
    const p = cp4((e as { path: string }).path)
    if (!isDir(p)) throw new Error('ENOENT')
    const names = new Set(Object.keys(seen.git ?? {}).filter(f => f.startsWith(`${p}/`)).map(f => f.slice(p.length + 1).split('/')[0]!))
    return {
      value: [...names].map(name => {
        const text = seen.git?.[`${p}/${name}`]
        return text === undefined
          ? { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
          : { name, kind: 'file', size: text.length, mtimeMs: seen.mtime ?? text.length, isLink: false }
      }),
    }
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    const { offset, length } = e as { offset?: number; length?: number }
    const path = cp4((e as { path: string }).path)
    const text = seen.git?.[path]
    if (text !== undefined && seen.failReads && path.includes('/logs/')) {
      seen.failReads -= 1
      throw new Error('EBUSY')
    }
    if (text !== undefined) return { value: text.slice(offset ?? 0, length === undefined ? undefined : (offset ?? 0) + length) }
    if (seen.git && !path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    seen.urls.push(String((e as { url?: string }).url ?? JSON.stringify(e)))
    const url = String((e as { url?: string }).url ?? '')
    const body = /\/jobs/.test(url) ? { jobs: [] } : { default_branch: 'main', full_name: 'octo/app', workflow_runs: seen.runs ?? [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('env.get', (_: unknown, e: unknown) => ({ value: seen.home && JSON.stringify(e).includes('USERPROFILE') ? seen.home : undefined }))
  on('tool.call', () => ({ result: seen.pushOut ?? {} }))
  return clock
}

const f4run = (id: number, branch: string, at: number) => ({ id, name: 'ci', status: 'in_progress', conclusion: null, event: 'push', head_branch: branch, head_sha: 'f'.repeat(40), created_at: new Date(at).toISOString(), run_started_at: new Date(at).toISOString(), updated_at: new Date(at).toISOString(), html_url: `https://github.com/octo/site/actions/runs/${id}`, run_number: id, run_attempt: 1 })
const f4watched = (s: Seen, repo: string) => s.logs.some(l => l.includes(`watch ${repo} (`))
const f4shown = (s: Seen) => s.logs.filter(l => /run octo\/site/.test(l)).length

// A chat at C:/repo that runs one command and sees `pushOut`, with `runs` listed by GitHub after it.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function f4push(on: any, $: any, cmd: string, pushOut: unknown, runs: Array<[number, string, number]> = [], extra: Partial<Seen4> = {}, tool = 'Bash') {
  const seen: Seen4 = { opens: 0, urls: [], logs: [], noRemote: true, pushOut, ...extra }
  const clock = engine4(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  const at = clock.now()
  seen.runs = runs.map(([id, branch, after]) => f4run(id, branch, at + after))
  await $.tool.call({ tool, command: cmd })
  await clock.advance(3500)
  return seen
}

// A chat at C:/repo whose files git has in `git`; every file has `mtime`.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function boot4(on: any, $: any, git: Record<string, string>, mtime: number, extra: Partial<Seen4> = {}) {
  const seen: Seen4 = { opens: 0, urls: [], logs: [], noRemote: true, pushOut: '', git, mtime, ...extra }
  const clock = engine4(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  return { seen, clock }
}

// R4-T4-01: two branches of one repository pushed in one command or one look at the reflog
test('R4-T4-01 two pushes of different branches in one command show the runs of both', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   111aaaa..222bbbb  aaa -> aaa\nTo https://github.com/octo/site.git\n   333cccc..444dddd  bbb -> bbb\n'
  const s = await f4push(on, $, 'git push origin aaa && git push origin bbb', out, [[21, 'aaa', 500], [22, 'bbb', 1500]])
  expect(f4shown(s)).toBe(2)
})

test('R4-T4-01 the same branch pushed twice stays a one-branch watch', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   111aaaa..222bbbb  aaa -> aaa\nTo https://github.com/octo/site.git\n   222bbbb..444dddd  aaa -> aaa\n'
  const s = await f4push(on, $, 'git push origin aaa && git push origin aaa', out, [[21, 'aaa', 500], [22, 'other', 1500]])
  expect(f4shown(s)).toBe(1)
})

test('R4-T4-01 a second push to the same repository after another repository shows the runs of both', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   111aaaa..222bbbb  aaa -> aaa\nTo https://github.com/octo/other.git\n   333cccc..444dddd  bbb -> bbb\nTo https://github.com/octo/site.git\n   555eeee..666ffff  ccc -> ccc\n'
  const s = await f4push(on, $, 'git push origin aaa; git -C ../other push origin bbb; git push origin ccc', out, [[31, 'aaa', 500], [32, 'ccc', 1500]])
  expect(f4shown(s)).toBe(2)
})

test('R4-T4-01 a quiet script that pushes two branches shows the runs of both', async ($, on) => {
  const git: Record<string, string> = { 'C:/repo/.git/config': REMOTE_SITE, 'C:/repo/.git/logs/refs/remotes/origin/zzz': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot4(on, $, git, NOW + 100)
  const at = clock.now()
  git['C:/repo/.git/logs/refs/remotes/origin/aaa'] = lineAt2(at)
  git['C:/repo/.git/logs/refs/remotes/origin/bbb'] = lineAt2(at)
  seen.runs = [f4run(11, 'aaa', at + 500), f4run(12, 'bbb', at + 1500)]
  await $.tool.call({ tool: 'Bash', command: 'bash push.sh' })
  await clock.advance(16_000)
  expect(pushedRef(seen, 'octo/site')).toBe(true)
  expect(f4shown(seen)).toBe(2)
})

test('R4-T4-01 a quiet push of one branch still ignores the runs of another', async ($, on) => {
  const git: Record<string, string> = { 'C:/repo/.git/config': REMOTE_SITE, 'C:/repo/.git/logs/refs/remotes/origin/zzz': lineAt2(NOW - 3600_000) }
  const { seen, clock } = await boot4(on, $, git, NOW + 100)
  const at = clock.now()
  git['C:/repo/.git/logs/refs/remotes/origin/aaa'] = lineAt2(at)
  seen.runs = [f4run(11, 'aaa', at + 500), f4run(12, 'bbb', at + 1500)]
  await $.tool.call({ tool: 'Bash', command: 'bash push.sh' })
  await clock.advance(16_000)
  expect(f4shown(seen)).toBe(1)
})

// R4-T4-02: a pull after a rejected push is no push of origin/main
const PULLED = "To https://github.com/octo/site.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs to 'https://github.com/octo/site.git'\nFrom https://github.com/octo/site\n * branch            main       -> FETCH_HEAD\n   111aaaa..222bbbb  main       -> origin/main\nUpdating 111aaaa..222bbbb\n"
for (const cmd of ['git push origin main; git pull origin main', 'git push || git pull --rebase']) {
  test(`R4-T4-02 a rejected push then a pull is no push: ${cmd}`, async ($, on) => {
    const s = await f4push(on, $, cmd, PULLED)
    expect(f4watched(s, 'octo/site')).toBe(false)
    expect(s.opens).toBe(0)
  })
}

test('R4-T4-02 a push then a pull still watches the pushed branch, not origin/main', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   37846b8..5b191de  feat -> feat\nFrom https://github.com/octo/site\n   111aaaa..222bbbb  main       -> origin/main\n'
  const s = await f4push(on, $, 'git push origin feat; git pull origin main', out)
  expect(f4watched(s, 'octo/site')).toBe(true)
  expect(s.urls.some(u => u.includes('sha=feat&'))).toBe(true)
  expect(s.urls.some(u => u.includes('origin%2Fmain'))).toBe(false)
})

// R4-T4-03: ~ and $HOME follow the environment, not where the mod sits
test('R4-T4-03 $HOME is the profile folder the environment names', async ($, on) => {
  const argv: string[] = []
  await f4push(on, $, 'cd "$HOME/proj" && git push -q', '', [], { home: 'D:\\people\\zed', proc: j => (argv.push(j), undefined) })
  expect(argv.some(j => j.includes('D:/people/zed/proj'))).toBe(true)
})

test('R4-T4-03 a Git Bash HOME (/d/people/zed) is read as a drive path', async ($, on) => {
  const argv: string[] = []
  await f4push(on, $, 'cd ~/proj && git push -q', '', [], { home: '/d/people/zed/', proc: j => (argv.push(j), undefined) })
  expect(argv.some(j => j.includes('D:/people/zed/proj'))).toBe(true)
})

// R4-T4-04: PowerShell's "git : To ..." wrapper with an ssh Host alias
test('R4-T4-04 PowerShell 2>&1 wrapper with an ssh alias To line is a GitHub push', async ($, on) => {
  const s = await f4push(on, $, 'git push origin main 2>&1', 'git : To git@github-work:octo/site.git\nAt line:1 char:1\n+ git push origin main 2>&1\n    + CategoryInfo          : NotSpecified: (To git@github-work...:String) [], RemoteException\n    + FullyQualifiedErrorId : NativeCommandError\n \n   37846b8..5b191de  main -> main\n', [], {
    proc: j => (j.includes('"-G"') && j.includes('github-work') ? 'user git\nhostname github.com\nport 22\n' : undefined),
  }, 'PowerShell')
  expect(f4watched(s, 'octo/site')).toBe(true)
})

test('R4-T4-04 an alias that is not GitHub stays no push', async ($, on) => {
  const s = await f4push(on, $, 'git push origin main 2>&1', 'git : To git@gitlab-work:octo/site.git\n   37846b8..5b191de  main -> main\n', [], {
    proc: j => (j.includes('"-G"') ? 'user git\nhostname gitlab.com\nport 22\n' : undefined),
  }, 'PowerShell')
  expect(f4watched(s, 'octo/site')).toBe(false)
})

// R4-T4-05: a script told to dry-run
for (const cmd of ['python deploy.py --dry-run', './release.sh --dry-run', 'npm run publish-docs -- --dry-run', 'pwsh ./ship.ps1 -DryRun']) {
  test(`R4-T4-05 a script told to dry-run pushed nothing: ${cmd}`, async ($, on) => {
    const s = await f4push(on, $, cmd, OK)
    expect(f4watched(s, 'octo/site')).toBe(false)
  })
}

test('R4-T4-05 a script without the flag is still a push', async ($, on) => {
  const s = await f4push(on, $, 'python deploy.py --force', OK)
  expect(f4watched(s, 'octo/site')).toBe(true)
})

// R4-T4-06: "To github.com/x/y" in a commit subject is no remote line
test('R4-T4-06 a commit subject naming To github.com/x/y is no push target', async ($, on) => {
  const out = '[main abc1234] Migrate To github.com/evil/other\n 1 file changed, 1 insertion(+)\nTo https://github.com/octo/site.git\n   37846b8..5b191de  main -> main\n'
  const s = await f4push(on, $, 'git commit -am "Migrate To github.com/evil/other" && git push origin main', out)
  expect(f4watched(s, 'octo/site')).toBe(true)
  expect(f4watched(s, 'evil/other')).toBe(false)
})

test('R4-T4-06 a JSON-wrapped result still names its To lines', async ($, on) => {
  const s = await f4push(on, $, 'python deploy.py', JSON.stringify({ stdout: OK, stderr: '' }))
  expect(f4watched(s, 'octo/site')).toBe(true)
})

// R4-T4-07: a wiki is not a repository with runs
test('R4-T4-07 a wiki push is not the repository o/r.wiki', async ($, on) => {
  const s = await f4push(on, $, 'git push origin master', 'To https://github.com/octo/site.wiki.git\n   37846b8..5b191de  master -> master\n')
  expect(s.logs.some(l => l.includes('watch octo/site.wiki'))).toBe(false)
})
