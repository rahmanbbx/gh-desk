import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.now()
type Seen = { runs: string[]; opens: number; logs: string[]; out: unknown; isError?: boolean; fail?: boolean }

// Fake engine: `git -C <dir> remote get-url <remote>` answers github.com/octo/<last folder of dir> (the chat root C:/repo answers octo/root).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engine = (on: any, seen: Seen) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  mock.clock(on, { now: NOW })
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
    const argv = ((e as { argv?: string[] }).argv ?? []) as string[]
    seen.runs.push(JSON.stringify(argv))
    if (seen.fail) return { value: { exitCode: 128, stdout: '', stderr: 'fatal' } }
    const i = argv.indexOf('-C')
    const dir = i >= 0 ? argv[i + 1]! : ''
    if (/[$~]|\.\.|\/-$|\\$/.test(dir) || /core\.|user\./.test(dir)) return { value: { exitCode: 128, stdout: '', stderr: 'fatal' } }
    const seg = dir.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || 'x'
    const name = dir === 'C:/repo' ? 'root' : seg.replace(/ /g, '_')
    return { value: { exitCode: 0, stdout: `https://github.com/octo/${name}.git\n`, stderr: '' } }
  })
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
    const path = (e as { path: string }).path.replace(/\\/g, '/')
    if (!path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ default_branch: 'main', full_name: 'octo/app', workflow_runs: [] }) } }))
  on('tool.call', () => ({ result: seen.out, isError: seen.isError }))
}

const toOut = (repo: string) => `To https://github.com/octo/${repo}.git\n   37846b8..5b191de  main -> main\n`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function run(on: any, $: any, cmd: string, o: Partial<Seen> = {}) {
  const seen: Seen = { runs: [], opens: 0, logs: [], out: '', ...o }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: cmd })
  const watched = [...new Set(seen.logs.map(l => /watch (\S+) \(/.exec(l)?.[1]).filter((x): x is string => !!x))]
  const asked = seen.runs.filter(r => r.includes('get-url')).map(r => (JSON.parse(r) as string[])[2]!)
  return { seen, watched, asked }
}

// ---- Loud pushes dropped by the idle rule / isError ----
for (const cmd of ['git push 2>&1 | tail -n 5', 'git push origin main && git log -n 3', 'git push origin main; echo -n done']) {
  test(`-n of another command is not a dry run: ${cmd}`, async ($, on) => {
    const r = await run(on, $, cmd, { out: { stdout: toOut('app'), stderr: '' } })
    expect(r.watched).toContain('octo/app')
  })
}
test('-vn / -nv are dry runs (git prints the ref lines too)', async ($, on) => {
  const r = await run(on, $, 'git push -vn origin main', { out: { stdout: toOut('app'), stderr: '' } })
  expect(r.watched).toEqual([])
})
test('a push that succeeded, then a later command in the chain failed (isError)', async ($, on) => {
  const r = await run(on, $, 'git push origin main && gh run watch --exit-status', { isError: true, out: { stdout: toOut('app') + 'X build failed', stderr: '' } })
  expect(r.watched).toContain('octo/app')
})
test('git push; echo hides the failure: auth error is not a push', async ($, on) => {
  const r = await run(on, $, 'git push origin main; echo "exit=$?"', { out: { stdout: '', stderr: "fatal: Authentication failed for 'https://github.com/octo/app.git/'\n" } })
  expect(r.watched).toEqual([])
  expect(r.seen.opens).toBe(0)
})
test('git push || true with a 403 is not a push', async ($, on) => {
  const r = await run(on, $, 'git push origin main || true', { out: { stdout: '', stderr: "remote: Permission to octo/app.git denied to u.\nfatal: unable to access 'https://github.com/octo/app.git/': The requested URL returned error: 403\n" } })
  expect(r.watched).toEqual([])
})
test('two pushes, two repositories: both watched', async ($, on) => {
  const r = await run(on, $, 'git -C a push; git -C b push', { out: { stdout: toOut('a') + toOut('b'), stderr: '' } })
  expect(r.watched.sort()).toEqual(['octo/a', 'octo/b'])
})
test('for loop pushing two repositories: both watched', async ($, on) => {
  const r = await run(on, $, 'for d in a b; do git -C $d push; done', { out: { stdout: toOut('a') + toOut('b'), stderr: '' } })
  expect(r.watched.sort()).toEqual(['octo/a', 'octo/b'])
})

// ---- False alarms ----
test('git push --help is not a push', async ($, on) => {
  const r = await run(on, $, 'git push --help')
  expect(r.seen.opens).toBe(0)
})
test('a script written with a heredoc is not a push', async ($, on) => {
  const r = await run(on, $, "cat > deploy.sh <<'EOF'\n#!/bin/bash\ngit push origin main\nEOF")
  expect(r.seen.opens).toBe(0)
})
test('a function definition is not a push', async ($, on) => {
  const r = await run(on, $, 'deploy() { git push -q origin main; }')
  expect(r.seen.opens).toBe(0)
})
for (const cmd of ['echo "run: gh workflow run ci.yml"', 'grep -rn "gh workflow run" docs/', 'git commit -m "docs: use gh run rerun 123"', "cat > README.md <<'EOF'\nTrigger: gh workflow run ci.yml\nEOF"]) {
  test(`gh workflow text inside quotes / a heredoc is not a dispatch: ${cmd.slice(0, 30)}`, async ($, on) => {
    const r = await run(on, $, cmd)
    expect(r.seen.opens).toBe(0)
  })
}
test('cp -R a/b is not a repository (-R fallback of repoInText)', async ($, on) => {
  const r = await run(on, $, 'cp -R src/lib dist && git push -q origin main', { fail: true })
  expect(r.watched).not.toContain('src/lib')
})

