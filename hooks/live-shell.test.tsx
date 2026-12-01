import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.now()

// The engine beneath the mod for a push: a git remote, a token file, GitHub answering.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engine = (on: any, seen: { runs: string[]; opens: number; urls: string[]; logs: string[]; withRun?: boolean; noRemote?: boolean; pushOut?: unknown; failGitHub?: boolean; isError?: boolean; remotes?: Record<string, string>; git?: Record<string, string> }) => {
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
    // seen.remotes: the origin of each folder (the -C argument), another folder has none.
    if (seen.remotes) {
      const text = JSON.stringify(e).replace(/\\\\/g, '/')
      const url = seen.remotes[Object.keys(seen.remotes).find(k => text.includes(`"${k}"`)) ?? '']
      return url ? { value: { exitCode: 0, stdout: `${url}\n`, stderr: '' } } : { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }
    }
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
  on('tool.call', () => ({ result: seen.pushOut ?? {}, ...(seen.isError ? { isError: true } : {}) }))
  return clock
}


const OUT = 'remote: \nTo https://github.com/octo/site.git\n   37846b8..5b191de  main -> main'
const mk = (extra: Record<string, unknown> = {}) => ({ runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[], noRemote: true, pushOut: OUT as unknown, ...extra })
const REMOTE = '[core]\n\tbare = false\n[remote "origin"]\n\turl = https://github.com/octo/site.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n'
const reflogLine = (at: number, msg: string) => `${'a'.repeat(40)} ${'b'.repeat(40)} Me <me@x> ${Math.floor(at / 1000)} +0400\t${msg}\n`
const watched = (seen: { logs: string[] }, repo = 'octo/site') => seen.logs.some(l => l.includes(`watch ${repo} (`))

// Everything below is expected to work: the commands people actually write.
test('SANITY: the shapes of a push that work', async ($, on) => {
  const shapes: [string, string][] = [
    ['Bash', 'git push'],
    ['Bash', 'git push origin main'],
    ['Bash', 'git push -u origin feat'],
    ['Bash', 'git push origin HEAD:refs/heads/x'],
    ['Bash', 'git -C /c/a/b push'],
    ['Bash', 'cd /c/a/b && git push'],
    ['Bash', 'o=$(git push 2>&1); echo "$o"'],
    ['Bash', 'git push 2>&1 | tee /tmp/x.log'],
    ['Bash', '"/c/Program Files/Git/cmd/git.exe" push'],
    ['Bash', 'git.exe push'],
    ['Bash', 'GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=core.quotepath GIT_CONFIG_VALUE_0=false git push'],
    ['Bash', 'git commit -m x && git push'],
    ['Bash', 'git add -A\ngit commit -m "a b"\ngit push origin main\necho done'],
    ['Bash', 'if git push origin x; then echo ok; fi'],
    ['Bash', 'timeout 60 git push'],
    ['PowerShell', 'git push'],
    ['PowerShell', 'Set-Location C:\\a\\b; git push'],
    ['PowerShell', 'Push-Location "C:\\a b\\c"; git push; Pop-Location'],
    ['PowerShell', '$o = git push origin main 2>&1; $o'],
    ['PowerShell', 'git push 2>&1 | Out-String'],
    ['PowerShell', 'git push 2>&1 | Tee-Object -FilePath x.log'],
    ['PowerShell', 'git push 2>&1 | Select-Object -Last 3'],
    ['PowerShell', '& "C:\\Program Files\\Git\\cmd\\git.exe" push'],
    ['PowerShell', 'git.exe push'],
    ['PowerShell', '$env:GIT_TERMINAL_PROMPT=0; git push'],
    ['PowerShell', 'git commit -m x; if ($?) { git push }'],
    ['PowerShell', 'git commit -m "it\'s"; git push'],
    ['PowerShell', 'git push --force-with-lease origin main'],
    ['PowerShell', 'try { git push } catch { }'],
    ['PowerShell', 'foreach ($b in "a","b") { git push origin $b }'],
  ]
  const missed: string[] = []
  const seen = mk()
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  for (const [tool, command] of shapes) {
    seen.logs.length = 0
    await $.tool.call({ tool, command })
    if (!watched(seen)) missed.push(`${tool}: ${command}`)
  }
  expect(missed).toEqual([])
})

test('a -n elsewhere in the command (tail -n, commit -n) is not a dry run', async ($, on) => {
  const cmds = ['git push origin x 2>&1 | tail -n 3', 'git commit -n -m x && git push origin x', 'git push origin x 2>&1 | head -n 5', 'git push origin x 2>&1 | grep -n main']
  const missed: string[] = []
  const seen = mk()
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  for (const command of cmds) {
    seen.logs.length = 0
    await $.tool.call({ tool: 'Bash', command })
    if (!watched(seen)) missed.push(command)
  }
  expect(missed).toEqual([])
})

test('git push --porcelain: an up-to-date push is not watched', async ($, on) => {
  const seen = mk({ pushOut: 'To https://github.com/octo/site.git\n=\tHEAD:refs/heads/x\t[up to date]\nDone' })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push --porcelain origin HEAD:x' })
  expect(watched(seen)).toBe(false)
  expect(seen.opens).toBe(0)
})

