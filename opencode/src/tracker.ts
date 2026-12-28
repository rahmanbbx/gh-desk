// Turns OpenCode's events into the tool calls the engine reads.
import { WATCH_TOOL, type Ended } from './desk.js'

export const WATCH = 'gh_desk_watch'

/** The part of a chat the tracker needs. */
export interface Listener {
  toolCall(tool: string, input: Record<string, unknown>, ended: Promise<Ended>): Promise<Ended>
  backgroundEnded(id: string): Promise<void>
  turnEnded(): Promise<void>
}

export type ShellState = { status: string; exit?: number }

export interface Source {
  /** The open chat a session belongs to (a subagent's session belongs to its parent's), if any. */
  chat(sessionID: string): Listener | undefined
  /** The folder of a session. */
  folder(sessionID: string): string
  /** The names of the MCP servers a session can use. */
  servers(sessionID: string): string[]
  /** What a finished command printed. */
  output(shellID: string): Promise<string>
  /** How a command stands now, null when OpenCode no longer knows it. */
  state(shellID: string): Promise<ShellState | null>
  failed(what: string, err: unknown): void
}

type Event = { type: string; data?: any }
type Shell = { chat: Listener; callID?: string; end: (e: Ended) => void; isBackground: boolean; hasExited: boolean }
type Call = { name: string; input?: any; end?: (e: Ended) => void }

// A command left running (a dev server) stops counting as this chat's work after this long:
// a push made meanwhile in another terminal must not be taken for its own.
const LONG_MS = 60 * 60_000
// An end can be missed while the connection to the server is down: running commands are asked about.
const CHECK_MS = 60_000
const MAX_CALLS = 500
const LOST: Ended = { result: '', isError: true }

const POWERSHELL = /(?:^|[\\/])(?:pwsh|powershell|cmd)(?:\.exe)?$/i
const FILE_TOOLS = /^(?:edit|write|patch)$/
// <server>_<tool>, or <server>.<tool> in Code Mode.
const GITHUB_TOOL =
  /^(.*github.*?)[._]+(push_files|create_or_update_file|delete_file|create_branch|merge_pull_request|create_pull_request|update_pull_request_branch|update_pull_request|run_workflow|rerun_workflow_run|rerun_failed_jobs|actions_run_trigger)$/i

function unref<T extends { unref?: () => void }>(timer: T): T {
  timer.unref?.()
  return timer
}

const slashes = (p: string) => p.replace(/\\/g, '/').replace(/(?<=[^/:])\/+$/, '')
const isAbsolute = (p: string) => /^(?:[A-Za-z]:|[\\/~])/.test(p)

// Long runs of empty lines say nothing, and the engine's patterns take seconds over them.
export function squeeze(output: string): string {
  const lines = output.replace(/\r{2,}/g, '\r').split('\n')
  return lines.filter((line, i) => i === 0 || line.trim() || lines[i - 1]!.trim()).join('\n')
}

function filesOf(name: string, input: any): string[] {
  if (name !== 'patch') return typeof input?.path === 'string' ? [input.path] : []
  return [...String(input?.patchText ?? '').matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm)].map(m => m[1]!)
}

export class Tracker {
  private readonly shells = new Map<string, Shell>()
  private checking: ReturnType<typeof setInterval> | undefined
  private readonly calls = new Map<string, Call>()

  constructor(
    private readonly source: Source,
    private readonly longMs = LONG_MS,
    private readonly checkMs = CHECK_MS,
  ) {}

  handle(event: Event): void {
    const d = event.data
    switch (event.type) {
      case 'shell.created':
        return this.shellStarted(d.info)
      case 'shell.exited':
        return this.shellEnded(d.id, d.status, d.exit)
      case 'shell.deleted':
        if (!this.shells.get(d.id)?.hasExited) this.finish(d.id, LOST)
        return
      case 'session.tool.input.started':
        return this.named(d.id, d.name)
      case 'session.tool.called':
        return this.called(d)
      case 'session.tool.success':
        return this.succeeded(d)
      case 'session.tool.failed':
        this.leftRunning(d.id)
        this.calls.get(d.id)?.end?.({ result: String(d.error?.message ?? ''), isError: true })
        this.calls.delete(d.id)
        return
      case 'session.execution.succeeded':
      case 'session.execution.failed':
      case 'session.execution.interrupted':
        void this.source.chat(d.sessionID)?.turnEnded().catch(err => this.source.failed(event.type, err))
        return
    }
  }

  /** Commands already running when a chat is opened. */
  adopt(running: readonly any[]): void {
    for (const info of running) if (info.status === 'running') this.shellStarted(info)
  }

  close(): void {
    clearInterval(this.checking)
    for (const id of [...this.shells.keys()]) this.finish(id, LOST)
    for (const call of this.calls.values()) call.end?.(LOST)
    this.calls.clear()
  }

  // Every command of a chat arrives here: the shell tool's, Code Mode's, a subagent's, and the
  // ones the user types in the chat after "!".
  private shellStarted(info: any) {
    const sessionID = info?.metadata?.sessionID
    const chat = typeof sessionID === 'string' ? this.source.chat(sessionID) : undefined
    if (!chat || this.shells.has(info.id)) return
    const isPowerShell = POWERSHELL.test(String(info.shell ?? ''))
    const callID = info.metadata.callID as string | undefined
    const ended = this.ending(end => this.shells.set(info.id, { chat, callID, end, isBackground: false, hasExited: false }), () => this.finish(info.id, LOST))
    this.checking ??= unref(setInterval(() => this.check(), this.checkMs))
    this.send(chat, isPowerShell ? 'PowerShell' : 'Bash', { command: String(info.command ?? ''), startDir: slashes(String(info.cwd ?? '')) }, ended)
    // The user's own "!" commands carry the mark too, but the chat waits for them.
    if (info.metadata.background && callID) this.toBackground(info.id)
  }

