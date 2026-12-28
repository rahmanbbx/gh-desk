import { execFileSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Desk, type Host, type Shelf } from '../src/desk.js'
import { files, run } from '../src/system.js'
import { textOf, type VNode } from '../src/vnode.js'

export const REPO = 'octo/demo'
export const SHA = 'a'.repeat(40)
export const PUSHED = `To https://github.com/${REPO}.git\n   1111111..aaaaaaa  main -> main\n`

export function memoryShelf(entries = new Map<string, unknown>()): Shelf {
  return { keys: () => [...entries.keys()], get: k => entries.get(k), set: (k, v) => void entries.set(k, v), remove: k => void entries.delete(k) }
}

/** A clone of octo/demo with one commit. */
export function clone(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'gh-desk-'))).replace(/\\/g, '/')
  const git = (...args: string[]) => execFileSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args])
  git('init', '-q', '-b', 'main')
  git('remote', 'add', 'origin', `https://github.com/${REPO}.git`)
  git('commit', '-q', '--allow-empty', '-m', 'first')
  return dir
}

/** What GitHub answers: one run of one commit, live until `done` is set. */
export function fakeGitHub() {
  const start = new Date().toISOString()
  const github = {
    done: null as string | null,
    asked: [] as { url: string; headers: Record<string, string> }[],
    fetch: async (url: string, headers: Record<string, string>) => {
      github.asked.push({ url, headers })
      const path = new URL(url).pathname
      const data = answer(path)
      return { status: data ? 200 : 404, ok: Boolean(data), headers: {}, text: JSON.stringify(data ?? {}) }
    },
  }
  const base = `/repos/${REPO}`
  const answer = (path: string): unknown => {
    const state = { status: github.done ? 'completed' : 'in_progress', conclusion: github.done }
    const run = { id: 1, name: 'ping', event: 'push', head_branch: 'main', head_sha: SHA, display_title: 'Add feature', ...state, html_url: `https://github.com/${REPO}/actions/runs/1`, created_at: start, run_started_at: start, updated_at: start }
    const commit = { sha: SHA, html_url: `https://github.com/${REPO}/commit/${SHA}`, commit: { message: 'Add feature', author: { name: 'Octo', date: start }, committer: { name: 'Octo', date: start } } }
    if (path === base) return { full_name: REPO, default_branch: 'main' }
    if (path === `${base}/actions/runs`) return { workflow_runs: [run] }
    if (path === `${base}/actions/runs/1`) return run
    if (path === `${base}/actions/runs/1/jobs`) return { total_count: 1, jobs: [{ id: 2, name: 'build', ...state, started_at: start, completed_at: github.done && start, steps: [{ name: 'Checkout', number: 1, ...state, started_at: start, completed_at: github.done && start }] }] }
    if (path === `${base}/commits`) return [commit]
    if (path.startsWith(`${base}/commits/`)) return { ...commit, stats: { additions: 2, deletions: 1 }, files: [{ filename: 'a.ts', status: 'modified', additions: 2, deletions: 1 }] }
    if (path === `${base}/pulls`) return []
    return null
  }
  return github
}

export function makeDesk(over: Partial<Host> = {}) {
  const root = over.root?.() ?? clone()
  const github = fakeGitHub()
  const seen = { toasts: [] as string[], opened: [] as boolean[], changes: 0, log: '' }
  const desk = new Desk({
    sessionID: 'ses_1',
    root: () => root,
    home: '/nowhere',
    logFile: '/nowhere/opencode.log',
    shelf: memoryShelf(),
    env: name => (name === 'GITHUB_TOKEN' ? 'env-token' : undefined),
    ghToken: async () => null,
    run,
    fetch: github.fetch,
    files: { ...files, exists: async p => p !== '/nowhere/opencode.log' && files.exists(p), write: async (_, text) => void (seen.log += text) },
    toast: text => void seen.toasts.push(text),
    open: byUser => void seen.opened.push(byUser),
    changed: () => void (seen.changes += 1),
    ...over,
  })
  return { desk, github, seen, root }
}

export async function until(what: () => boolean | Promise<boolean>, ms = 4000): Promise<void> {
  const end = Date.now() + ms
  while (!(await what())) {
    if (Date.now() > end) throw new Error(`Timed out: ${what}`)
    await new Promise(r => setTimeout(r, 20))
  }
}

export const words = (tree: VNode | null): string => {
  if (!tree) return ''
  if (tree.t === 'button' || tree.t === 'link') return `[${tree.p.label}]`
  return tree.t === 'text' ? textOf(tree) : tree.c.map(words).join('\n')
}