test('git push --porcelain: the pushed branch is read from the output', async ($, on) => {
  const seen = mk({ pushOut: 'To https://github.com/octo/site.git\n \tHEAD:refs/heads/feat/x\t3efc0a8..5a5a77d\nDone' })
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push --porcelain origin HEAD:feat/x' })
  await clock.advance(3500)
  expect(seen.urls.some(u => u.includes('/repos/octo/site/commits?sha=feat%2Fx'))).toBe(true)
})

test('a failed push whose exit code a pipe hid is not watched', async ($, on) => {
  const outs = [
    "fatal: Authentication failed for 'https://github.com/octo/site.git/'",
    "remote: Permission to octo/site.git denied to bob.\nfatal: unable to access 'https://github.com/octo/site.git/': The requested URL returned error: 403",
    "fatal: unable to access 'https://github.com/octo/site.git/': Could not resolve host: github.com",
    "fatal: 'origin' does not appear to be a git repository\nfatal: Could not read from remote repository.",
  ]
  const bad: string[] = []
  const seen = mk({ noRemote: false })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  for (const out of outs) {
    seen.logs.length = 0
    seen.pushOut = out
    await $.tool.call({ tool: 'PowerShell', command: 'git push origin main 2>&1 | Out-String' })
    if (seen.logs.some(l => l.includes('watch '))) bad.push(out.split('\n')[0]!)
  }
  expect(bad).toEqual([])
})

test('a push followed by a failing command is watched', async ($, on) => {
  const seen = mk({ isError: true })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin main && npm run deploy' })
  expect(watched(seen)).toBe(true)
})

test('a heredoc body line "git push" is not a push', async ($, on) => {
  const seen = mk({ noRemote: false, pushOut: { stdout: '', stderr: '' } })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: "cat > deploy.sh <<'EOF'\n#!/bin/sh\ngit push origin main\nEOF" })
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
  expect(seen.opens).toBe(0)
})

test('a quiet push with the folder in a variable: the folder the command set, not the chat root', async ($, on) => {
  const seen = mk({ pushOut: { stdout: '', stderr: '' }, remotes: { 'C:/repo': 'https://github.com/octo/app.git', 'C:/other/y': 'https://github.com/octo/y.git' } })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'PowerShell', command: '$d = "C:\\other\\y"; git -C $d push -q origin x' })
  expect(watched(seen, 'octo/y')).toBe(true)
  expect(seen.logs.some(l => l.includes('watch octo/app'))).toBe(false)
  seen.logs.length = 0
  // Bash: d=... and a quoted use.
  await $.tool.call({ tool: 'Bash', command: 'd=/c/other/y; git -C "$d" push -q origin x' })
  expect(watched(seen, 'octo/y')).toBe(true)
})

test('a quiet push with a folder in a variable nothing set is not given to the chat root', async ($, on) => {
  const seen = mk({ pushOut: { stdout: '', stderr: '' }, remotes: { 'C:/repo': 'https://github.com/octo/app.git' } })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'PowerShell', command: 'git -C $d push -q origin x' })
  await $.tool.call({ tool: 'Bash', command: 'git -C "$d" push -q origin x' })
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
})

test('a dry run is still skipped, only on the push itself', async ($, on) => {
  const seen = mk({ pushOut: { stdout: 'To https://github.com/octo/site.git\n   1111111..2222222  main -> main\n', stderr: '' } })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  for (const command of ['git push -n origin main', 'git push --dry-run', 'git push origin main --dry-run 2>&1 | tail -n 3', 'git fetch && git push -n']) {
    await $.tool.call({ tool: 'Bash', command })
  }
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
})

test('a push whose later command failed still started runs; a rejected one did not', async ($, on) => {
  const seen = mk({ isError: true })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin main; false' })
  expect(watched(seen)).toBe(true)
  seen.logs.length = 0
  seen.pushOut = 'To https://github.com/octo/site.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs'
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  expect(watched(seen)).toBe(false)
})

test('a quiet push by a quoted git.exe and a variable folder is found in the reflog', async ($, on) => {
  const git: Record<string, string> = {
    'C:/other/y/.git/config': REMOTE,
    'C:/other/y/.git/logs/refs/remotes/origin/main': reflogLine(NOW - 3600_000, 'update by push'),
  }
  const seen = mk({ pushOut: { stdout: '', stderr: '' }, git })
  const clock = engine(on, seen)
  await $.session.start({ cwd: 'C:/elsewhere', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'PowerShell', command: "$d='C:\\other\\y'; & \"C:\\Program Files\\Git\\cmd\\git.exe\" -C $d push -q origin main" })
  await clock.advance(50)
  // The folder is known from the first call; git writes its reflog line later.
  git['C:/other/y/.git/logs/refs/remotes/origin/main'] += reflogLine(clock.now(), 'update by push')
  await clock.advance(16_000)
  expect(seen.logs.some(l => l.includes('watch octo/site (git ref)'))).toBe(true)
})