// ---- Wrong folder / wrong repository ----
test('git -c k=v commit && git push: -c is not -C', async ($, on) => {
  const r = await run(on, $, 'git -c user.name=Rahman -c user.email=a@b.c commit -m x && git push -q origin main')
  expect(r.watched).toEqual(['octo/root'])
})
test('git -c k=v -C dir push uses dir', async ($, on) => {
  const r = await run(on, $, 'git -c core.pager=cat -C /c/work/app push -q origin main')
  expect(r.watched).toEqual(['octo/app'])
})
test('git --no-pager -C dir push uses dir', async ($, on) => {
  const r = await run(on, $, 'git --no-pager -C /c/work/app push -q origin main')
  expect(r.watched).toEqual(['octo/app'])
})
test('--git-dir / --work-tree name the folder', async ($, on) => {
  const r = await run(on, $, 'git --git-dir=/c/work/app/.git --work-tree=/c/work/app push -q origin main')
  expect(r.watched).toEqual(['octo/app'])
})
test('GIT_DIR env names the folder', async ($, on) => {
  const r = await run(on, $, 'GIT_DIR=/c/work/app/.git git push -q origin main')
  expect(r.watched).toEqual(['octo/app'])
})
test('-C of an earlier fetch is not the push folder', async ($, on) => {
  const r = await run(on, $, 'git -C /c/other fetch && git push -q origin main')
  expect(r.watched).toEqual(['octo/root'])
})
test('cd in a subshell does not move the push', async ($, on) => {
  const r = await run(on, $, '(cd /c/other && make build); git push -q origin main')
  expect(r.watched).toEqual(['octo/root'])
})
test('cd in $( ) does not move the push', async ($, on) => {
  const r = await run(on, $, 'x=$(cd /c/other && pwd); git push -q origin main')
  expect(r.watched).toEqual(['octo/root'])
})
test('cd /c/work && cd app: relative cd adds up', async ($, on) => {
  const r = await run(on, $, 'cd /c/work && cd app && git push -q origin main')
  expect(r.watched).toEqual(['octo/app'])
  expect(r.asked).toContain('C:/work/app')
})
test('cd /c/work && git -C app push: -C is relative to the cd', async ($, on) => {
  const r = await run(on, $, 'cd /c/work && git -C app push -q origin main')
  expect(r.asked).toContain('C:/work/app')
})
test('cd sub && cd .. returns to the chat root', async ($, on) => {
  const r = await run(on, $, 'cd web && npm run build && cd .. && git push -q origin main')
  expect(r.watched).toEqual(['octo/root'])
})
test('cd after then / do / else is read', async ($, on) => {
  const r = await run(on, $, 'if true; then cd /c/work/app && git push -q origin main; fi')
  expect(r.watched).toEqual(['octo/app'])
})
test('cd -P dir', async ($, on) => {
  const r = await run(on, $, 'cd -P /c/work/app && git push -q origin main')
  expect(r.watched).toEqual(['octo/app'])
})
test('cd with an escaped space', async ($, on) => {
  const r = await run(on, $, 'cd /c/work/my\\ app && git push -q origin main')
  expect(r.asked).toContain('C:/work/my app')
})
test('cd $VAR (unknown folder) is not guessed as the chat root repository', async ($, on) => {
  const r = await run(on, $, 'for d in /c/w/a /c/w/b; do cd $d; git push -q; done')
  expect(r.watched).not.toContain('octo/root')
})
test('cd "$(git rev-parse --show-toplevel)" is not a relative path', async ($, on) => {
  const r = await run(on, $, 'cd "$(git rev-parse --show-toplevel)" && git push -q origin main')
  expect(r.asked.some(a => a.includes('$'))).toBe(false)
})
test('quiet push to a URL names that repository, not the root origin', async ($, on) => {
  const r = await run(on, $, 'git push -q https://github.com/octo/site.git main')
  expect(r.watched).not.toContain('octo/root')
})
test('push to another remote asks for that remote, not origin', async ($, on) => {
  const r = await run(on, $, 'git push -q fork feature')
  const asked = r.seen.runs.filter(x => x.includes('get-url'))
  expect(asked.some(x => x.includes('"fork"'))).toBe(true)
})
test('GH_REPO names the repository of a dispatch', async ($, on) => {
  const r = await run(on, $, 'GH_REPO=octo/site gh workflow run ci.yml')
  expect(r.watched).toEqual(['octo/site'])
})

// ---- Missed quiet pushes (command text only; reflog may rescue some in real use) ----
const MISSED: Array<[string, string]> = [
  ['else', 'if make test; then echo ok; else git push -q origin main; fi'],
  ['if condition', 'if git push -q origin main; then echo ok; fi'],
  ['negation', '! git push -q origin main'],
  ['timeout', 'timeout 60 git push -q origin main'],
  ['nohup', 'nohup git push -q origin main > /dev/null 2>&1 &'],
  ['exec', 'exec git push -q origin main'],
  ['sudo', 'sudo git push -q origin main'],
  ['xargs', 'echo main | xargs -I{} git push -q origin {}'],
  ['backticks', 'x=`git push -q origin main`'],
  ['case arm', 'case $x in a) git push -q origin main ;; esac'],
  ['VAR then time', 'FOO=1 time git push -q origin main'],
  ['git -p', 'git -p push -q origin main'],
  ['env -i', 'env -i git push -q origin main'],
  ['continuation after -c', 'git -c core.x=1 \\\n  push -q origin main'],
  ['quoted git.exe', '"/c/Program Files/Git/cmd/git.exe" push -q origin main'],
  ['bash -c', 'bash -c "git push -q origin main"'],
  ['comment apostrophe then a quote', "# Push (don't force)\ngit push -q origin main && echo 'pushed'"],
  ['heredoc apostrophe then a quote', "git commit -F - <<'EOF'\nIt's fixed\nEOF\ngit push -q origin main && echo 'ok'"],
]
for (const [name, cmd] of MISSED) {
  test(`quiet push noticed: ${name}`, async ($, on) => {
    const r = await run(on, $, cmd)
    expect(r.watched).toEqual(['octo/root'])
  })
}


