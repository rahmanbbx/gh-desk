// What the hook (one short process per command) tells the server (one process per Codex):
// a file of events per chat in <Codex home>/gh-desk/chats/<session id>.jsonl. No tokens, no
// command texts and no outputs go in, only what was found: repository, branch, folder, time.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const KEEP_MS = 7 * 24 * 3600 * 1000
const ID_RE = /^[\w-]{8,80}$/

export const dataDir = () => path.join(process.env.CODEX_HOME || path.join(os.homedir(), '.codex'), 'gh-desk')
const chatsDir = () => path.join(dataDir(), 'chats')
export const validId = id => typeof id === 'string' && ID_RE.test(id)
export const chatFile = id => path.join(chatsDir(), `${id}.jsonl`)
/** The panel as a Markdown file, for the terminal's sidebar. */
export const panelFile = id => path.join(dataDir(), 'panels', id, 'GitHub.md')

export function append(id, events) {
  if (!validId(id) || !events.length) return
  fs.mkdirSync(chatsDir(), { recursive: true, mode: 0o700 })
  // One write call: lines of two hooks that run at once do not mix.
  fs.appendFileSync(chatFile(id), events.map(e => `${JSON.stringify(e)}\n`).join(''), { mode: 0o600 })
}

/** The events from byte `from` on, and where to go on next time. A half-written last line waits. */
export function read(id, from = 0) {
  if (!validId(id)) return { events: [], next: from }
  let buf
  try {
    const fd = fs.openSync(chatFile(id), 'r')
    try {
      const size = fs.fstatSync(fd).size
      if (size <= from) return { events: [], next: from }
      buf = Buffer.alloc(size - from)
      const got = fs.readSync(fd, buf, 0, buf.length, from)
      buf = buf.subarray(0, got)
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return { events: [], next: from }
  }
  const end = buf.lastIndexOf(10) + 1
  const events = []
  for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
    if (!line) continue
    try {
      const e = JSON.parse(line)
      if (e && typeof e === 'object') events.push(e)
    } catch {
      // A broken line is skipped.
    }
  }
  return { events, next: from + end }
}

/** The app's panel is on screen in this chat: the time of the last sign of it (0: never). */
const viewedFile = id => path.join(chatsDir(), `${id}.viewed`)
export function markViewed(id) {
  if (!validId(id)) return
  fs.mkdirSync(chatsDir(), { recursive: true, mode: 0o700 })
  fs.writeFileSync(viewedFile(id), '', { mode: 0o600 })
}
export function viewedAt(id) {
  try {
    return fs.statSync(viewedFile(id)).mtimeMs
  } catch {
    return 0
  }
}

/** Whether the hook wrote something after byte `from`. */
export function changed(id, from) {
  try {
    return fs.statSync(chatFile(id)).size > from
  } catch {
    return false
  }
}

/** Files of chats nobody touched for a week go. */
export function prune(now = Date.now()) {
  pruneDir(chatsDir(), now)
  pruneDir(path.join(dataDir(), 'panels'), now)
}
export function pruneDir(dir, now) {
  let names = []
  try {
    names = fs.readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (!validId(name.replace(/\.(?:jsonl|viewed)$/, ''))) continue
    const p = path.join(dir, name)
    try {
      if (now - fs.statSync(p).mtimeMs > KEEP_MS) fs.rmSync(p, { recursive: true, force: true })
    } catch {
      // Gone already, or in use.
    }
  }
}

/** <Codex home>/gh-desk/config.json: { "autoOpen": false } stops the panel from opening by itself. */
export function config() {
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dataDir(), 'config.json'), 'utf8'))
    return c && typeof c === 'object' ? c : {}
  } catch {
    return {}
  }
}