test('gh workflow run quoted for bash -c is a dispatch, a heredoc body is not a command', async ($, on) => {
  const seen = mk({ noRemote: false, pushOut: { stdout: '', stderr: '' } })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'cat > n.md <<EOF\nrun: gh workflow run ci.yml\nEOF' })
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
  await $.tool.call({ tool: 'Bash', command: 'bash -c "gh workflow run ci.yml"' })
  expect(seen.logs.some(l => l.includes('watch octo/app (dispatch)'))).toBe(true)
})

test('a push after a heredoc is still a push', async ($, on) => {
  const seen = mk()
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: "git commit -F - <<'EOF'\nmsg don't\nEOF\ngit push origin main" })
  expect(watched(seen)).toBe(true)
})

test('two repositories pushed by one command are both watched', async ($, on) => {
  const seen = mk({ pushOut: 'To https://github.com/octo/site.git\n   1111111..2222222  main -> main\nTo https://github.com/octo/other.git\n   3333333..4444444  main -> main' })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'for d in site other; do git -C "/c/w/$d" push; done' })
  expect(watched(seen, 'octo/site')).toBe(true)
  expect(watched(seen, 'octo/other')).toBe(true)
})

test('deleting a branch with git push is not watched', async ($, on) => {
  const seen = mk({ pushOut: 'To https://github.com/octo/site.git\n - [deleted]         feat/x' })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git push origin --delete feat/x' })
  expect(watched(seen)).toBe(false)
})

test('a commit message that mentions gh workflow run is not a dispatch', async ($, on) => {
  const seen = mk({ noRemote: false, pushOut: { stdout: '', stderr: '' } })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "docs: how to use gh workflow run ci.yml"' })
  expect(seen.logs.some(l => l.includes('watch '))).toBe(false)
})
test('the command scan stays fast on long unquoted input', async ($, on) => {
  const seen = mk({ pushOut: { stdout: '', stderr: '' } })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  const times: string[] = []
  for (const [name, command] of [
    ['parens', 'echo ' + '('.repeat(20000)],
    ['semis', ';'.repeat(20000)],
    ['slashes', ';' + 'a/'.repeat(20000)],
    ['pipes', 'x' + '|'.repeat(20000)],
    ['assign', 'a=b '.repeat(10000)],
    ['env', 'env '.repeat(10000)],
    ['dashes', 'git ' + '-C a '.repeat(10000)],
  ] as [string, string][]) {
    const t = Date.now()
    await $.tool.call({ tool: 'Bash', command })
    times.push(`${name}=${Date.now() - t}`)
  }
  console.log(times.join(' '))
  expect(times.every(x => Number(x.split('=')[1]) < 1500)).toBe(true)
})

test('output with 100k spaces after a newline is read in linear time', async ($, on) => {
  const seen = mk({ pushOut: '\n' + ' '.repeat(100_000) + 'x' })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  const t = Date.now()
  await $.tool.call({ tool: 'Bash', command: 'git push' })
  expect(Date.now() - t).toBeLessThan(1500)
})

test('thousands of pushes in one command cost a bounded number of lookups', async ($, on) => {
  const seen = mk({ pushOut: {} })
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  seen.runs.length = 0
  await $.tool.call({ tool: 'Bash', command: 'git push -q;'.repeat(5000) })
  expect(seen.runs.filter(r => r.includes('get-url')).length).toBeLessThanOrEqual(50)
})
// ===== Round 2, fixer 1: where a quiet push went =====
// The engine for these tests: git answers per folder, remote and (with --push) push url; the
// current branch of a folder; a small file tree for git's own files; ~/.ssh/config.
type SeenF1 = { runs: string[]; logs: string[]; git?: Record<string, string>; remotes?: Record<string, string>; branch?: string; ssh?: string; pushOut?: unknown; mtime?: number }
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engF1 = (on: any, seen: SeenF1) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.id', () => ({ value: 'test-session' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_: unknown, e: unknown) => {
    seen.runs.push(JSON.stringify(e))
    const argv = ((e as { argv?: string[] }).argv ?? (e as { command?: string[] }).command ?? []) as string[]
    const text = JSON.stringify(e).split(String.fromCharCode(92, 92)).join('/')
    if (text.includes('"rev-parse"')) return seen.branch ? { value: { exitCode: 0, stdout: `${seen.branch}\n`, stderr: '' } } : { value: { exitCode: 128, stdout: '', stderr: 'fatal' } }
    // A key is "folder|remote" for the fetch url or "folder|remote|--push" for the push url.
    const key = Object.keys(seen.remotes ?? {}).find(k => {
      const [d, r, x] = k.split('|')
      return text.includes(`"${d}"`) && text.includes(`"${r}"`) && (x ? text.includes(`"${x}"`) : !text.includes('"--push"'))
    })
    void argv
    const url = key ? seen.remotes![key] : undefined
    return url ? { value: { exitCode: 0, stdout: `${url}\n`, stderr: '' } } : { value: { exitCode: 128, stdout: '', stderr: 'fatal: no such remote' } }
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
    if (path.endsWith('/.ssh/config') && seen.ssh !== undefined) return { value: seen.ssh }
    const text = seen.git?.[path]
    if (text !== undefined) return { value: text.slice(offset ?? 0, length === undefined ? undefined : (offset ?? 0) + length) }
    throw new Error('ENOENT')
  })
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ default_branch: 'main', workflow_runs: [] }) } }))
  on('tool.call', () => ({ result: seen.pushOut ?? '' }))
  return clock
}
const mkF1 = (extra: Partial<SeenF1> = {}): SeenF1 => ({ runs: [], logs: [], pushOut: '', ...extra })
const cfgF1 = (body: string) => `[core]\n\tbare = false\n${body}`
const reflogF1 = (at: number, msg: string) => `${'a'.repeat(40)} ${'b'.repeat(40)} Me <me@x> ${Math.floor(at / 1000)} +0400\t${msg}\n`
const watchedF1 = (seen: { logs: string[] }, repo = 'octo/site') => seen.logs.some(l => l.includes(`watch ${repo} (`))
const startF1 = (cwd = 'C:/repo') => ({ cwd, surface: 'desktop', isInteractive: true }) as never