// ---- Speed ----
test('a 128 KB heredoc is read in under 2 s', async ($, on) => {
  const cmd = "cat > bundle.js <<'EOF'\n" + 'a;'.repeat(64000) + '\nEOF'
  const t0 = Date.now()
  await run(on, $, cmd)
  expect(Date.now() - t0).toBeLessThan(2000)
})

// ---- PowerShell and mixed cases the reader must keep ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function runPs(on: any, $: any, cmd: string, o: Partial<Seen> = {}) {
  const seen: Seen = { runs: [], opens: 0, logs: [], out: '', ...o }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'PowerShell', command: cmd })
  const watched = [...new Set(seen.logs.map(l => /watch (\S+) \(/.exec(l)?.[1]).filter((x): x is string => !!x))]
  const asked = seen.runs.filter(r => r.includes('get-url')).map(r => (JSON.parse(r) as string[])[2]!)
  return { seen, watched, asked }
}
test('PowerShell: Set-Location then a quiet push', async ($, on) => {
  const r = await runPs(on, $, 'Set-Location C:\\work\\app; git push -q origin main')
  expect(r.watched).toEqual(['octo/app'])
})
test('PowerShell: a push in an if block, and & git.exe', async ($, on) => {
  const r = await runPs(on, $, 'git commit -m x; if ($?) { & "C:\\Program Files\\Git\\cmd\\git.exe" push -q origin main }')
  expect(r.watched).toEqual(['octo/root'])
})
test('PowerShell: a function body is not run, a here-string is text', async ($, on) => {
  const r = await runPs(on, $, "function Deploy { git push -q origin main }\n$t = @'\ngit push -q origin main\n'@")
  expect(r.seen.opens).toBe(0)
})
test('a sensible chain: build in a subfolder, come back, push', async ($, on) => {
  const r = await run(on, $, '(cd web && npm run build) && git push -q origin main')
  expect(r.watched).toEqual(['octo/root'])
})
test('a push after cd /c/work then cd app && cd .. is the work folder', async ($, on) => {
  const r = await run(on, $, 'cd /c/work && cd app && cd .. && git push -q origin main')
  expect(r.asked).toContain('C:/work')
})
test('a loud push to a loud repository still names it from the output', async ($, on) => {
  const r = await run(on, $, 'cd /c/other && git push origin main', { out: { stdout: toOut('site'), stderr: '' } })
  expect(r.watched).toEqual(['octo/site'])
})
test('a partly failed push (isError) still watches the repository it updated', async ($, on) => {
  const r = await run(on, $, 'git push origin main feat', {
    isError: true,
    out: { stdout: '', stderr: 'To https://github.com/octo/app.git\n   37846b8..5b191de  main -> main\n ! [rejected]        feat -> feat (fetch first)\nerror: failed to push some refs\n' },
  })
  expect(r.watched).toEqual(['octo/app'])
})
test('a failed push (isError) with only rejected refs watches nothing', async ($, on) => {
  const r = await run(on, $, 'git push origin main', {
    isError: true,
    out: { stdout: '', stderr: 'To https://github.com/octo/app.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs\n' },
  })
  expect(r.watched).toEqual([])
})
test('a rejected block and a good block of two pushes: only the good one', async ($, on) => {
  const out = 'To https://github.com/octo/a.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs\n' + toOut('b')
  const r = await run(on, $, 'git -C a push; git -C b push', { out: { stdout: out, stderr: '' } })
  expect(r.watched).toEqual(['octo/b'])
})
test('a dry run next to a real push still watches the real one', async ($, on) => {
  const r = await run(on, $, 'git push -n origin x; git push origin main', { out: { stdout: toOut('app'), stderr: '' } })
  expect(r.watched).toEqual(['octo/app'])
})
test('-o takes a value, so -o ci.skip -n is still a dry run', async ($, on) => {
  const r = await run(on, $, 'git push -o ci.skip -n origin main', { out: { stdout: toOut('app'), stderr: '' } })
  expect(r.watched).toEqual([])
})
test('a quoted remote URL after push names that repository', async ($, on) => {
  const r = await run(on, $, 'git push -q "git@github.com:octo/site.git" main')
  expect(r.watched).toEqual(['octo/site'])
})
test('an echo with quoted rerun text then a real rerun is one dispatch', async ($, on) => {
  const r = await run(on, $, 'echo "gh run rerun 1"; gh run rerun 7 -R octo/app')
  expect(r.watched).toEqual(['octo/app'])
})
test('a dispatch through curl still counts', async ($, on) => {
  const r = await run(on, $, 'curl -X POST https://api.github.com/repos/octo/site/actions/workflows/ci.yml/dispatches -d "{}"')
  expect(r.watched).toEqual(['octo/site'])
})
test('a 320 KB command without a heredoc is read in under 2 s', async ($, on) => {
  const t0 = Date.now()
  await run(on, $, 'f(x);'.repeat(64000))
  expect(Date.now() - t0).toBeLessThan(2000)
})

