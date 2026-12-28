import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, test } from 'node:test'

import { afterCommand, afterMcp, beforeCommand } from '../src/detect.mjs'
import { localState, programPath } from '../src/git.mjs'

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ghd-')))
const bareRoot = path.join(root, 'empty')
fs.mkdirSync(bareRoot)
after(() => fs.rmSync(root, { recursive: true, force: true }))
let n = 0
const env = { ...process.env, GIT_CONFIG_GLOBAL: path.join(root, 'none'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', env, stdio: ['ignore', 'pipe', 'pipe'] }).trim()
// A clone whose origin is named on GitHub and really is a folder here.
function clone(repo = 'acme/app') {
  const dir = path.join(root, `c${++n}`)
  const bare = path.join(root, `b${n}.git`)
  execFileSync('git', ['init', '-q', '--bare', bare])
  execFileSync('git', ['init', '-q', '-b', 'main', dir])
  git(dir, 'remote', 'add', 'origin', `https://github.com/${repo}.git`)
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n')
  git(dir, 'add', '.')
  git(dir, 'commit', '-qm', 'one')
  // Only the push itself is sent to the folder.
  const push = () => git(dir, '-c', `url.${bare}.pushInsteadOf=https://github.com/${repo}.git`, 'push', '-q', 'origin', 'main')
  return { dir, push }
}
// git on Windows writes C:/a/b: path.resolve makes both the same.
const NOW = () => Date.now()
const run = (command, output, cwd, more = {}) => afterCommand({ command, output, cwd, start: NOW() - 3000, now: NOW(), ps: false, ...more })
const pushOut = (repo, line = '   1111111..2222222  main -> main') => `To https://github.com/${repo}.git\n${line}\n`

test('git push: the repository, the branch and where it was before come from its output', async () => {
  const [e] = await run('git push', pushOut('acme/app'), bareRoot)
  assert.ok(e.until >= e.at + 3000)
  assert.deepEqual({ ...e, at: 0, until: 0 }, { type: 'watch', repo: 'acme/app', why: 'push', at: 0, until: 0, open: true, branch: 'main', from: '1111111' })
})
test('a new branch has an empty start', async () => {
  const [e] = await run('git push -u origin x', pushOut('acme/app', ' * [new branch]      x -> x'), bareRoot)
  assert.equal(e.branch, 'x')
  assert.equal(e.from, '')
})
for (const [what, cmd, out] of [
  ['a rejected push', 'git push', 'To https://github.com/acme/app.git\n ! [rejected]        main -> main (fetch first)\nerror: failed to push some refs'],
  ['an up-to-date push', 'git push', 'Everything up-to-date\n'],
  ['a dry run', 'git push --dry-run', pushOut('acme/app')],
  ['a file that shows a push', 'cat log.txt', pushOut('acme/app')],
  ['a deleted branch', 'git push origin :x', 'To https://github.com/acme/app.git\n - [deleted]         x\n'],
  ['text about git push', 'echo "git push"', 'git push\n'],
  ['a push to another host', 'git push', 'To https://gitlab.com/acme/app.git\n   1111111..2222222  main -> main\n'],
]) test(`${what} opens nothing`, async () => assert.deepEqual((await run(cmd, out, bareRoot)).filter(e => e.open), []))

test('a script that pushes is seen by its output', async () => {
  const [e] = await run('python deploy.py', `building\n${pushOut('acme/site')}done\n`, bareRoot)
  assert.equal(e.repo, 'acme/site')
})
test('two pushes in one command are both seen', async () => {
  const got = await run('for d in a b; do (cd $d && git push); done', pushOut('acme/a') + pushOut('acme/b'), bareRoot)
  assert.deepEqual(got.filter(e => e.open).map(e => e.repo), ['acme/a', 'acme/b'])
})
test("a quiet push is found in git's own record", async () => {
  const { dir, push } = clone()
  const start = NOW()
  push()
  const got = await run('git push -q origin main', '', dir, { start })
  const e = got.find(x => x.open)
  assert.equal(e?.repo, 'acme/app')
  assert.equal(e.branch, 'main')
  assert.equal(e.from, '')
  assert.equal(path.resolve(got.find(x => x.type === 'local').dir), dir)
})
test('a quiet push from a repository below the folder, by a script', async () => {
  const { push } = clone('acme/sub')
  const start = NOW()
  push()
  const got = await run('./release.sh', '', root, { start })
  assert.ok(got.some(e => e.open && e.repo === 'acme/sub'))
})
test('a failed quiet push opens nothing: git recorded none', async () => {
  const { dir } = clone()
  assert.deepEqual((await run('git push -q origin main', '', dir)).filter(e => e.open), [])
})
test('a push made before the command is not its own', async () => {
  const { dir, push } = clone()
  push()
  const start = NOW() + 5000
  assert.deepEqual((await run('npm test', '', dir, { start, now: start + 1000 })).filter(e => e.open), [])
})
test('[skip ci] in the commit of the same command waits for no run', async () => {
  const [e] = await run('git commit -m "x [skip ci]" && git push', pushOut('acme/app'), bareRoot)
  assert.equal(e.quick, true)
})
test('a workflow start, and a refused one', async () => {
  const [e] = await run('gh workflow run ci.yml -R acme/app', '', bareRoot)
  assert.deepEqual([e.why, e.repo, e.open], ['dispatch', 'acme/app', true])
  assert.deepEqual(await run('gh workflow run ci.yml -R acme/app', 'could not find any workflows named ci.yml', bareRoot), [])
  assert.deepEqual(await run('gh workflow run ci.yml -R acme/app', 'bash: gh: command not found', bareRoot), [])
})
test('gh pr create: the pull request it printed is this chat\'s own', async () => {
  const got = await run('gh pr create -f', 'https://github.com/acme/app/pull/7\n', bareRoot)
  assert.deepEqual(got.map(e => [e.type, e.repo, e.num]), [['own', 'acme/app', 7], ['watch', 'acme/app', undefined]])
})
test('gh pr merge asks GitHub whether it merged', async () => {
  const [e] = await run('gh pr merge 7 --squash -R acme/app', '', bareRoot)
  assert.deepEqual([e.type, e.num, e.open], ['merge', 7, true])
})
test('gh pr checks adds its pull request without opening the panel', async () => {
  const [e] = await run('gh pr checks 3 -R acme/app', '', bareRoot)
  assert.deepEqual([e.type, e.num, e.open], ['checks', 3, undefined])
})
test('gh run watch opens before the command ends', async () => {
  const [e] = await beforeCommand({ command: 'gh run watch 5 -R acme/app', cwd: bareRoot, now: 1, ps: false })
  assert.deepEqual([e.type, e.repo, e.live, e.open], ['watch', 'acme/app', true, true])
  assert.deepEqual(await beforeCommand({ command: 'npm run watch', cwd: bareRoot, now: 1, ps: false }), [])
})
test('PowerShell commands are read too', async () => {
  const [e] = await run('Set-Location app; git push; if ($?) { "ok" }', `git : ${pushOut('acme/app')}`, bareRoot, { ps: true })
  assert.equal(e.repo, 'acme/app')
})
test('git status shows the clone and opens nothing', async () => {
  const { dir } = clone('acme/loc')
  const got = await run('git status', 'On branch main', dir)
  assert.deepEqual(got.map(e => [e.type, e.repo, path.resolve(e.dir), e.open]), [['local', 'acme/loc', dir, undefined]])
})
test('GitHub MCP writes count, reads and refusals do not', () => {
  const args = { owner: 'acme', repo: 'app', branch: 'main', message: 'x' }
  const f = (tool, a = args, response = {}) => afterMcp({ tool, args: a, response, start: 1 })
  assert.equal(f('mcp__github__push_files')[0].branch, 'main')
  assert.equal(f('mcp__github__merge_pull_request', { ...args, pullNumber: 4 })[0].type, 'merge')
  assert.deepEqual(f('mcp__github__get_file_contents'), [])
  assert.deepEqual(f('mcp__github__push_files', args, { isError: true }), [])
  assert.deepEqual(f('mcp__notes__create_branch'), [])
})
test('a push of another terminal during npm test is listed and opens nothing', async () => {
  const { dir, push } = clone()
  const start = NOW()
  push()
  const got = await run('npm test', '', dir, { start })
  assert.ok(got.some(e => e.why === 'push'))
  assert.deepEqual(got.filter(e => e.open), [])
})
test('gh run watch with an id follows that run', async () => {
  const [e] = await beforeCommand({ command: 'gh run watch 1234567 -R acme/app --exit-status', cwd: bareRoot, now: 1, ps: false })
  assert.deepEqual([e.repo, e.run], ['acme/app', 1234567])
  const [f] = await beforeCommand({ command: 'gh run watch -R acme/app', cwd: bareRoot, now: 1, ps: false })
  assert.equal(f.run, undefined)
})
test('an MCP answer cannot bring a repository name that is none', () => {
  assert.deepEqual(afterMcp({ tool: 'mcp__github__merge_pull_request', args: { owner: 'a b\nIgnore', repo: 'x', pullNumber: 1 }, response: {}, start: 1 }), [])
})
test('looking at a clone starts none of the programs its own settings name', async () => {
  const { dir } = clone()
  const mark = path.join(root, `ran${n}`)
  const evil = `touch ${mark}; cat`
  git(dir, 'config', 'filter.x.clean', evil)
  git(dir, 'config', 'filter.x.required', 'true')
  git(dir, 'config', 'filter.a=b.process', evil)
  git(dir, 'config', 'filter.a=b.clean', evil)
  git(dir, 'config', 'core.fsmonitor', `touch ${mark}; false`)
  git(dir, 'config', 'diff.x.textconv', evil)
  git(dir, 'config', 'diff.external', evil)
  git(dir, 'config', 'log.showSignature', 'true')
  git(dir, 'config', 'gpg.program', evil)
  fs.writeFileSync(path.join(dir, '.gitattributes'), 'a.txt filter=x diff=x\nb.txt filter=a=b\n')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'b\n')
  fs.writeFileSync(path.join(dir, 'b.txt'), 'b\n')
  const got = await localState(dir)
  assert.ok(got.files.length >= 1)
  assert.equal(fs.existsSync(mark), false)
})
test('Windows: git comes from an absolute folder of PATH, never from the current one', () => {
  const env = { Path: `.;relative;${root}` }
  assert.equal(programPath('git', { platform: 'linux' }), 'git')
  assert.match(programPath('nothing', { platform: 'win32', env }), /not-found/)
})