// R2-T1-01: a remote with a pushurl: a push goes to the pushurl, not to the fetch url.
test('R2-F1-01 a quiet push to a remote with a pushurl watches the push url', async ($, on) => {
  const seen = mkF1({ remotes: { 'C:/repo|origin': 'https://github.com/octo/upstream.git', 'C:/repo|origin|--push': 'https://github.com/me/fork.git' } })
  engF1(on, seen)
  await $.session.start(startF1())
  await $.tool.call({ tool: 'Bash', command: 'git push -q origin feat' } as never)
  expect(watchedF1(seen, 'me/fork')).toBe(true)
  expect(watchedF1(seen, 'octo/upstream')).toBe(false)
})

// R2-T1-02: `git push` with no remote word goes where the config says, not always to origin.
const forkCfg = (extra: string) => cfgF1(`[remote "origin"]\n\turl = https://github.com/octo/upstream.git\n[remote "fork"]\n\turl = https://github.com/me/fork.git\n${extra}`)
const forkRemotes = { 'C:/repo|origin|--push': 'https://github.com/octo/upstream.git', 'C:/repo|fork|--push': 'https://github.com/me/fork.git' }
test('R2-F1-02 a bare quiet git push with nothing configured still goes to origin', async ($, on) => {
  const git = { 'C:/repo/.git/config': forkCfg(''), 'C:/repo/.git/HEAD': 'ref: refs/heads/feat\n' }
  const seen = mkF1({ git, branch: 'feat', remotes: forkRemotes })
  engF1(on, seen)
  await $.session.start(startF1())
  await $.tool.call({ tool: 'Bash', command: 'git push -q' } as never)
  expect(watchedF1(seen, 'octo/upstream')).toBe(true)
  expect(watchedF1(seen, 'me/fork')).toBe(false)
})

// R2-T1-03: a repository made inside a folder the chat already used (it took its parent's repository).
test('R2-F1-03 a repository made later inside a folder of a known repository is read', async ($, on) => {
  const git: Record<string, string> = { 'C:/repo/.git/config': cfgF1('[remote "origin"]\n\turl = https://github.com/octo/parent.git\n'), 'C:/repo/.git/HEAD': 'x' }
  const seen = mkF1({ git, mtime: NOW + 100_000 })
  const clock = engF1(on, seen)
  await $.session.start(startF1())
  await clock.advance(50)
  await $.tool.call({ tool: 'Write', file_path: 'C:/repo/proj/a.txt' } as never)
  await clock.advance(50)
  git['C:/repo/proj/.git/config'] = cfgF1('[remote "origin"]\n\turl = https://github.com/octo/site.git\n')
  git['C:/repo/proj/.git/logs/refs/remotes/origin/main'] = reflogF1(clock.now(), 'update by push')
  await $.tool.call({ tool: 'Bash', command: 'cd /c/repo/proj && python push.py' } as never)
  await clock.advance(16_000)
  expect(watchedF1(seen, 'octo/site')).toBe(true)
})