// ---- Round 2, fixer 3: PowerShell forms the reader missed ----
const ROOT = ['octo/root']
const PS_WATCH: Array<[string, string, string[]]> = [
  // R2-T3-01 block comments
  ['apostrophe in block comment', "<# Don't forget the tag #>\ngit push -q origin main", ROOT],
  ['apostrophe in multiline block comment', "<#\n.SYNOPSIS\n  It's the deploy\n#>\ngit push -q origin main", ROOT],
  ['quote in block comment', '<# say "hi #>\ngit push -q origin main', ROOT],
  ['a one-line block comment, then a push', 'Get-Date <# git push #>; git push -q origin main', ROOT],
  ['multiline block comment holding git push', '<#\n.SYNOPSIS\n  git push -q origin main\n#>\nGet-Date', []],
  // R2-T3-02 and 07: assignments
  ['assign result', '$r = git push -q origin main', ROOT],
  ['assign result, no spaces', '$r=git push -q origin main', ROOT],
  ['assign out 2>&1', '$out = git push origin main 2>&1\nif ($LASTEXITCODE -ne 0) { throw $out }', ROOT],
  ['assign in foreach', 'foreach ($i in 1..2) { $o = git push -q origin main }', ROOT],
  ['assign with cd', 'Set-Location C:\\work\\app; $o = git push -q origin main', ['octo/app']],
  ['dir variable still works', '$d = "C:\\work\\app"; git -C $d push -q', ['octo/app']],
  // R2-T3-03 hashtable
  ['hashtable before url', 'Invoke-RestMethod -Headers @{Authorization="Bearer x"} -Method Post -Uri https://api.github.com/repos/octo/app/actions/workflows/ci.yml/dispatches -Body "{}"', ['octo/app']],
  ['multiline hashtable before url', 'Invoke-RestMethod -Headers @{\n  Authorization = "Bearer x"\n  Accept = \'a}b\'\n} -Method Post -Uri https://api.github.com/repos/octo/app/actions/workflows/ci.yml/dispatches', ['octo/app']],
  // R2-T3-05 repository of a dispatch
  ['gh -f with a github url', 'gh workflow run deploy.yml -f source=https://github.com/other/lib', ROOT],
  ['gh -R with a github url', 'gh workflow run deploy.yml -R https://github.com/other/lib', ['other/lib']],
  ['dispatch var repo known', '$repo = "octo/other"; Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/$repo/actions/workflows/ci.yml/dispatches"', ['octo/other']],
  ['dispatch var repo unknown', 'Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/$repo/actions/workflows/ci.yml/dispatches"', []],
  // R2-T3-06 delete-only pushes
  ['delete quiet', 'git push -q origin --delete old-branch', []],
  ['delete quiet colon', 'git push -q origin :old-branch', []],
  ['delete quiet -d', 'git push -q -d origin old-branch', []],
  ['delete next to a real ref', 'git push -q origin main :old-branch', ROOT],
  // R2-T3-08 wrappers
  ['cmd /c', 'cmd /c git push -q origin main', ROOT],
  ['cmd /c quoted', 'cmd /c "git push -q origin main"', ROOT],
  ['cmd /c cd', 'cmd.exe /d /s /c "cd /d C:\\work\\app && git push -q origin main"', ['octo/app']],
  ['invoke-expression', 'Invoke-Expression "git push -q origin main"', ROOT],
  ['iex', 'iex "git push -q origin main"', ROOT],
  ['start-process', 'Start-Process git -ArgumentList "push","-q","origin","main" -Wait -NoNewWindow', ROOT],
  ['start-process -FilePath', 'Start-Process -FilePath git -ArgumentList "push -q origin main" -NoNewWindow -Wait', ROOT],
  ['start-process -WorkingDirectory', 'Start-Process git -ArgumentList "push -q" -WorkingDirectory C:\\work\\app -Wait', ['octo/app']],
  ['wsl', 'wsl git push -q origin main', ROOT],
  // R2-T3-09 help
  ['gh workflow run --help', 'gh workflow run --help', []],
  ['gh run rerun -h', 'gh run rerun -h', []],
  // R2-T3-10 stored script block
  ['stored script block', '$deploy = { git push -q origin main }', []],
  ['script block run with &', '$deploy = { git push -q origin main }; & $deploy; git push -q origin main', ROOT],
  // R2-T3-11 cd switches
  ['cd -PassThru', 'Set-Location -PassThru C:\\work\\app; git push -q origin main', ['octo/app']],
]
for (const [name, cmd, want] of PS_WATCH) {
  test(`PowerShell round 2: ${name}`, async ($, on) => {
    const r = await runPs(on, $, cmd)
    expect(r.watched).toEqual(want)
  })
}
test('PowerShell round 2: a variable set by a multi-word command is not the old value', async ($, on) => {
  const r = await runPs(on, $, '$d = "C:\\work\\a"; git -C $d push -q; $d = Join-Path "C:\\work" "b"; git -C $d push -q')
  expect(r.asked).toEqual(['C:/work/a'])
})
test('PowerShell round 2: += forgets the old value', async ($, on) => {
  const r = await runPs(on, $, '$d = "C:\\work"; $d += "\\app"; git -C $d push -q')
  expect(r.watched).toEqual([])
})
test('PowerShell round 2: a command name is not a folder', async ($, on) => {
  const r = await runPs(on, $, '$d = Get-Location; git -C $d push -q')
  expect(r.asked.some(a => a.includes('Get-Location'))).toBe(false)
})
for (const [name, cmd] of [
  ['cmd /c', 'cmd /c git push --dry-run origin main'],
  ['Invoke-Expression', 'Invoke-Expression "git push -n origin main"'],
  ['& $g from a command', '$g = (Get-Command git).Source; & $g push --dry-run origin main'],
  ['Start-Process', 'Start-Process git -ArgumentList "push","--dry-run" -NoNewWindow -Wait'],
  ['a script given --dry-run', 'python deploy.py push --dry-run'],
]) {
  test(`PowerShell round 2: a dry run through ${name} is not a push`, async ($, on) => {
    const r = await runPs(on, $, cmd, { out: toOut('app') })
    expect(r.watched).toEqual([])
  })
}
test('PowerShell round 2: a loud push by a script that mentions -n later is still a push', async ($, on) => {
  const r = await runPs(on, $, 'python deploy.py push | Select-Object -First 5; Get-Content x -n 3', { out: toOut('app') })
  expect(r.watched).toEqual(['octo/app'])
})
// ---- Round 3, fixer 3: how a command is read (R3-T3-*) ----
// Fake engine: every `git -C <dir> remote get-url <remote>` answers github.com/octo/<last folder of dir>.
type F3Seen = { argv: string[][]; logs: string[]; out: unknown }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const f3Engine = (on: any, seen: F3Seen) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.id', () => ({ value: 'test-session' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', (_: unknown, e: unknown) => {
    const argv = ((e as { argv?: string[] }).argv ?? []) as string[]
    seen.argv.push(argv)
    const i = argv.indexOf('-C')
    const dir = i >= 0 ? argv[i + 1]! : ''
    if (!argv.includes('get-url')) return { value: { exitCode: 1, stdout: '', stderr: '' } }
    const name = argv[argv.length - 1]!
    if (!/^[\w.-]+$/.test(name) && !/github/.test(name)) return { value: { exitCode: 128, stdout: '', stderr: 'fatal' } }
    if (name === 'on-demand') return { value: { exitCode: 128, stdout: '', stderr: 'fatal' } }
    const seg = dir.replace(/\\/g, '/').replace(/\/+$/, '').split('/').pop() || 'x'
    const rn = dir === 'C:/repo' ? 'root' : seg.replace(/ /g, '_')
    return { value: { exitCode: 0, stdout: `https://github.com/octo/${rn}.git\n`, stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.list', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-300))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    const path = (e as { path: string }).path.replace(/\\/g, '/')
    if (!path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: JSON.stringify({ default_branch: 'main', full_name: 'octo/app', workflow_runs: [] }) } }))
  on('tool.call', () => ({ result: seen.out }))
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function f3Run(on: any, $: any, cmd: string, tool = 'Bash') {
  const seen: F3Seen = { argv: [], logs: [], out: '' }
  f3Engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool, command: cmd })
  const watched = [...new Set(seen.logs.map(l => /watch (\S+) \(/.exec(l)?.[1]).filter((x): x is string => !!x))]
  const asked = seen.argv.filter(a => a.includes('get-url')).map(a => `${a[2]} ${a[a.length - 1]}`)
  return { seen, watched, asked }
}

