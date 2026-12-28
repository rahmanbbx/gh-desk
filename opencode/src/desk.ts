// One chat's GitHub Desk: the engine built from the Claude Code mod (core.js), given what it
// expects from Claude Code ($.fs, $.process, $.state, ...) on top of Node.
import { createCore } from './core.js'
import { h, type VNode } from './vnode.js'

/** Entries shared by every chat and every OpenCode window, kept across restarts. */
export interface Shelf {
  keys(): string[]
  get(key: string): unknown
  set(key: string, value: unknown): void | Promise<void>
  remove(key: string): void | Promise<void>
}

export type RunResult = { exitCode: number; stdout: string; stderr: string }

export interface Host {
  readonly sessionID: string
  /** The chat's folder, asked each time: a chat can be moved. */
  root(): string
  readonly home: string
  readonly logFile: string
  readonly shelf: Shelf
  env(name: string): string | undefined
  /** The token `gh auth login` saved, or null. */
  ghToken(): Promise<string | null>
  run(argv: string[], timeoutMs: number): Promise<RunResult>
  fetch(url: string, headers: Record<string, string>): Promise<{ status: number; ok: boolean; headers: Record<string, string>; text: string }>
  files: {
    exists(path: string): Promise<boolean>
    read(path: string, part?: { offset: number; length: number }): Promise<string>
    write(path: string, text: string): Promise<void>
    stat(path: string): Promise<{ kind: Kind; size: number; mtimeMs: number }>
    list(path: string): Promise<{ name: string; kind: Kind; size: number; mtimeMs: number }[]>
  }
  toast(text: string): void
  /** Open the panel. byUser: a command or a click asked for it, not a push. */
  open(byUser: boolean): void
  /** The state changed: draw again. */
  changed(): void
}

export type Kind = 'file' | 'dir' | 'other'

/** How a tool call ended, as the engine reads it. */
export type Ended = { result: unknown; isError?: boolean }

type Handler = { event: string; filter: Record<string, unknown> | null; run: (...args: any[]) => any }

const NAME = 'gh-desk'
const RUN_TIMEOUT_MS = 15_000
export const WATCH_TOOL = `mcp__${NAME}__watch`

/** Without the control characters a terminal would act on when the log is read. */
export const printable = (text: string) => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, ' ')

export class Desk {
  private readonly handlers: Handler[] = []
  private readonly state = new Map<string, unknown>()
  private readonly timers = new Set<() => void>()
  private readonly $: any
  private isClosed = false
  private pressing = 0
  private calls = 0

  constructor(private readonly host: Host) {
    this.$ = this.engine()
    createCore(h)((event: string, a: any, b?: any) => {
      const [filter, run] = typeof a === 'function' ? [null, a] : [a, b]
      this.handlers.push({ event, filter, run })
      return { catch: () => undefined }
    })
  }

  start(): Promise<void> {
    return this.emit('session.start', {})
  }

  turnEnded(): Promise<void> {
    return this.emit('turn.complete', {})
  }

  /** A tool call from its start; `ended` settles when it is over. */
  async toolCall(tool: string, input: Record<string, unknown>, ended: Promise<Ended>): Promise<Ended> {
    this.calls += 1
    try {
      return await this.find('tool.call')!(this.$, { ...input, tool }, () => ended)
    } finally {
      this.calls -= 1
    }
  }

  /** A command left running in the background ended: `id` is the backgroundTaskId its call gave. */
  backgroundEnded(id: string): Promise<void> {
    const text = `<task-id>${id}</task-id><status>completed</status>`
    return this.emit('session.append', { door: 'queue', message: { content: [{ text }] } })
  }

  /** A command or a workflow runs: the desk must stay, or its end would be missed. */
  get isBusy(): boolean {
    const runs = (this.state.get('runs') ?? []) as { status: string }[]
    const watching = (this.state.get('watching') ?? []) as string[]
    return this.calls > 0 || watching.length > 0 || runs.some(r => r.status !== 'completed')
  }

  /** /github: returns what to tell the user. */
  async command(args: string): Promise<string> {
    const run = this.find('command.run', { command: 'github' })
    return String((await this.byUser(() => run?.(this.$, { args })))?.text ?? '')
  }

  pane(width: number): Promise<VNode | null> {
    return this.draw({ component: 'Pane', requestId: 'github' }, { bodyColumns: width })
  }

  /** The row above the prompt, null when nothing runs. */
  band(width: number): Promise<VNode | null> {
    return this.draw({ component: 'AbovePrompt' }, { bodyColumns: width, hasSurvey: false })
  }

  async press(node: VNode): Promise<void> {
    await this.byUser(() => node.p.onPress?.())
  }

  close(): void {
    this.isClosed = true
    for (const cancel of [...this.timers]) cancel()
  }