  /** The call is over, its command goes on: the engine hears of the end by backgroundEnded. */
  private toBackground(id: string) {
    const shell = this.shells.get(id)
    if (!shell || shell.isBackground || shell.hasExited) return
    shell.isBackground = true
    shell.end({ result: { stdout: '', stderr: '', backgroundTaskId: id } })
  }

  // A tool call that ends before its command: the command took too long and moved to the background.
  private leftRunning(callID: string) {
    for (const [id, shell] of this.shells) if (shell.callID === callID) this.toBackground(id)
  }

  private shellEnded(id: string, status: string, exit: number | undefined) {
    const shell = this.shells.get(id)
    if (!shell || shell.hasExited) return
    shell.hasExited = true
    if (shell.isBackground) return this.finish(id, LOST)
    const isError = status !== 'exited' || (exit ?? 0) !== 0
    void this.source.output(id).then(
      output => this.finish(id, { result: { stdout: squeeze(output), stderr: '' }, isError }),
      err => {
        this.source.failed('shell output', err)
        this.finish(id, { result: { stdout: '', stderr: '' }, isError })
      },
    )
  }

  private finish(id: string, ended: Ended) {
    const shell = this.shells.get(id)
    if (!shell) return
    this.shells.delete(id)
    if (shell.isBackground) void shell.chat.backgroundEnded(id).catch(err => this.source.failed('background end', err))
    shell.end(ended)
    if (!this.shells.size) {
      clearInterval(this.checking)
      this.checking = undefined
    }
  }

  private check() {
    for (const [id, shell] of this.shells) {
      if (shell.hasExited) continue
      this.source.state(id).then(
        now => {
          if (!now) this.finish(id, LOST)
          else if (now.status !== 'running') this.shellEnded(id, now.status, now.exit)
        },
        // The server does not answer: asked again in a minute.
        () => undefined,
      )
    }
  }

  /** A promise that `take` gets the end of; `late` runs when it is still open after LONG_MS. */
  private ending(take: (end: (e: Ended) => void) => void, late: () => void): Promise<Ended> {
    return new Promise(done => {
      const timer = unref(setTimeout(late, this.longMs))
      take(e => {
        clearTimeout(timer)
        done(e)
      })
    })
  }

  private named(id: string, name: string) {
    this.calls.set(id, { name })
    // A call that was interrupted never ends: the oldest ones go.
    if (this.calls.size > MAX_CALLS) {
      const [oldest, call] = this.calls.entries().next().value!
      call.end?.(LOST)
      this.calls.delete(oldest)
    }
  }

  private called(d: any) {
    const call = this.calls.get(d.id)
    if (!call) return
    call.input = d.input ?? {}
    const chat = this.source.chat(d.sessionID)
    const as = this.engineTool(call.name, d.sessionID)
    if (!chat || !as) return
    this.send(chat, as, call.input, this.ending(end => (call.end = end), () => call.end?.(LOST)))
  }

  private succeeded(d: any) {
    this.leftRunning(d.id)
    const call = this.calls.get(d.id)
    this.calls.delete(d.id)
    if (!call) return
    call.end?.({ result: (d.content ?? []).map((c: any) => String(c.text ?? '')).join('\n') })
    const chat = this.source.chat(d.sessionID)
    if (!chat) return
    if (FILE_TOOLS.test(call.name)) this.edited(chat, d.sessionID, call.name, call.input)
    // Code Mode lists the tools its script called; its shell commands came as shell events.
    if (call.name === 'execute') {
      for (const inner of d.metadata?.toolCalls ?? []) {
        if (inner?.status !== 'completed') continue
        const as = this.engineTool(String(inner.tool ?? ''), d.sessionID)
        if (as) this.send(chat, as, inner.input ?? {}, Promise.resolve({ result: '' }))
        else if (FILE_TOOLS.test(inner.tool)) this.edited(chat, d.sessionID, inner.tool, inner.input)
      }
    }
  }

  private edited(chat: Listener, sessionID: string, name: string, input: any) {
    const root = this.source.folder(sessionID)
    const paths = filesOf(name, input).map(p => (isAbsolute(p) ? p : `${root}/${p}`))
    for (const file_path of paths.length ? paths : [`${root}/file.txt`]) this.send(chat, 'Edit', { file_path }, Promise.resolve({ result: '' }))
  }

  private engineTool(name: string, sessionID: string): string | null {
    if (name === WATCH) return WATCH_TOOL
    const m = GITHUB_TOOL.exec(name)
    if (m) return `mcp__${m[1]!.replace(/[^\w-]/g, '_')}__${m[2]}`
    // Any other MCP server may push as well (a git server, a remote shell).
    for (const server of this.source.servers(sessionID)) {
      const prefix = server.replace(/[^\w-]/g, '_')
      if (/^[_.]./.test(name.slice(prefix.length)) && name.startsWith(prefix)) return `mcp__${prefix}__${name.slice(prefix.length + 1)}`
    }
    return null
  }

  private send(chat: Listener, tool: string, input: Record<string, unknown>, ended: Promise<Ended>) {
    void chat.toolCall(tool, input, ended).catch(err => this.source.failed(tool, err))
  }
}