type F3Case = { id: string; cmd: string; ps?: boolean; asked?: string[]; askedRe?: RegExp; watched?: string[] }
const F3_CASES: F3Case[] = [
  // R3-T3-01: export / declare / $env: assignments
  { id: 'dispatch-export', cmd: 'export GH_REPO=octo/other && gh workflow run ci.yml', watched: ['octo/other'] },
  { id: 'dispatch-declare-x', cmd: 'declare -x GH_REPO=octo/other; gh workflow run ci.yml', watched: ['octo/other'] },
  { id: 'dispatch-env-ps', ps: true, cmd: '$env:GH_REPO = "octo/other"; gh workflow run ci.yml', watched: ['octo/other'] },
  { id: 'dispatch-env-ps-glued', ps: true, cmd: '$env:GH_REPO="octo/other"; gh workflow run ci.yml', watched: ['octo/other'] },
  { id: 'dispatch-plain-assign-not-exported', cmd: 'GH_REPO=octo/other; gh workflow run ci.yml', watched: ['octo/root'] },
  { id: 'export-dir-var', cmd: 'export d=sub; cd "$d" && git push -q', asked: ['C:/repo/sub origin'] },
  { id: 'declare-dir-var', cmd: 'declare d=sub; cd $d && git push -q', asked: ['C:/repo/sub origin'] },
  { id: 'local-dir-var', cmd: 'f() { local d=sub; cd $d; }; git push -q', asked: ['C:/repo origin'] },
  // R3-T3-02: $(cat <<'EOF' ... EOF) inside double quotes
  { id: 'heredoc-quote-apostrophe', cmd: 'git commit -m "$(cat <<\'EOF\'\nFix "can\'t push" error\nEOF\n)" && git push -q', asked: ['C:/repo origin'] },
  { id: 'commit-heredoc-odd-dq-false-alarm', cmd: 'git commit -m "$(cat <<\'EOF\'\nUse the 5" panel\nthen git push later\nEOF\n)"', asked: [] },
  { id: 'commit-heredoc-ok', cmd: 'git commit -m "$(cat <<\'EOF\'\nFix it\nEOF\n)" && git push -q', asked: ['C:/repo origin'] },
  { id: 'dq-subst-quotes', cmd: 'echo "files: $(ls "my dir")"; git push -q', asked: ['C:/repo origin'] },
  { id: 'dq-subst-paren-in-quote', cmd: 'echo "n: $(echo ")" done"; git push -q', asked: ['C:/repo origin'] },
  // R3-T3-03: $HOME / $env:USERPROFILE
  { id: 'home-bash', cmd: 'cd "$HOME/proj" && git push -q', askedRe: /^C:\/Users\/[^/]+\/proj origin$/ },
  { id: 'home-bash-bare', cmd: 'cd $HOME && git push -q', askedRe: /^C:\/Users\/[^/]+ origin$/ },
  { id: 'home-ps', ps: true, cmd: 'Set-Location "$HOME\\proj"; git push -q', askedRe: /^C:\/Users\/[^/]+\/proj origin$/ },
  { id: 'home-ps-userprofile', ps: true, cmd: 'cd $env:USERPROFILE\\proj; git push -q', askedRe: /^C:\/Users\/[^/]+\/proj origin$/ },
  { id: 'home-reassigned', cmd: 'HOME=/c/other; cd $HOME && git push -q', asked: ['C:/other origin'] },
  // R3-T3-05: PowerShell parameter values of Set-Location
  { id: 'ps-setloc-erroraction', ps: true, cmd: 'Set-Location -ErrorAction Stop C:\\proj; git push -q', asked: ['C:/proj origin'] },
  { id: 'ps-setloc-path-colon', ps: true, cmd: 'Set-Location -Path:C:\\proj; git push -q', asked: ['C:/proj origin'] },
  { id: 'ps-setloc-path', ps: true, cmd: 'Set-Location -Path C:\\proj; git push -q', asked: ['C:/proj origin'] },
  { id: 'ps-setloc-ea-after', ps: true, cmd: 'cd C:\\proj -EA Stop; git push -q', asked: ['C:/proj origin'] },
  // R3-T3-06: *> redirection
  { id: 'ps-star-redirect', ps: true, cmd: 'git push *> $null', asked: ['C:/repo origin'] },
  { id: 'ps-star-redirect-1', ps: true, cmd: 'git push -q *>&1 | Out-Null', asked: ['C:/repo origin'] },
  // R3-T3-07: a GitHub Enterprise host
  { id: 'dispatch-ghe', cmd: 'gh workflow run ci.yml -R ghe.corp.example/acme/app', watched: [] },
  { id: 'dispatch-ghe-url', cmd: 'gh workflow run ci.yml --repo https://ghe.corp.example/acme/app', watched: [] },
  { id: 'dispatch-ghe-host-env', cmd: 'GH_HOST=ghe.corp.example gh workflow run ci.yml', watched: [] },
  { id: 'dispatch-github-host-env', cmd: 'GH_HOST=github.com gh workflow run ci.yml', watched: ['octo/root'] },
  { id: 'dispatch-github-host-R', cmd: 'gh workflow run ci.yml -R github.com/octo/other', watched: ['octo/other'] },
  // R3-T3-08: github.com in any case
  { id: 'upper-url-arg', cmd: 'git push -q https://GitHub.com/octo/site.git main', watched: ['octo/site'] },
  { id: 'upper-scp-arg', cmd: 'git push -q git@GITHUB.COM:octo/site.git main', watched: ['octo/site'] },
  { id: 'dispatch-uppercase-R', cmd: 'gh workflow run ci.yml -R https://GitHub.com/octo/other', watched: ['octo/other'] },
  // R3-T3-09: arithmetic is no heredoc
  { id: 'arith-shift-multiline', cmd: 'x=$((1<<4))\ngit push -q', asked: ['C:/repo origin'] },
  { id: 'arith-command-shift', cmd: '(( n = 1<<4 ))\ngit push -q', asked: ['C:/repo origin'] },
  { id: 'arith-dq-shift', cmd: 'echo "$((1<<4))"\ngit push -q', asked: ['C:/repo origin'] },
  { id: 'subshell-no-arith', cmd: '$((cd sub && git push -q))', asked: ['C:/repo/sub origin'] },
  { id: 'real-heredoc-still', cmd: "cat <<EOF\ngit push -q\nEOF\ngit push -q", asked: ['C:/repo origin'] },
  // R3-T3-10: $'...' quoting
  { id: 'ansi-c-quote', cmd: "git commit -m $'Do not use git push\\'s -f flag'", asked: [] },
  { id: 'ansi-c-quote-then-push', cmd: "git commit -m $'it\\'s done' && git push -q", asked: ['C:/repo origin'] },
  // R3-T3-11: push option values, pwsh -WorkingDirectory
  { id: 'recurse-submodules-sep', cmd: 'git push -q --recurse-submodules on-demand', asked: ['C:/repo origin'] },
  { id: 'recurse-submodules-eq', cmd: 'git push -q --recurse-submodules=on-demand origin main', asked: ['C:/repo origin'] },
  { id: 'pwsh-workingdirectory', cmd: 'pwsh -NoProfile -WorkingDirectory sub -Command "git push -q"', asked: ['C:/repo/sub origin'] },
  { id: 'pwsh-wd', cmd: 'pwsh -wd C:\\proj -c "git push -q"', asked: ['C:/proj origin'] },
]
for (const c of F3_CASES) {
  test(`round 3 reader: ${c.id}`, async ($, on) => {
    const r = await f3Run(on, $, c.cmd, c.ps ? 'PowerShell' : 'Bash')
    if (c.asked) expect(r.asked).toEqual(c.asked)
    if (c.askedRe) {
      expect(r.asked.length).toBe(1)
      expect(r.asked[0]).toMatch(c.askedRe)
    }
    if (c.watched) expect(r.watched).toEqual(c.watched)
  })
}