  private async byUser<T>(action: () => T | Promise<T>): Promise<T> {
    this.pressing += 1
    try {
      return await action()
    } finally {
      this.pressing -= 1
    }
  }

  private find(event: string, filter: Record<string, unknown> = {}) {
    return this.handlers.find(x => x.event === event && Object.entries(filter).every(([k, v]) => x.filter?.[k] === v))?.run
  }

  private async emit(event: string, data: object): Promise<void> {
    if (this.isClosed) return
    await this.find(event)?.(this.$, data, async () => undefined)
  }

  private async draw(filter: Record<string, unknown>, props: object): Promise<VNode | null> {
    return (await this.find('ui.render', filter)?.(this.$, { props }, () => null)) ?? null
  }

  private engine() {
    const { host, state } = this
    const files = host.files
    const claudeConf = `${host.home}/.claude.json`
    const claudeLog = `${host.home}/.claude/mods-logs/${NAME}.log`
    const real = (path: string) => (path === claudeLog ? host.logFile : path)
    // A folder's .git file may point at a network share: Windows would sign in to that server.
    const isShare = (path: string) => /^[\\/]{2}/.test(path)
    const guard = (path: string) => {
      if (isShare(path) && !isShare(host.root())) throw new Error('gh-desk does not follow a path to a network share')
      return real(path)
    }
    // After close() a call still under way finds nothing and changes nothing: another desk of the
    // same chat may be at work.
    const live = () => {
      if (this.isClosed) throw new Error('closed')
    }

    const timer = (ms: number, run: () => unknown, repeat: boolean) => {
      if (this.isClosed) return { cancel: () => undefined }
      const id = repeat ? setInterval(run, ms) : setTimeout(() => (cancel(), run()), ms)
      const cancel = () => {
        clearInterval(id)
        clearTimeout(id)
        this.timers.delete(cancel)
      }
      this.timers.add(cancel)
      return { cancel }
    }

    return {
      clock: {
        now: async () => Date.now(),
        after: (ms: number, run: () => unknown) => timer(ms, run, false),
        every: (ms: number, run: () => unknown) => timer(ms, run, true),
        sleep: (ms: number) => new Promise<void>(done => void setTimeout(done, ms).unref?.()),
      },
      // One home for both sides: the paths below are recognised by it.
      env: { get: async (name: string) => (name === 'HOME' || name === 'USERPROFILE' ? host.home : host.env(name)) },
      fs: {
        exists: async (path: string) => files.exists(guard(path)),
        read: async (path: string, part?: { offset: number; length: number }) => {
          // The engine takes its second token source from Claude Code's settings. Here that is the
          // GitHub CLI's sign-in, handed over in the same shape; the real file is never read.
          if (path === claudeConf) {
            const token = await host.ghToken()
            return JSON.stringify(token ? { mcpServers: { github: { headers: { Authorization: `Bearer ${token}` } } } } : {})
          }
          return files.read(guard(path), part)
        },
        write: async (path: string, text: string) => {
          if (path !== claudeLog) throw new Error('gh-desk writes nothing but its log')
          await files.write(host.logFile, printable(text))
        },
        stat: async (path: string) => files.stat(guard(path)),
        list: async (path: string) => files.list(guard(path)),
      },
      http: {
        fetch: async (url: string, init: { headers: Record<string, string> }) => {
          live()
          return host.fetch(url, init.headers)
        },
      },
      plugin: { root: host.home },
      process: {
        run: async (argv: string[], opts?: { timeoutMs?: number }) => {
          live()
          return host.run(argv, opts?.timeoutMs ?? RUN_TIMEOUT_MS)
        },
      },
      session: {
        id: async () => host.sessionID,
        root: async () => host.root(),
        cwd: async () => host.root(),
      },
      state: {
        get: async ({ key }: { key: string }) => ({ value: state.get(key) }),
        set: async ({ key }: { key: string }, value: unknown) => {
          state.set(key, value)
          if (!this.isClosed) host.changed()
        },
      },
      store: {
        keys: async () => host.shelf.keys(),
        get: async (key: string) => host.shelf.get(key),
        set: async (key: string, value: unknown) => {
          live()
          await host.shelf.set(key, value)
        },
        delete: async (key: string) => {
          live()
          await host.shelf.remove(key)
        },
      },
      command: { register: async () => undefined },
      tool: { register: async () => undefined },
      ui: {
        open: async () => {
          if (!this.isClosed) host.open(this.pressing > 0)
        },
        toast: (text: string) => {
          if (!this.isClosed) host.toast(text)
        },
        resolve: () => ({ Box: 'box', Text: 'text', Button: 'button', Link: 'link', Progress: 'progress' }),
      },
    }
  }
}
