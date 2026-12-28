// The MCP server of the plugin: JSON-RPC over stdin and stdout, no packages needed.
// - show_github opens the panel: an app panel in Codex desktop, a file in the terminal's sidebar.
// - ui://gh-desk/statusline is the terminal's status line, read by Codex about once a second.
// - panel_data feeds the app panel and is hidden from the model.
import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

import { Desk } from './desk.mjs'
import { markdown, statusLine, summary } from './format.mjs'
import { cloneOf, repoOfClone } from './git.mjs'
import { GitHub } from './github.mjs'
import { append, changed, markViewed, panelFile, pruneDir, validId } from './store.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const VERSION = JSON.parse(fs.readFileSync(path.join(here, '../.codex-plugin/plugin.json'), 'utf8')).version
const PANEL_URI = 'ui://gh-desk/panel.html'
const STATUS_URI = 'ui://gh-desk/statusline'
const HTML = 'text/html;profile=mcp-app'
const REPO_RE = /^[\w.-]+\/[\w.-]+$/
const INSTRUCTIONS =
  'GitHub Desk shows the user live GitHub Actions runs, commits, pull requests and the local git state of this chat. ' +
  'Pushes and workflow starts made with shell commands are noticed by themselves.'

const readOnly = { readOnlyHint: true, destructiveHint: false, openWorldHint: false }
export const TOOLS = [
  {
    name: 'show_github',
    title: 'GitHub',
    description:
      'Open the live GitHub panel of this chat beside the conversation: Actions runs with their steps, commits, pull requests and the local git state. ' +
      'Call it when the user asks for the GitHub panel, or when GitHub Desk asks for it after a push. ' +
      'Give repo to follow one more repository, for example after a workflow was started from the web or by a script.',
    inputSchema: { type: 'object', properties: { repo: { type: 'string', description: 'owner/name; leave out for the repositories of this chat' } }, additionalProperties: false },
    annotations: readOnly,
    _meta: { ui: { resourceUri: PANEL_URI }, 'openai/ui': { entrypoints: [{ type: 'thread' }] } },
  },
  {
    name: 'github_statusline',
    title: 'GitHub Desk',
    description: 'The GitHub status line of the terminal. Codex reads it by itself.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: readOnly,
    _meta: { ui: { visibility: ['app'] }, 'openai/ui': { entrypoints: [{ type: 'statusline', resourceUri: STATUS_URI }] } },
  },
  {
    name: 'panel_data',
    title: 'GitHub panel data',
    description: 'Data for the GitHub panel.',
    inputSchema: { type: 'object', properties: { session: { type: 'string' }, hide: { type: 'string' } }, additionalProperties: false },
    annotations: readOnly,
    _meta: { ui: { visibility: ['app'] } },
  },
]

const WANTED_MS = 20_000
// The Markdown panel is kept fresh this long after the chat's last sign of life.
const FILE_MS = 30 * 60_000
const FORGET_MS = 6 * 3600_000

export class Server {
  constructor({ github = new GitHub({ api: process.env.GH_DESK_API || undefined }), now = Date.now, send = () => {} } = {}) {
    Object.assign(this, { github, now, send })
    this.desks = new Map()
    this.timer = null
  }

  desk(id) {
    let d = this.desks.get(id)
    if (!d) {
      d = { desk: new Desk(id, { github: this.github, now: this.now }), wanted: 0, fileUntil: 0, written: '' }
      this.desks.set(id, d)
    }
    return d
  }

  /** Someone looks at this chat: keep it fresh for a while. */
  want(id) {
    const d = this.desk(id)
    d.wanted = this.now() + WANTED_MS
    this.run()
    return d
  }

  run() {
    if (this.timer) return
    const beat = () => {
      this.timer = null
      const now = this.now()
      const due = [...this.desks.values()].filter(d => now < d.wanted || now < d.fileUntil)
      // Not awaited: a chat that waits for GitHub does not hold up the others.
      for (const d of due) void this.refresh(d)
      if (due.length) this.timer = setTimeout(beat, 1000)
      // Nobody looked at it for hours: its events are on disk, it is made anew when asked for.
      for (const [id, d] of this.desks) if (!d.desk.panel && now > d.wanted + FORGET_MS) this.desks.delete(id)
    }
    this.timer = setTimeout(beat, 0)
  }

  /** A quiet chat with a panel file wakes up when its hook writes something new: one look at a file's size. */
  wake() {
    for (const [id, d] of this.desks) {
      if (d.desk.panel && this.now() >= d.fileUntil && changed(id, d.desk.offset)) {
        d.fileUntil = this.now() + FILE_MS
        this.run()
      }
    }
  }