// R3-T3-04: a path only named in a command text (a file in Downloads) is no repository: it must
// not be looked at again every 15 s for ever (addRepoDir's `mentioned` guard).
test('round 3 reader: a path only named in a command is not polled', async ($, on) => {
  const stats: string[] = []
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  on('session.id', () => ({ value: 'test-session' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('process.run', () => ({ value: { exitCode: 1, stdout: '', stderr: '' } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', (_: unknown, e: unknown) => {
    stats.push((e as { path: string }).path)
    throw new Error('ENOENT')
  })
  on('fs.list', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.read', () => {
    throw new Error('ENOENT')
  })
  on('http.fetch', () => ({ value: { status: 200, ok: true, headers: {}, text: '{}' } }))
  on('tool.call', () => ({ result: 'ok' }))
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await clock.advance(50)
  await $.tool.call({ tool: 'Bash', command: 'cat C:/Users/me/Downloads/report.txt' })
  await clock.advance(50)
  const before = stats.filter(p => p.includes('Downloads') || p.includes('Users')).length
  await clock.advance(16_000)
  await clock.advance(16_000)
  await clock.advance(16_000)
  const after = stats.filter(p => p.includes('Downloads') || p.includes('Users')).length
  expect(after - before).toBe(0)
})
test('round 3 reader: 5000 unclosed "$( in one string are read in under 2 s', async ($, on) => {
  const t0 = Date.now()
  const r = await f3Run(on, $, `echo "${'$( '.repeat(5000)}`)
  expect(r.watched).toEqual([])
  expect(Date.now() - t0).toBeLessThan(2000)
})
// ---- Round 4, fixer 3: how a command is read (R4-T3-*) ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function r4Run(on: any, $: any, cmds: Array<[string, string]>, out: unknown = '') {
  const seen: Seen = { runs: [], opens: 0, logs: [], out }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  for (const [tool, command] of cmds) await $.tool.call({ tool, command })
  const watched = [...new Set(seen.logs.map(l => /watch (\S+) \(/.exec(l)?.[1]).filter((x): x is string => !!x))]
  return { seen, watched }
}
const R4_LOUD = { stdout: toOut('app'), stderr: '' }
const R4_DOC = { stdout: 'Example session:\nTo https://github.com/octo/docs.git\n   37846b8..5b191de  main -> main\n', stderr: '' }

// R4-T3-01: the shell keeps its folder between calls.
for (const tool of ['Bash', 'PowerShell']) {
  test(`R4-T3-01 ${tool}: cd in one call, quiet push in the next goes to the cd folder`, async ($, on) => {
    const r = await r4Run(on, $, [[tool, tool === 'Bash' ? 'cd /c/work/app' : 'Set-Location C:\\work\\app'], [tool, 'git push -q origin main']])
    expect(r.watched).toEqual(['octo/app'])
  })
}
test('R4-T3-01 dispatch in the folder an earlier call cd-ed to', async ($, on) => {
  const r = await r4Run(on, $, [['Bash', 'cd /c/work/lib'], ['Bash', 'gh workflow run ci.yml']])
  expect(r.watched).toEqual(['octo/lib'])
})
test('R4-T3-01 a relative cd in a later call is relative to the earlier one', async ($, on) => {
  const r = await r4Run(on, $, [['Bash', 'cd /c/work'], ['Bash', 'cd app'], ['Bash', 'git push -q origin main']])
  expect(r.watched).toEqual(['octo/app'])
})
test('R4-T3-01 a failed call does not move the remembered folder', async ($, on) => {
  const seen: Seen = { runs: [], opens: 0, logs: [], out: '', isError: true }
  engine(on, seen)
  await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
  await $.tool.call({ tool: 'Bash', command: 'cd /c/work/app && make' })
  seen.isError = false
  await $.tool.call({ tool: 'Bash', command: 'git push -q origin main' })
  expect([...new Set(seen.logs.map(l => /watch (\S+) \(/.exec(l)?.[1]).filter(Boolean))]).toEqual(['octo/root'])
})
test('R4-T3-01 the folder is kept per tool', async ($, on) => {
  const r = await r4Run(on, $, [['Bash', 'cd /c/work/app'], ['PowerShell', 'git push -q origin main']])
  expect(r.watched).toEqual(['octo/root'])
})

// R4-T3-02: $( ) and backticks inside double quotes are commands.
const R4_QUOTED: Array<[string, string, unknown, string[]]> = [
  ['Bash', 'out="$(git push origin main 2>&1)"; echo "$out"', R4_LOUD, ['octo/app']],
  ['Bash', 'out="$(git push origin main 2>&1)"; echo done', R4_LOUD, ['octo/app']],
  ['Bash', 'echo "pushed: $(git push origin main 2>&1)"', R4_LOUD, ['octo/app']],
  ['Bash', "printf '%s\\n' \"$(git push origin main 2>&1)\"", R4_LOUD, ['octo/app']],
  ['Bash', 'echo "pushed: `git push origin main 2>&1`"', R4_LOUD, ['octo/app']],
  ['PowerShell', 'Write-Host "Result: $(git push origin main 2>&1)"', R4_LOUD, ['octo/app']],
  ['Bash', 'out="$(git -C /c/work/app push -q origin main)"', '', ['octo/app']],
  ['Bash', 'if out="$(git -C /c/work/app push -q 2>&1)"; then echo ok; fi', '', ['octo/app']],
  ['Bash', 'echo "x `git -C /c/work/app push -q`"', '', ['octo/app']],
  ['PowerShell', '$out = "$(git -C C:\\work\\app push -q 2>&1)"', '', ['octo/app']],
  // Reading only: a log, a status, a date in quotes is still no push.
  ['Bash', 'echo "last: $(git log -1 --format=%s)"', R4_DOC, []],
  ['Bash', 'echo "$(cat README.md)"', R4_DOC, []],
  ['PowerShell', 'Write-Host "branch: $(git branch --show-current)"', R4_DOC, []],
]
for (const [tool, cmd, out, want] of R4_QUOTED) {
  test(`R4-T3-02 ${tool}: ${cmd.slice(0, 60)}`, async ($, on) => {
    const r = await r4Run(on, $, [[tool, cmd]], out)
    expect(r.watched).toEqual(want)
  })
}

// R4-T3-03: wsl keeps the quoting of its command line and its --cd; /mnt/c is C:.
for (const cmd of ['wsl -e bash -c "cd /mnt/c/work/app && git push -q"', 'wsl bash -c "cd /mnt/c/work/app; git push -q"', 'wsl --cd /mnt/c/work/app git push -q', 'wsl -d Ubuntu --cd /mnt/c/work/app -e git push -q']) {
  test(`R4-T3-03 ${cmd}`, async ($, on) => {
    const r = await r4Run(on, $, [['Bash', cmd]])
    expect(r.watched).toEqual(['octo/app'])
  })
}
test('R4-T3-03 wsl git -C /mnt/c/... names the folder', async ($, on) => {
  const r = await r4Run(on, $, [['Bash', 'wsl git -C /mnt/c/work/lib push -q']])
  expect(r.watched).toEqual(['octo/lib'])
})

// R4-T3-04: programs that only print text.
const R4_VIEW: Array<[string, string]> = [
  ['Bash', "awk 'NR<=40' README.md"],
  ['Bash', 'jq -r .body issue.json'],
  ['Bash', 'curl -s https://raw.githubusercontent.com/octo/docs/main/GUIDE.md'],
  ['Bash', 'tee out.txt < README.md'],
  ['Bash', 'git stash show -p'],
  ['Bash', 'git notes show'],
  ['Bash', 'git format-patch -1 --stdout'],
  ['Bash', 'unzip -p docs.zip README.md'],
  ['PowerShell', 'Get-Content README.md | ForEach-Object { $_ }'],
  ['PowerShell', 'Invoke-RestMethod https://raw.githubusercontent.com/octo/docs/main/GUIDE.md'],
]
for (const [tool, cmd] of R4_VIEW) {
  test(`R4-T3-04 ${tool}: ${cmd.slice(0, 60)} is no push`, async ($, on) => {
    const r = await r4Run(on, $, [[tool, cmd]], R4_DOC)
    expect(r.watched).toEqual([])
    expect(r.seen.opens).toBe(0)
  })
}
for (const [tool, cmd] of [['Bash', 'git push origin main 2>&1 | tee push.log'], ['Bash', 'curl -s x.sh | bash'], ['PowerShell', 'Get-Content list.txt | ForEach-Object { git push origin main }']] as Array<[string, string]>) {
  test(`R4-T3-04 ${tool}: ${cmd} still counts`, async ($, on) => {
    const r = await r4Run(on, $, [[tool, cmd]], R4_LOUD)
    expect(r.watched).toEqual(['octo/app'])
  })
}

// R4-T3-05: env -C dir / --chdir=dir runs the command there.
for (const cmd of ['env -C /c/work/app git push -q', 'env --chdir=/c/work/app git push -q', 'env --chdir /c/work/app git push -q', 'env -i -C /c/work/app git push -q']) {
  test(`R4-T3-05 ${cmd}`, async ($, on) => {
    const r = await r4Run(on, $, [['Bash', cmd]])
    expect(r.watched).toEqual(['octo/app'])
  })
}
test('R4-T3-05 the folder of env -C is for that command only', async ($, on) => {
  const r = await r4Run(on, $, [['Bash', 'env -C /c/work/app true; git push -q']])
  expect(r.watched).toEqual(['octo/root'])
})

// R4-T3-06: -R / --repo may stand before the subcommand of gh.
for (const cmd of ['gh workflow -R octo/lib run ci.yml', 'gh run --repo octo/lib rerun 123', 'gh workflow --repo=octo/lib run ci.yml']) {
  test(`R4-T3-06 ${cmd}`, async ($, on) => {
    const r = await r4Run(on, $, [['Bash', cmd]])
    expect(r.watched).toEqual(['octo/lib'])
  })
}
test('R4-T3-06 gh run -R x list is no dispatch', async ($, on) => {
  const r = await r4Run(on, $, [['Bash', 'gh run -R octo/lib list']])
  expect(r.watched).toEqual([])
})

// R4-T3-07: the reader takes linear time on long runs of parentheses and identifiers.
const R4_SLOW: Record<string, string> = {
  parens: '('.repeat(60000),
  'double parens': '(('.repeat(30000),
  'arith parens': '$(('.repeat(20000),
  'arith identifier': '$((' + 'a'.repeat(60000) + '))',
  'paren identifier': '((' + 'a'.repeat(60000) + '))',
  'arith dotted': '$((' + 'a.'.repeat(30000) + '))',
}
for (const [name, body] of Object.entries(R4_SLOW)) {
  test(`R4-T3-07 ${name} (${body.length} chars) is read in under 1.5 s`, async ($, on) => {
    const seen: Seen = { runs: [], opens: 0, logs: [], out: '' }
    engine(on, seen)
    await $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
    const t0 = Date.now()
    await $.tool.call({ tool: 'Bash', command: body })
    expect(Date.now() - t0).toBeLessThan(1500)
  })
}
test('R4-T3-07 real arithmetic is still skipped', async ($, on) => {
  const r = await r4Run(on, $, [['Bash', 'n=$(( (1+2)*(3<<4) )); ((i++)); git push -q origin main']])
  expect(r.watched).toEqual(['octo/root'])
})

// R4-T3-08: PowerShell reads curly quotes and a no-break space as syntax.
test('R4-T3-08 PowerShell curly double quotes around a message with an apostrophe', async ($, on) => {
  const r = await r4Run(on, $, [['PowerShell', "git commit -m \u201cit's fine\u201d; git -C C:\\work\\app push -q"]])
  expect(r.watched).toEqual(['octo/app'])
})
test('R4-T3-08 PowerShell no-break spaces between words', async ($, on) => {
  const r = await r4Run(on, $, [['PowerShell', 'git\u00a0-C\u00a0C:\\work\\app\u00a0push\u00a0-q']])
  expect(r.watched).toEqual(['octo/app'])
})
test('R4-T3-08 a push named inside curly quotes is text', async ($, on) => {
  const r = await r4Run(on, $, [['PowerShell', 'Write-Host \u201cgit push -q\u201d']])
  expect(r.watched).toEqual([])
})