// R2-T1-04: wrappers that run a command line: cmd /c, start, Start-Process, Invoke-Expression.
const OTHER = { 'C:/other/sb|origin|--push': 'https://github.com/octo/site.git' }
const wrapped: [string, string, string][] = [
  ['Start-Process -WorkingDirectory', 'PowerShell', String.raw`Start-Process git -ArgumentList "push","-q" -WorkingDirectory C:\other\sb -Wait -NoNewWindow`],
  ['Start-Process -ArgumentList -C dir', 'PowerShell', String.raw`Start-Process git -ArgumentList "-C","C:\other\sb","push","-q" -Wait -NoNewWindow`],
  ['Start-Process -FilePath and a shortened -Work', 'PowerShell', String.raw`Start-Process -FilePath git.exe -Args "push -q" -Work C:\other\sb`],
  ['cmd /c cd /d', 'PowerShell', String.raw`cmd /c "cd /d C:\other\sb && git push -q origin x"`],
  ['cmd /c git -C', 'PowerShell', String.raw`cmd /c git -C C:\other\sb push -q origin x`],
  ['cmd /c start /wait /d', 'PowerShell', String.raw`cmd /c start /wait /d C:\other\sb git push -q origin x`],
  ['cmd /c start "title" /d', 'PowerShell', String.raw`cmd /c start "push" /d C:\other\sb git push -q origin x`],
  ['cmd.exe //C from bash', 'Bash', 'cmd.exe //C "git -C C:\\\\other\\\\sb push -q origin x"'],
  ['Invoke-Expression', 'PowerShell', String.raw`Invoke-Expression "Set-Location C:\other\sb; git push -q origin x"`],
  ['iex', 'PowerShell', String.raw`iex 'git -C C:/other/sb push -q origin x'`],
]
for (const [name, tool, command] of wrapped) {
  test(`R2-F1-04 a quiet push through ${name} is found`, async ($, on) => {
    const seen = mkF1({ remotes: OTHER })
    engF1(on, seen)
    await $.session.start(startF1())
    await $.tool.call({ tool, command } as never)
    expect(watchedF1(seen)).toBe(true)
  })
}

for (const [name, command] of [
  ['a dry run through cmd', 'cmd /c "git -C C:\\other\\sb push --dry-run origin x"'],
  ['text only through cmd', 'cmd /c echo git push origin x'],
  ['an option of the program started by Start-Process', 'Start-Process notepad -ArgumentList "-q" -WorkingDirectory C:\\other\\sb'],
  ['a start of another program', 'cmd /c start /d C:\\other\\sb notepad x.txt'],
] as const) {
  test(`R2-F1-04 ${name} is no push`, async ($, on) => {
    const seen = mkF1({ remotes: OTHER })
    engF1(on, seen)
    await $.session.start(startF1())
    await $.tool.call({ tool: 'PowerShell', command } as never)
    expect(watchedF1(seen)).toBe(false)
  })
}

// R2-T1-05: a script named by its full path pushes from its own clone.
for (const [name, command] of [
  ['python with a script path', 'python C:/other/sb/tools/push_quiet.py'],
  ['bash with a script path in git bash form', 'bash /c/other/sb/tools/push.sh'],
] as const) {
  test(`R2-F1-05 a quiet push by ${name} is found in the clone's reflog`, async ($, on) => {
    const git: Record<string, string> = { 'C:/other/sb/.git/config': cfgF1('[remote "origin"]\n\turl = https://github.com/octo/site.git\n'), 'C:/other/sb/.git/HEAD': 'x' }
    const seen = mkF1({ git, mtime: NOW + 100_000 })
    const clock = engF1(on, seen)
    await $.session.start(startF1())
    await clock.advance(100)
    git['C:/other/sb/.git/logs/refs/remotes/origin/x'] = reflogF1(clock.now(), 'update by push')
    await $.tool.call({ tool: 'Bash', command } as never)
    await clock.advance(16_000)
    expect(watchedF1(seen)).toBe(true)
  })
}

test('R2-F1-05 paths of a command that are no repository cost no timer work', async ($, on) => {
  const seen = mkF1({ git: { 'C:/zzz/x.txt': '' } })
  engF1(on, seen)
  await $.session.start(startF1())
  await $.tool.call({ tool: 'Bash', command: 'cat C:/zzz/nothing/here.txt /c/zzz/more' } as never)
  expect(seen.logs.length).toBe(0)
})

// R2-T1-06: an ssh alias from ~/.ssh/config that does not say github.com.
const SSH = 'Host github-work\n  HostName github.com\n  User git\n\nHost *\n  ServerAliveInterval 30\n'
test('R2-F1-06 a host the ssh config does not tie to github.com is not GitHub', async ($, on) => {
  const seen = mkF1({ pushOut: 'To git@gitlab-work:octo/site.git\n   37846b8..5b191de  main -> main\n', ssh: SSH })
  engF1(on, seen)
  await $.session.start(startF1())
  await $.tool.call({ tool: 'Bash', command: 'git push' } as never)
  expect(watchedF1(seen)).toBe(false)
})
// ---- Round 3, fixer 1: pushes of several refs, tags, [skip ci] ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engR3 = (on: any, seen: { urls: string[]; logs: string[]; pushOut: unknown; isError?: boolean; runList?: (now: number) => unknown[] }) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.id', () => ({ value: 'test-session' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.list', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    if (!(e as { path: string }).path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    const url = String((e as { url?: string }).url ?? '')
    seen.urls.push(url)
    const body = /\/jobs/.test(url)
      ? { jobs: [] }
      : { default_branch: 'main', full_name: 'octo/site', workflow_runs: seen.runList ? seen.runList(clock.now()) : [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('tool.call', () => ({ result: seen.pushOut, ...(seen.isError ? { isError: true } : {}) }))
  return clock
}
const mkR3 = (extra: Record<string, unknown> = {}) => ({ urls: [] as string[], logs: [] as string[], pushOut: '' as unknown, ...extra })
const watchedR3 = (seen: { logs: string[] }) => seen.logs.some(l => l.includes('watch octo/site ('))
const sawRunR3 = (seen: { logs: string[] }, id: number) => seen.logs.some(l => l.includes(`#${id}`))
const runR3 = (branch: string, id: number) => (now: number) => ({ id, name: 'ping', event: 'push', head_branch: branch, head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'https://github.com/x', created_at: new Date(now).toISOString(), run_started_at: new Date(now).toISOString() })
const startR3 = { cwd: 'C:/repo', surface: 'desktop', isInteractive: true } as never

// R3-T1-01: one push of several refs: GitHub starts a run per ref, the runs of all show.
test('R3-F1-01 a push of two branches shows the runs of both', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n * [new branch]      r3-a -> r3-a\n * [new branch]      r3-b -> r3-b'
  const seen = mkR3({ pushOut: out, runList: (n: number) => [runR3('r3-b', 202)(n), runR3('r3-a', 201)(n)] })
  const clock = engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: 'git push origin r3-a r3-b' } as never)
  await clock.advance(6000)
  expect([sawRunR3(seen, 201), sawRunR3(seen, 202)]).toEqual([true, true])
})

