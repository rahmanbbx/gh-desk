// The computer the terminal runs on: files, git, the GitHub API and the browser.
import { execFile } from 'node:child_process'
import { mkdir, open, readFile, readdir, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname } from 'node:path'
import type { Host, Kind, RunResult } from './desk.js'

const API = 'https://api.github.com/'
const MAX_OUTPUT = 16 * 1024 * 1024

const kindOf = (s: { isDirectory(): boolean; isFile(): boolean }): Kind => (s.isDirectory() ? 'dir' : s.isFile() ? 'file' : 'other')

export const home = homedir().replace(/\\/g, '/')
export const logFile = `${(process.env.XDG_STATE_HOME || `${home}/.local/state`).replace(/\\/g, '/')}/gh-desk/opencode.log`

export const files: Host['files'] = {
  exists: path => stat(path).then(() => true, () => false),
  read: async (path, part) => {
    if (!part) return readFile(path, 'utf8')
    const file = await open(path)
    try {
      const buffer = Buffer.alloc(part.length)
      const { bytesRead } = await file.read(buffer, 0, part.length, part.offset)
      return buffer.toString('utf8', 0, bytesRead)
    } finally {
      await file.close()
    }
  },
  write: async (path, text) => {
    // Only the log is written: it names the user's repositories, so it is for the user alone.
    await mkdir(dirname(path), { recursive: true, mode: 0o700 })
    await writeFile(path, text, { mode: 0o600 })
  },
  stat: async path => {
    const s = await stat(path)
    return { kind: kindOf(s), size: s.size, mtimeMs: s.mtimeMs }
  },
  list: async path => {
    const found = await Promise.all(
      (await readdir(path)).map(async name => {
        const s = await stat(`${path}/${name}`).catch(() => null)
        return s && { name, kind: kindOf(s), size: s.size, mtimeMs: s.mtimeMs }
      }),
    )
    return found.filter(f => f !== null)
  },
}

// git and ssh need no token, and a program a repository's settings name must not get one.
function childEnv() {
  const { GITHUB_TOKEN: _a, GH_TOKEN: _b, ...env } = process.env
  // Nothing here may stop to ask for a password.
  return { ...env, GIT_TERMINAL_PROMPT: '0' }
}

/** Runs a program without a shell. A failed program is an exit code; one that cannot start, an error. */
export function run(argv: string[], timeoutMs: number): Promise<RunResult> {
  return new Promise((done, fail) => {
    const [program, ...args] = argv as [string, ...string[]]
    execFile(
      program,
      // The file watcher a repository may name in its settings is a program too: not run for a look.
      program === 'git' ? ['-c', 'core.fsmonitor=false', ...args] : args,
      { timeout: timeoutMs, maxBuffer: MAX_OUTPUT, windowsHide: true, env: childEnv() },
      (err, stdout, stderr) => {
        if (!err) done({ exitCode: 0, stdout, stderr })
        else if (typeof err.code === 'number') done({ exitCode: err.code, stdout, stderr })
        else fail(err)
      },
    )
  })
}

export async function ghToken(): Promise<string | null> {
  const out = await run(['gh', 'auth', 'token', '--hostname', 'github.com'], 5000).catch(() => null)
  return out?.exitCode === 0 ? out.stdout.trim() || null : null
}

export const request: Host['fetch'] = async (url, headers) => {
  // The token goes to GitHub and nowhere else.
  if (!url.startsWith(API)) throw new Error('gh-desk talks to api.github.com only')
  const res = await fetch(url, { headers })
  return { status: res.status, ok: res.ok, headers: Object.fromEntries(res.headers), text: await res.text() }
}

/** Opens a GitHub page in the user's browser. */
export function browse(url: string): void {
  if (!/^https:\/\/github\.com\/[^\s"]*$/.test(url)) return
  const argv =
    process.platform === 'win32' ? ['rundll32', 'url.dll,FileProtocolHandler', url] : process.platform === 'darwin' ? ['open', url] : ['xdg-open', url]
  void run(argv, 10_000).catch(() => undefined)
}