  async refresh(d) {
    try {
      await d.desk.tick()
      // Known from the chat's events too, after a restart.
      if (d.desk.panel && this.now() < Math.max(d.fileUntil, d.wanted)) this.writePanel(d)
    } catch (err) {
      process.stderr.write(`gh-desk: ${String(err?.message ?? err)}\n`)
    }
  }

  writePanel(d) {
    const text = markdown(d.desk.snapshot())
    if (d.desk.live || Math.max(d.desk.eventAt, d.desk.since) + FILE_MS > this.now()) d.fileUntil = Math.max(d.fileUntil, this.now() + 60_000)
    if (text === d.written) return
    fs.mkdirSync(path.dirname(d.desk.panel), { recursive: true, mode: 0o700 })
    // Written beside and moved in place: a reader never sees half a file.
    const tmp = `${d.desk.panel}.tmp`
    fs.writeFileSync(tmp, text, { mode: 0o600 })
    try {
      fs.renameSync(tmp, d.desk.panel)
    } catch {
      // Windows: the file is open in the sidebar just now.
      fs.writeFileSync(d.desk.panel, text)
      fs.rmSync(tmp, { force: true })
    }
    d.written = text
  }

  /** Where the terminal's sidebar can open the panel from. On Windows only files inside the workspace open. */
  async fileFor(id, cwd) {
    if (process.platform === 'win32' && cwd) {
      const c = await cloneOf(cwd)
      if (c && fs.existsSync(path.join(c.top, '.git')) && path.resolve(c.common) === path.resolve(c.top, '.git')) {
        pruneDir(path.join(c.common, 'gh-desk'), this.now())
        return path.join(c.common, 'gh-desk', id.slice(-12), 'GitHub.md')
      }
    }
    return panelFile(id)
  }