test('R3-F1-01 a branch and a tag in one push show the runs of both', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main\n * [new tag]         v1 -> v1'
  const seen = mkR3({ pushOut: out, runList: (n: number) => [runR3('v1', 302)(n), runR3('main', 301)(n)] })
  const clock = engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: 'git push --follow-tags' } as never)
  await clock.advance(6000)
  expect([sawRunR3(seen, 301), sawRunR3(seen, 302)]).toEqual([true, true])
})

test('R3-F1-01 a push of one branch still ignores the runs of another', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main'
  const seen = mkR3({ pushOut: out, runList: (n: number) => [runR3('other', 502)(n), runR3('main', 501)(n)] })
  const clock = engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' } as never)
  await clock.advance(6000)
  expect([sawRunR3(seen, 501), sawRunR3(seen, 502)]).toEqual([true, false])
})

// R3-T1-02: -v prints "[up to date]" for a branch next to a tag that was pushed.
test('R3-F1-02 git push -v with an up-to-date branch and a new tag is watched', async ($, on) => {
  const out = 'Pushing to https://github.com/octo/site.git\nTo https://github.com/octo/site.git\n = [up to date]      main -> main\n * [new tag]         v2 -> v2\nupdating local tracking ref'
  const seen = mkR3({ pushOut: out })
  engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: 'git push -v origin main v2' } as never)
  expect(watchedR3(seen)).toBe(true)
})

test('R3-F1-02 git push -v with nothing but an up-to-date branch is not watched', async ($, on) => {
  const out = 'Pushing to https://github.com/octo/site.git\nTo https://github.com/octo/site.git\n = [up to date]      main -> main'
  const seen = mkR3({ pushOut: out })
  engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: 'git push -v origin main' } as never)
  expect(watchedR3(seen)).toBe(false)
})

// R3-T1-03: [new reference] (refs/notes/x) is not a branch.
test('R3-F1-03 a pushed notes ref is not taken for a branch', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n * [new reference]   HEAD -> refs/notes/x'
  const seen = mkR3({ pushOut: out })
  const clock = engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: 'git push origin HEAD:refs/notes/x' } as never)
  await clock.advance(3500)
  expect(watchedR3(seen)).toBe(true)
  expect(seen.urls.some(u => u.includes('sha=refs%2Fnotes'))).toBe(false)
})

// R3-T1-04: a forced tag move is "t [tag update]".
test('R3-F1-04 a forced tag update printed by a script is a push', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n t [tag update]      v1 -> v1  (forced update)'
  const seen = mkR3({ pushOut: out })
  engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: './release.sh' } as never)
  expect(watchedR3(seen)).toBe(true)
})

// R3-T1-05: a commit marked [skip ci] in the same command: no 150 s wait for a run.
test('R3-F1-05 a shell push of a [skip ci] commit stops polling soon', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main'
  const seen = mkR3({ pushOut: out })
  const clock = engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "docs [skip ci]" && git push origin main' } as never)
  await clock.advance(30000)
  const polls = () => seen.urls.filter(u => u.includes('/actions/runs?')).length
  const before = polls()
  await clock.advance(30000)
  expect(polls()).toBe(before)
})

test('R3-F1-05 a shell push of a normal commit keeps polling for the grace', async ($, on) => {
  const out = 'To https://github.com/octo/site.git\n   37846b8..5b191de  main -> main'
  const seen = mkR3({ pushOut: out })
  const clock = engR3(on, seen)
  await $.session.start(startR3)
  await $.tool.call({ tool: 'Bash', command: 'git commit -m "docs" && git push origin main' } as never)
  await clock.advance(30000)
  const polls = () => seen.urls.filter(u => u.includes('/actions/runs?')).length
  const before = polls()
  await clock.advance(30000)
  expect(polls()).toBeGreaterThan(before)
})

