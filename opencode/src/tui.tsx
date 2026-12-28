/** @jsxImportSource @opentui/solid */
import { Plugin } from '@opencode/plugin/tui'
import { createEffect, createSignal, Show, untrack } from 'solid-js'
import { Desk, printable, type Shelf } from './desk.js'
import { browse, files, ghToken, home, logFile, request, run } from './system.js'
import { Tracker } from './tracker.js'
import { Band, Panel, type Drawing } from './view.js'
import type { VNode } from './vnode.js'

const PANEL = 'gh-desk.github'
// Below this the host has no room beside the chat and draws a panel over it: a push must not do that.
const MIN_WIDTH = 101
// Chats kept in memory; one looked at again later reads its repositories back from the storage.
const MAX_CHATS = 6
const FRAME_MS = 30
const PAGE = 256 * 1024
const MAX_OUTPUT = 1024 * 1024

type Chat = { desk: Desk; pane: Drawing; band: Drawing; isWanted: boolean; opensItself: boolean }

export default Plugin.define({
  id: 'gh-desk',
  setup: context => {
    const { data, ui } = context
    const [stored, update] = context.storage.store<{ entries: Record<string, any> }>('chats', { initial: { entries: {} } })
    const shelf: Shelf = {
      keys: () => Object.keys(stored.entries),
      get: key => (stored.entries[key] === undefined ? undefined : JSON.parse(JSON.stringify(stored.entries[key]))),
      set: (key, value) => update(d => void (d.entries[key] = value)),
      remove: key => update(d => void delete d.entries[key]),
    }

    // The one looked at last is at the end.
    const chats = new Map<string, Chat>()
    const [count, setCount] = createSignal(0)
    const failed = (what: string, err: unknown) => {
      // Tokens never get here: errors of requests are handled, and cleaned, in the engine.
      void files.write(`${logFile}.errors`, `${new Date().toISOString()} ${what}: ${printable(String(err))}\n`).catch(() => undefined)
    }

    const current = () => {
      const route = ui.router.current()
      return route.type === 'session' ? data.session.root(route.sessionID) : undefined
    }
    const folder = (sessionID: string) => (data.session.get(sessionID)?.location.directory ?? data.location.default().directory).replace(/\\/g, '/')

    const openPanel = (id: string, byUser: boolean) => {
      const chat = chats.get(id)
      if (!chat) return
      if (!byUser && context.renderer.width < MIN_WIDTH) return
      if (current() !== id) chat.isWanted = true
      else {
        chat.isWanted = false
        if (!byUser && ui.panel.current()) return
        // The host moves the keyboard into a panel it opens. One that opens by itself gives it
        // back, or what the user types next would go to the panel.
        chat.opensItself = !byUser
        if (ui.panel.open(PANEL) && !byUser) setTimeout(() => context.keymap.dispatch('pane.focus.left'), 0)
      }
    }

    const create = (id: string): Chat => {
      const [version, setVersion] = createSignal(0)
      let frame: ReturnType<typeof setTimeout> | undefined
      const desk = new Desk({
        sessionID: id,
        root: () => folder(id),
        home,
        logFile,
        shelf,
        env: name => process.env[name],
        ghToken,
        run,
        fetch: request,
        files,
        toast: message =>
          ui.toast.show({
            message,
            variant: message.startsWith('✓') ? 'success' : message.startsWith('✗') ? 'error' : 'info',
            sessionID: id,
          }),
        open: byUser => openPanel(id, byUser),
        changed: () => {
          // Several changes in a row make one drawing.
          frame ??= setTimeout(() => {
            frame = undefined
            setVersion(n => n + 1)
          }, FRAME_MS)
        },
      })
      const press = async (node: VNode) => (node.t === 'link' ? browse(String(node.p.href)) : await desk.press(node))
      void desk.start().catch(err => failed('start', err))
      return {
        desk,
        pane: { version, press, draw: width => desk.pane(width) },
        band: { version, press, draw: width => desk.band(width) },
        isWanted: false,
        opensItself: false,
      }
    }

    const look = (id: string) => {
      const chat = chats.get(id) ?? create(id)
      const isNew = !chats.has(id)
      chats.delete(id)
      chats.set(id, chat)
      for (const [old, { desk }] of [...chats]) {
        if (chats.size <= MAX_CHATS) break
        if (old !== id && !desk.isBusy) forget(old)
      }
      if (isNew) {
        setCount(n => n + 1)
        tracker.adopt(data.shell.list(data.session.get(id)?.location))
      }
      return chat
    }
    const forget = (id: string) => {
      chats.get(id)?.desk.close()
      if (chats.delete(id)) setCount(n => n + 1)
    }
    const chatOf = (sessionID: string) => {
      count()
      return chats.get(data.session.root(sessionID))
    }

    const tracker = new Tracker({
      chat: sessionID => chats.get(data.session.root(sessionID))?.desk,
      folder,
      output: async id => {
        let text = ''
        for (let cursor = 0; ; ) {
          const { data: page } = await context.client.shell.output({ id, cursor, limit: PAGE })
          // Of a very long output the end is kept: git prints a push last.
          text = (text + page.output).slice(-MAX_OUTPUT)
          if (page.cursor <= cursor || page.cursor >= page.size) return text
          cursor = page.cursor
        }
      },
      servers: sessionID => (data.location.mcp.server.list(data.session.get(sessionID)?.location) ?? []).map(s => s.name),
      state: async id =>
        context.client.shell.get({ id }).then(
          ({ data: info }) => info,
          err => {
            if (/not.?found/i.test(`${err?.name} ${err?._tag} ${err?.message}`)) return null
            throw err
          },
        ),
      failed,
    })
    const stop = data.listen(({ details }) => {
      if (details.type === 'session.deleted') forget(details.data.sessionID)
      else tracker.handle(details)
    })

    // Always mounted, draws nothing: follows the chat on screen.
    ui.slot({
      append: 'app',
      render: () => {
        // The list of commands under the prompt shows a command only when both are so: it is added
        // from inside the app, and in every input mode (the open list is a mode of its own).
        context.keymap.layer(() => ({
          mode: 'global',
          commands: [
            {
              id: 'gh-desk.open',
              title: 'GitHub panel',
              description: 'GitHub Desk: live GitHub Actions runs. /github owner/repo shows a repository',
              group: 'GitHub',
              palette: true,
              slash: { name: 'github', arguments: true },
              run: async input => {
                const id = current()
                if (!id) return ui.toast.show({ message: 'Open a chat first: the GitHub panel belongs to one.', variant: 'info' })
                if (!data.session.get(id)) await data.session.sync(id)
                const args = String(input ?? '').replace(/^\s*\/github\b/, '').trim()
                const said = await look(id).desk.command(args)
                if (args && said) ui.toast.show({ message: said, variant: said.startsWith('Showing') ? 'info' : 'warning' })
              },
            },
          ],
        }))
        createEffect(() => {
          const id = current()
          // Its folder is not known before the chat is loaded.
          if (id && data.session.get(id)) untrack(() => look(id).isWanted && openPanel(id, false))
        })
        return null
      },
    })
    ui.slot({
      append: 'session.panel',
      render: panel => {
        createEffect(() => {
          const chat = panel.name === PANEL ? chatOf(panel.sessionID) : undefined
          if (!chat?.opensItself) return
          chat.opensItself = false
          // The width was enough, the room was not (a list of tabs beside the chat).
          if (panel.presentation === 'fullscreen') queueMicrotask(panel.close)
        })
        return (
        <Show when={panel.name === PANEL}>
          <Panel
            context={context}
            drawing={() => chatOf(panel.sessionID)?.pane}
            width={panel.width}
            focused={panel.focused}
            focus={panel.focus}
            close={panel.close}
            toggleFullscreen={panel.toggleFullscreen}
            failed={err => failed('panel', err)}
          />
        </Show>
        )
      },
    })
    ui.slot({
      append: 'session.composer.top',
      render: input => <Band context={context} drawing={() => chatOf(input.sessionID)?.band} failed={err => failed('band', err)} />,
    })

    return () => {
      stop()
      tracker.close()
      for (const id of [...chats.keys()]) forget(id)
    }
  },
})