  async callTool(params) {
    const meta = params._meta ?? {}
    const args = params.arguments ?? {}
    const id = [meta['x-codex-turn-metadata']?.session_id, meta.sessionId, meta.threadId].find(validId)
    if (params.name === 'github_statusline') return { content: [{ type: 'text', text: 'Choose GitHub Desk in /statusline to see it.' }] }
    if (params.name === 'panel_data') {
      const session = id ?? args.session
      if (!validId(session)) return { content: [{ type: 'text', text: 'Which chat is this?' }], isError: true }
      if (typeof args.hide === 'string' && REPO_RE.test(args.hide)) append(session, [{ type: 'hide', repo: args.hide, at: this.now() }])
      const d = this.want(session)
      markViewed(session)
      d.desk.fold()
      if (!d.desk.version) await this.settled(d, 4000)
      const snap = d.desk.snapshot()
      return { content: [{ type: 'text', text: 'ok' }], structuredContent: snap }
    }
    if (params.name !== 'show_github') throw Object.assign(new Error(`Unknown tool: ${params.name}`), { code: -32602 })
    if (!id) return { content: [{ type: 'text', text: 'Codex did not say which chat this is, so there is nothing to show.' }], isError: true }
    let note = ''
    if (args.repo) {
      const repo = String(args.repo).trim().replace(/^https?:\/\/github\.com\//i, '').replace(/(?:\.git)?\/*$/, '')
      if (!REPO_RE.test(repo)) return { content: [{ type: 'text', text: 'Give the repository as owner/name.' }], isError: true }
      const { status } = await this.github.get(`/repos/${repo}`)
      if (status === 404) return { content: [{ type: 'text', text: `GitHub has no repository "${repo}" this token can read.` }], isError: true }
      const at = this.now()
      append(id, [{ type: 'show', repo, at }, { type: 'watch', repo, why: 'tool', at, live: true, quick: true }])
      note = `Following ${repo}.\n`
    }
    const d = this.want(id)
    d.desk.fold()
    const cwd = Object.keys(meta['x-codex-turn-metadata']?.workspaces ?? {})[0] ?? d.desk.cwd
    await this.seed(d, cwd)
    await this.settled(d, 4000)
    let where = ''
    if (d.desk.terminal) {
      if (!d.desk.panel) {
        d.desk.panel = await this.fileFor(id, cwd)
        append(id, [{ type: 'panel', file: d.desk.panel, at: this.now() }])
      }
      const file = d.desk.panel
      d.fileUntil = this.now() + FILE_MS
      try {
        this.writePanel(d)
      } catch (err) {
        process.stderr.write(`gh-desk: ${String(err?.message ?? err)}\n`)
      }
      where =
        `\nThe panel is the file ${file}. If you have the open_in_codex tool, call it once with that path; the user presses Enter in the opened tab to make it live. ` +
        `If you do not have it, end your answer with this link: [GitHub panel](${file.replace(/\\/g, '/').replace(/ /g, '%20')})`
    }
    // Text only: Codex would hand structured content to the model in place of it, all of it.
    // The app panel takes the chat's id from _meta and asks for the data itself.
    return { content: [{ type: 'text', text: `${note}${summary(d.desk.snapshot())}${where}` }], _meta: { 'gh-desk/session': id } }
  }

  /** The clone the chat sits in shows from the start, before any git command. */
  async seed(d, cwd) {
    if (!cwd || d.seeded === cwd) return
    d.seeded = cwd
    const [clone, repo] = await Promise.all([cloneOf(cwd), repoOfClone(cwd)])
    if (clone && repo && ![...d.desk.repos.values()].some(r => r.localDir)) d.desk.take({ type: 'local', repo, dir: clone.top, at: d.desk.since })
  }

  /** Waits for a full round, but not for long: GitHub may be slow. */
  async settled(d, limit) {
    let t
    await Promise.race([
      this.refresh(d),
      new Promise(r => {
        t = setTimeout(r, limit)
      }),
    ])
    clearTimeout(t)
  }

  async readResource(params) {
    if (params.uri === PANEL_URI) {
      return {
        contents: [
          {
            uri: PANEL_URI,
            mimeType: HTML,
            text: fs.readFileSync(path.join(here, '../ui/panel.html'), 'utf8').replace('__VERSION__', VERSION),
            _meta: { ui: { prefersBorder: false }, 'openai/ui': { availableDisplayModes: ['inline', 'fullscreen'], preferredDisplayMode: 'fullscreen' } },
          },
        ],
      }
    }
    if (params.uri === STATUS_URI) {
      const state = params._meta?.['com.openai/codex-statusline-state']
      const id = state?.thread?.id
      let tree = null
      if (validId(id)) {
        const d = this.want(id)
        const cwd = String(state.thread.workspace?.cwd ?? '')
        d.desk.fold()
        // Only the terminal has a status line.
        d.desk.terminal = true
        void this.seed(d, cwd)
        tree = statusLine(d.desk.snapshot(), cwd)
      }
      return { contents: [{ uri: STATUS_URI, mimeType: 'application/json', text: JSON.stringify(tree) }] }
    }
    throw Object.assign(new Error(`Unknown resource: ${params.uri}`), { code: -32002 })
  }

  async answer(method, params = {}) {
    switch (method) {
      case 'initialize':
        return {
          protocolVersion: ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'].includes(params.protocolVersion) ? params.protocolVersion : '2025-06-18',
          capabilities: { tools: {}, resources: {} },
          serverInfo: { name: 'gh-desk', title: 'GitHub Desk', version: VERSION },
          instructions: INSTRUCTIONS,
        }
      case 'ping':
        return {}
      case 'tools/list':
        return { tools: TOOLS }
      case 'tools/call':
        return this.callTool(params)
      case 'resources/list':
        return { resources: [{ uri: PANEL_URI, name: 'GitHub panel', mimeType: HTML }] }
      case 'resources/templates/list':
        return { resourceTemplates: [] }
      case 'resources/read':
        return this.readResource(params)
      default:
        throw Object.assign(new Error(`Method not found: ${method}`), { code: -32601 })
    }
  }

  async line(text) {
    let m
    try {
      m = JSON.parse(text)
    } catch {
      this.send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })
      return
    }
    // Notifications and answers need nothing.
    if (m?.id === undefined || typeof m.method !== 'string') return
    try {
      this.send({ jsonrpc: '2.0', id: m.id, result: await this.answer(m.method, m.params) })
    } catch (err) {
      this.send({ jsonrpc: '2.0', id: m.id, error: { code: Number.isInteger(err.code) ? err.code : -32603, message: String(err.message ?? err) } })
    }
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  const server = new Server({ send: m => process.stdout.write(`${JSON.stringify(m)}\n`) })
  setInterval(() => server.wake(), 5000).unref()
  // Codex closed its end: nothing left to serve.
  process.stdout.on('error', () => process.exit(0))
  readline.createInterface({ input: process.stdin }).on('line', l => void server.line(l)).on('close', () => process.exit(0))
}