// ---- R4-F1: PowerShell decoration of the To line, script dry runs, ${name} variables ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engR4 = (on: any, seen: { urls: string[]; logs: string[]; pushOut: unknown; isError?: boolean; runList?: (now: number) => unknown[] }) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.id', () => ({ value: 'test-session' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({ value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.list', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    if (!(e as { path: string }).path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    const url = String((e as { url?: string }).url ?? '')
    seen.urls.push(url)
    const body = /\/jobs/.test(url)
      ? { jobs: [] }
      : { default_branch: 'main', full_name: 'octo/site', workflow_runs: seen.runList ? seen.runList(clock.now()) : [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('tool.call', (_: unknown, e: unknown) => ({ result: typeof seen.pushOut === 'function' ? (seen.pushOut as (e: unknown) => unknown)(e) : seen.pushOut, ...(seen.isError ? { isError: true } : {}) }))
  return clock
}
const mkR4 = (extra: Record<string, unknown> = {}) => ({ urls: [] as string[], logs: [] as string[], pushOut: '' as unknown, ...extra })
const watchedR4 = (seen: { logs: string[] }) => seen.logs.some(l => l.includes('watch octo/site ('))
const sawRunR4 = (seen: { logs: string[] }, id: number) => seen.logs.some(l => l.includes(`#${id}`))
const runR4 = (branch: string, id: number) => (now: number) => ({ id, name: 'ping', event: 'push', head_branch: branch, head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'https://github.com/x', created_at: new Date(now).toISOString(), run_started_at: new Date(now).toISOString() })
const startR4 = { cwd: 'C:/repo', surface: 'desktop', isInteractive: true } as never


// ---- quiet shapes with a named remote 'fork' (octo/fork) ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engQ4 = (on: any, seen: { urls: string[]; logs: string[] }) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.id', () => ({ value: 'test-session' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_: unknown, e: unknown) => {
    const t = JSON.stringify(e)
    if (/"fork"/.test(t) && /get-url/.test(t)) return { value: { exitCode: 0, stdout: 'https://github.com/octo/fork.git\n', stderr: '' } }
    return { value: { exitCode: 0, stdout: 'https://github.com/octo/origin.git\n', stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => { throw new Error('ENOENT') })
  on('fs.list', () => { throw new Error('ENOENT') })
  on('fs.write', (_: unknown, e: unknown) => { seen.logs.push(JSON.stringify(e).slice(-200)); return { value: undefined } })
  on('fs.read', (_: unknown, e: unknown) => {
    if (!(e as { path: string }).path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    seen.urls.push(String((e as { url?: string }).url ?? ''))
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ default_branch: 'main', workflow_runs: [] }) } }
  })
  on('tool.call', () => ({ result: '' }))
}
const REALPS4: Record<string,string> = {"ps_two": "git : To https://github.com/octo/site.git\nAt line:1 char:484\n+ ... .PSVersion.ToString(); $o = git push loc cap:ps1 cap:ps2 2>&1 | Out-S ...\n+                                 ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\n    + CategoryInfo          : NotSpecified: (To https://github.com/octo/site.git:String) [], RemoteException\n    + FullyQualifiedErrorId : NativeCommandError\n \n * [new branch]      cap -> ps1\n * [new branch]      cap -> ps2\n\n", "ps_utd": "git : Everything up-to-date\nAt line:1 char:455\n+ ... tchpad\\ghd\\r4-t1\\sb'; $c='..\\cap'; (git push loc cap:ps1 2>&1 | Out-S ...\n+                                         ~~~~~~~~~~~~~~~~~~~~~~~~~\n    + CategoryInfo          : NotSpecified: (Everything up-to-date:String) [], RemoteException\n    + FullyQualifiedErrorId : NativeCommandError\n \n\n", "ps_rej": "git : To https://github.com/octo/site.git\nAt line:1 char:578\n+ ... t reset -q --hard HEAD~1 2>$null; (git push loc HEAD:ps1 2>&1 | Out-S ...\n+                                        ~~~~~~~~~~~~~~~~~~~~~~~~~~\n    + CategoryInfo          : NotSpecified: (To https://github.com/octo/site.git:String) [], RemoteException\n    + FullyQualifiedErrorId : NativeCommandError\n \n ! [rejected]        HEAD -> ps1 (non-fast-forward)\nerror: failed to push some refs to 'https://github.com/octo/site.git'\nhint: Updates were rejected because a pushed branch tip is behind its remote\nhint: counterpart. Check out this branch and integrate the remote changes\nhint: (e.g. 'git pull ...') before pushing again.\nhint: See the 'Note about fast-forwards' in 'git push --help' for details.\n\n", "ps_tag_br": "git : To https://github.com/octo/site.git\nAt line:1 char:798\n+ ... _tags_utd.txt\"; git tag t3; (git push --tags loc cap:ps9 2>&1 | Out-S ...\n+                                  ~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~\n    + CategoryInfo          : NotSpecified: (To https://github.com/octo/site.git:String) [], RemoteException\n    + FullyQualifiedErrorId : NativeCommandError\n \n * [new branch]      cap -> ps9\n * [new tag]         t3 -> t3\n\n"}
test('R4-F1 RPS1 real PowerShell 5.1 output (2>&1, not piped) of a push of two branches shows both runs', async ($, on) => {
  const seen = mkR4({ pushOut: REALPS4.ps_two, runList: (n: number) => [runR4('ps2', 202)(n), runR4('ps1', 201)(n)] })
  const clock = engR4(on, seen)
  await $.session.start(startR4)
  await $.tool.call({ tool: 'PowerShell', command: 'git push origin cap:ps1 cap:ps2 2>&1' } as never)
  await clock.advance(6000)
  expect([sawRunR4(seen, 201), sawRunR4(seen, 202)]).toEqual([true, true])
})
test('R4-F1 RPS2 real PowerShell 5.1 output of a branch and a tag shows both runs', async ($, on) => {
  const seen = mkR4({ pushOut: REALPS4.ps_tag_br, runList: (n: number) => [runR4('t3', 202)(n), runR4('ps9', 201)(n)] })
  const clock = engR4(on, seen)
  await $.session.start(startR4)
  await $.tool.call({ tool: 'PowerShell', command: 'git push --tags origin cap:ps9 2>&1' } as never)
  await clock.advance(6000)
  expect([sawRunR4(seen, 201), sawRunR4(seen, 202)]).toEqual([true, true])
})

