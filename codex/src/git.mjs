// Questions to git on this computer. Nothing here writes.
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

import { NO_DIR, REFLOG_RE, REPO_RE, SSH_HOST, readLocal, repoInText } from './shell.mjs'

const TIMEOUT_MS = 10_000

// Windows looks for a program in the current folder first: a git.exe put into a repository would
// run. So the program is looked for in PATH here, and only absolute folders of it count.
const programs = new Map()
export function programPath(name, { platform = process.platform, env = process.env } = {}) {
  if (platform !== 'win32') return name
  if (!programs.has(name)) {
    const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH')
    const dirs = String(env[key] ?? '').split(';').map(d => d.replace(/^"|"$/g, '')).filter(d => /^(?:[A-Za-z]:[\\/]|\\\\)/.test(d))
    const hit = dirs.map(d => path.join(d, `${name}.exe`)).find(p => fs.existsSync(p))
    // Not there: a path that does not exist, so nothing else is started in its place.
    programs.set(name, hit ?? path.join('C:\\', 'not-found', `${name}.exe`))
  }
  return programs.get(name)
}

export function run(file, args, { cwd, env, timeout = TIMEOUT_MS } = {}) {
  return new Promise(done => {
    execFile(programPath(file), args, { cwd, env, timeout, windowsHide: true, maxBuffer: 16 << 20, encoding: 'utf8' }, (err, stdout, stderr) =>
      done({ ok: !err, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }))
  })
}
// These looks run without Codex's sandbox, so a repository's own settings must not start
// programs: no fsmonitor, no signature check, no lazy fetch, no settings of a bare repository.
const SAFE = ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'log.showSignature=false', '-c', 'safe.bareRepository=explicit']
const git = (cwd, args, more = {}) => run('git', [...SAFE, '-C', cwd, ...args], { env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0', ...more } })
// Filters set in the repository itself are switched off; those of the person's own settings (Git LFS) stay.
async function filtersOff(cwd) {
  const out = await git(cwd, ['config', '--show-scope', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process|required)$'])
  const keys = !out.ok ? [] : out.stdout.split('\n').map(l => /^(?:local|worktree)\t(.+)$/.exec(l)?.[1]).filter(Boolean)
  // Not with -c, which cuts a filter's name at a "=" in it.
  const had = Number(process.env.GIT_CONFIG_COUNT) || 0
  const env = keys.length ? { GIT_CONFIG_COUNT: String(had + keys.length) } : {}
  keys.forEach((k, i) => {
    env[`GIT_CONFIG_KEY_${had + i}`] = k
    env[`GIT_CONFIG_VALUE_${had + i}`] = k.endsWith('.required') ? 'false' : ''
  })
  return env
}

// An ssh Host alias for GitHub (git@github-work:o/r.git) names no GitHub: `ssh -G` says where it goes.
const sshGithub = new Map()
async function isGithubHost(host) {
  const key = host.toLowerCase()
  if (!sshGithub.has(key)) {
    const out = /^\w[\w.-]*$/.test(host) ? await run('ssh', ['-G', host], { timeout: 3000 }) : { ok: false, stdout: '' }
    sshGithub.set(key, out.ok && /^hostname[ \t]+(?:ssh\.)?github\.com\s*$/im.test(out.stdout))
  }
  return sshGithub.get(key)
}
export async function repoOfUrl(url) {
  const u = String(url ?? '').trim()
  if (!u) return null
  const plain = repoInText(u)
  if (plain) return plain
  // A path or an http(s) address of another host is not an ssh alias.
  const host = /^(?:https?|file):|^[A-Za-z]:[\\/]|^[./\\~]/.test(u) ? null : SSH_HOST.exec(u)?.[1]
  return host && (await isGithubHost(host)) ? repoInText(u.replace(host, 'github.com')) : null
}

/** The GitHub repository a remote of the clone in `dir` stands for (`bare`: dir is the .git folder itself). */
export async function repoOfDir(dir, remote = 'origin', push = false, bare = false) {
  if (!dir || dir === NO_DIR || remote === NO_DIR) return null
  const out = await git(dir, [...(bare ? [`--git-dir=${dir}`] : []), 'remote', 'get-url', ...(push ? ['--push', '--all'] : []), '--', remote])
  if (!out.ok) return null
  for (const line of out.stdout.split('\n')) {
    const repo = await repoOfUrl(line)
    if (repo) return repo
  }
  return null
}

/** The repository gh works on: the one chosen by `gh repo set-default`, else origin's. */
export async function repoOfGh(dir) {
  if (!dir || dir === NO_DIR) return null
  const cfg = await git(dir, ['config', '--get-regexp', '^remote\\..*\\.gh-resolved$'])
  const m = cfg.ok ? /^remote\.(\S+)\.gh-resolved (\S+)/m.exec(cfg.stdout) : null
  if (m && m[2] !== 'base' && REPO_RE.test(m[2])) return m[2]
  return repoOfDir(dir, m && m[2] === 'base' ? m[1] : 'origin')
}

export async function branchOf(dir) {
  const out = await git(dir, ['symbolic-ref', '--short', '-q', 'HEAD'])
  return out.ok ? out.stdout.trim() : ''
}

/** The top folder and the common .git folder of the clone holding `dir`; null when there is none. */
export async function cloneOf(dir) {
  const out = await git(dir, ['rev-parse', '--show-toplevel', '--git-common-dir'])
  if (!out.ok) return null
  const [top, common] = out.stdout.split('\n').map(s => s.trim())
  return top && common ? { top, common: path.resolve(dir, common) } : null
}

function refFiles(root, rel = '', depth = 0, out = []) {
  let list = []
  try {
    list = fs.readdirSync(path.join(root, rel), { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of list) {
    if (out.length >= 2000) break
    const p = rel ? `${rel}/${e.name}` : e.name
    if (e.isDirectory() && depth < 8) refFiles(root, p, depth + 1, out)
    else if (e.isFile()) out.push(p)
  }
  return out
}

const TAIL = 64 << 10
function tailOf(file, size) {
  const fd = fs.openSync(file, 'r')
  try {
    const len = Math.min(size, TAIL)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, size - len)
    const text = buf.toString('utf8')
    return size > len ? text.slice(text.indexOf('\n') + 1) : text
  } finally {
    fs.closeSync(fd)
  }
}

/**
 * The pushes git itself recorded between two moments: after every push to a named remote it
 * appends "update by push" to logs/refs/remotes/<remote>/<branch>, however quiet the push was.
 */
export async function pushesBetween(common, start, end) {
  const root = path.join(common, 'logs', 'refs', 'remotes')
  const found = []
  for (const rel of refFiles(root)) {
    const file = path.join(root, rel)
    let text = ''
    try {
      const st = fs.statSync(file)
      if (st.mtimeMs < start - 2000) continue
      text = tailOf(file, st.size)
    } catch {
      continue
    }
    const lines = text.split('\n')
    // `git remote rename` moves the log with its old pushes: only what follows is new.
    const moved = lines.reduce((n, l, i) => (/\tremote: renamed /.test(l) ? i : n), -1)
    let from = null
    for (const line of lines.slice(moved + 1)) {
      const m = REFLOG_RE.exec(line.replace(/\r$/, ''))
      if (!m || !/^update by push/.test(m[3]) || /^0+$/.test(m[1])) continue
      const at = Number(m[2]) * 1000
      // The reflog counts whole seconds.
      if (at < Math.floor(start / 1000) * 1000 || at > end + 1000) continue
      from ??= /^0+ /.test(line) ? '' : line.slice(0, 40)
    }
    if (from === null) continue
    // A remote's name may hold a slash: the first split that names a remote wins.
    for (let cut = rel.indexOf('/'); cut > 0; cut = rel.indexOf('/', cut + 1)) {
      const repo = await repoOfDir(common, rel.slice(0, cut), true, true)
      if (!repo) continue
      found.push({ repo, branch: rel.slice(cut + 1), from })
      break
    }
  }
  return found
}

const KEEP_FILES = 50
const KEEP_UNPUSHED = 20
/** What git status, git diff and git log of unpushed commits say about a clone; null when git does not answer. */
export async function localState(top) {
  const off = await filtersOff(top)
  // A submodule has settings of its own: its inside is not looked at.
  const st = await git(top, ['status', '--porcelain=v2', '--branch', '--ignore-submodules=dirty', '-z'], off)
  if (!st.ok) return null
  const [diff, log] = await Promise.all([
    git(top, ['diff', 'HEAD', '--numstat', '--ignore-submodules=dirty', '-z', '--no-ext-diff', '--no-textconv'], off),
    git(top, ['log', '--no-show-signature', '-n', String(KEEP_UNPUSHED), '--format=%h%x09%s', 'HEAD', '--not', '--remotes']),
  ])
  const got = readLocal(st.stdout, diff.ok ? diff.stdout : '')
  const unpushed = log.ok
    ? log.stdout.split('\n').filter(l => l.includes('\t')).map(l => ({ sha: l.slice(0, l.indexOf('\t')), title: l.slice(l.indexOf('\t') + 1).trim() }))
    : []
  return { ...got, dir: top, files: got.files.slice(0, KEEP_FILES), total: got.files.length, unpushed }
}

/** The repository of a clone for the Local section: origin first, else the first remote on GitHub. */
export async function repoOfClone(dir) {
  const out = await git(dir, ['remote', '-v'])
  if (!out.ok) return null
  const lines = out.stdout.split('\n').map(l => /^(\S+)\t(\S+) \(fetch\)/.exec(l)).filter(Boolean)
  lines.sort((a, b) => Number(b[1] === 'origin') - Number(a[1] === 'origin'))
  for (const m of lines) {
    const repo = await repoOfUrl(m[2])
    if (repo) return repo
  }
  return null
}