test('R4-F1 a decorated To line indented by another program still sees two refs', async ($, on) => {
  const out = '  git : To https://github.com/octo/site.git\n * [new branch]      r4-a -> r4-a\n * [new branch]      r4-b -> r4-b\n'
  const seen = mkR4({ pushOut: out, runList: (n: number) => [runR4('r4-b', 202)(n), runR4('r4-a', 201)(n)] })
  const clock = engR4(on, seen)
  await $.session.start(startR4)
  await $.tool.call({ tool: 'Bash', command: 'git push origin r4-a r4-b 2>&1 | sed "s/^/  /"' } as never)
  await clock.advance(6000)
  expect([sawRunR4(seen, 201), sawRunR4(seen, 202)]).toEqual([true, true])
})

test('R4-F1 a decorated single-branch push still ignores another branch', async ($, on) => {
  const out = 'git : To https://github.com/octo/site.git\nAt line:1 char:1\n \n   37846b8..5b191de  main -> main\n'
  const seen = mkR4({ pushOut: out, runList: (n: number) => [runR4('other', 502)(n), runR4('main', 501)(n)] })
  const clock = engR4(on, seen)
  await $.session.start(startR4)
  await $.tool.call({ tool: 'PowerShell', command: 'git push origin main 2>&1' } as never)
  await clock.advance(6000)
  expect([sawRunR4(seen, 501), sawRunR4(seen, 502)]).toEqual([true, false])
})

for (const [tool, command, dry] of [
  ['Bash', './release.sh --dry-run', true],
  ['Bash', 'python tools/publish.py --dry-run', true],
  ['Bash', 'npm run release -- --dry-run', true],
  ['Bash', 'make release DRY_RUN=1', true],
  ['Bash', 'DRY_RUN=1 ./release.sh', true],
  ['PowerShell', '.\\release.ps1 -WhatIf', true],
  ['PowerShell', '.\\release.ps1 -DryRun', true],
  ['Bash', 'DRY_RUN=1 git push origin x', false],
  ['Bash', 'git commit --dry-run -m x; git push origin x', false],
  ['Bash', './release.sh', false],
] as [string, string, boolean][]) {
  test(`R4-F1 DR ${command}: ${dry ? 'no watch' : 'watch'}`, async ($, on) => {
    const seen = mkR4({ pushOut: 'To https://github.com/octo/site.git\n * [new branch]      x -> x\n' })
    engR4(on, seen)
    await $.session.start(startR4)
    await $.tool.call({ tool, command } as never)
    expect(watchedR4(seen)).toBe(!dry)
  })
}

for (const command of ['r=fork; git push -q ${r} main', 'r=fork; git push -q "${r}" main', 'r=fork; git push -q "$r" main', 'u=https://github.com/octo/fork.git; git push -q "${u}" main']) {
  test(`R4-F1 VAR ${command} names the remote fork`, async ($, on) => {
    const seen = { urls: [] as string[], logs: [] as string[] }
    engQ4(on, seen)
    await $.session.start(startR4)
    await $.tool.call({ tool: 'Bash', command } as never)
    expect(seen.logs.some(l => l.includes('watch octo/fork ('))).toBe(true)
  })
}

test('R4-F1 VAR a PowerShell ${name} variable names the remote', async ($, on) => {
  const seen = { urls: [] as string[], logs: [] as string[] }
  engQ4(on, seen)
  await $.session.start(startR4)
  await $.tool.call({ tool: 'PowerShell', command: '$r = "fork"; git push -q ${r} main' } as never)
  expect(seen.logs.some(l => l.includes('watch octo/fork ('))).toBe(true)
})
