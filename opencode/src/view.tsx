/** @jsxImportSource @opentui/solid */
import { TextAttributes, type ScrollBoxRenderable } from '@opentui/core'
import type { Plugin } from '@opencode/plugin/tui'
import { createEffect, createMemo, createSignal, For, Match, on, onCleanup, Show, Switch, type Accessor } from 'solid-js'
import { createStore, reconcile } from 'solid-js/store'
import { h, pressables, textOf, type VNode } from './vnode.js'

type Context = Plugin.Context

/** What the panel and the row above the prompt need of a chat's desk. */
export interface Drawing {
  /** Rises whenever the desk's state changed. */
  readonly version: Accessor<number>
  readonly draw: (width: number) => Promise<VNode | null>
  readonly press: (node: VNode) => Promise<void>
}

// A new one each time: the store writes into what it is given.
const empty = () => h('box', null)
// "3 min ago" goes on while nothing else changes.
const REDRAW_MS = 30_000

/** The desk's latest drawing. Solid touches only the elements that differ from the one before. */
function useTree(drawing: Accessor<Drawing | undefined>, width: Accessor<number>, failed: (err: unknown) => void) {
  const [store, set] = createStore<{ tree: VNode; isEmpty: boolean }>({ tree: empty(), isEmpty: true })
  const [tick, setTick] = createSignal(0)
  const timer = setInterval(() => setTick(n => n + 1), REDRAW_MS)
  onCleanup(() => clearInterval(timer))
  let latest = 0
  onCleanup(() => (latest = -1))
  createEffect(
    on([drawing, width, () => drawing()?.version(), tick], ([now, columns]) => {
      const mine = ++latest
      if (!now || columns <= 0) return set({ tree: empty(), isEmpty: true })
      now.draw(columns).then(tree => {
        // A newer drawing is on its way.
        if (mine !== latest) return
        set('tree', reconcile(tree ?? empty(), { key: 'k', merge: true }))
        set('isEmpty', !tree)
      }, failed)
    }),
  )
  return store
}

function Element(props: { node: VNode; context: Context; press: (node: VNode) => void; selected?: string }) {
  const theme = () => props.context.theme
  const p = () => props.node.p
  // The engine names two terminal colours; the theme has its own for them.
  const color = (value: unknown) =>
    value === 'red' ? theme().text.feedback.error.base : value === 'blue' ? theme().text.feedback.info.base : typeof value === 'string' ? value : undefined
  const isSelected = () => props.selected === props.node.k
  return (
    <Switch>
      <Match when={props.node.t === 'box'}>
        <box
          flexDirection={p().flexDirection ?? 'row'}
          flexShrink={p().width === undefined ? 1 : 0}
          justifyContent={p().justifyContent}
          alignItems={p().alignItems}
          width={p().width}
          gap={p().gap}
          marginTop={p().marginTop}
          marginBottom={p().marginBottom}
          paddingLeft={p().paddingX}
          paddingRight={p().paddingX}
          border={p().borderStyle !== undefined}
          borderStyle="rounded"
          borderColor={color(p().borderColor)}
        >
          <For each={props.node.c}>{child => <Element node={child} context={props.context} press={props.press} selected={props.selected} />}</For>
        </box>
      </Match>
      <Match when={props.node.t === 'text'}>
        <text
          fg={color(p().color) ?? (p().dimColor ? theme().text.muted : theme().text.base)}
          attributes={(p().bold ? TextAttributes.BOLD : 0) | (p().dimColor && p().color ? TextAttributes.DIM : 0)}
          wrapMode={p().wrap === 'wrap' ? 'word' : 'none'}
          flexShrink={p().wrap === 'wrap' ? 1 : 0}
        >
          {textOf(props.node)}
        </text>
      </Match>
      <Match when={props.node.t === 'button' || props.node.t === 'link'}>
        <box
          id={`gh-desk-${props.node.k}`}
          flexShrink={0}
          backgroundColor={isSelected() ? theme().text.base : p().plain ? undefined : theme().background.raised.max}
          onMouseUp={() => props.press(props.node)}
        >
          <text
            wrapMode="none"
            fg={isSelected() ? theme().background.base : p().dimColor ? theme().text.muted : theme().text.base}
            attributes={props.node.t === 'link' ? TextAttributes.UNDERLINE : 0}
          >
            {p().plain ? p().label : ` ${p().label} `}
          </text>
        </box>
      </Match>
      <Match when={props.node.t === 'progress'}>
        <Bar value={p().value} max={p().max} label={p().valueText} color={color(p().color)} track={theme().text.faint} />
      </Match>
    </Switch>
  )
}

function Bar(props: { value: number; max: number; label: string; color: any; track: any }) {
  const [width, setWidth] = createSignal(0)
  const room = () => Math.max(0, width() - props.label.length - 1)
  const full = () => Math.round(room() * Math.min(1, props.max ? props.value / props.max : 0))
  return (
    <box width="100%" height={1} flexDirection="row" onSizeChange={function (this: { width: number }) { setWidth(this.width) }}>
      <text wrapMode="none" fg={props.color}>{'━'.repeat(full())}</text>
      <text wrapMode="none" fg={props.track}>{'─'.repeat(room() - full())}</text>
      <text wrapMode="none" fg={props.track}>{` ${props.label}`}</text>
    </box>
  )
}

export function Panel(props: {
  context: Context
  drawing: Accessor<Drawing | undefined>
  width: number
  focused: boolean
  focus: () => void
  close: () => void
  toggleFullscreen: () => void
  failed: (err: unknown) => void
}) {
  let scroll: ScrollBoxRenderable | undefined
  const [selected, setSelected] = createSignal<string>()
  // One column of air on each side and one for the scrollbar.
  const store = useTree(props.drawing, () => props.width - 3, props.failed)
  const list = createMemo(() => pressables(store.tree))
  const press = (node: VNode) => void props.drawing()?.press(node).catch(props.failed)
  const move = (by: number) => {
    const nodes = list()
    if (!nodes.length) return
    const at = nodes.findIndex(n => n.k === selected())
    const next = nodes[at < 0 ? (by > 0 ? 0 : nodes.length - 1) : (at + by + nodes.length) % nodes.length]!
    setSelected(next.k)
    scroll?.scrollChildIntoView(`gh-desk-${next.k}`)
  }
  props.context.keymap.layer(() => ({
    enabled: () => props.focused,
    commands: [
      { bind: 'tab', title: 'Next button', group: 'GitHub', run: () => move(1) },
      { bind: 'shift+tab', title: 'Previous button', group: 'GitHub', run: () => move(-1) },
      {
        bind: 'return',
        title: 'Press',
        group: 'GitHub',
        run: () => {
          const node = list().find(n => n.k === selected())
          if (node) press(node)
        },
      },
      { bind: 'up', title: 'Up', group: 'GitHub', run: () => scroll?.scrollBy(-1) },
      { bind: 'down', title: 'Down', group: 'GitHub', run: () => scroll?.scrollBy(1) },
      { bind: 'pageup', title: 'Page up', group: 'GitHub', run: () => scroll?.scrollBy(-0.5, 'viewport') },
      { bind: 'pagedown', title: 'Page down', group: 'GitHub', run: () => scroll?.scrollBy(0.5, 'viewport') },
      { bind: 'f', title: 'Full screen', group: 'GitHub', run: () => props.toggleFullscreen() },
      { bind: 'q', title: 'Close', group: 'GitHub', run: () => props.close() },
    ],
  }))
  return (
    <scrollbox
      ref={(el: ScrollBoxRenderable) => (scroll = el)}
      flexGrow={1}
      width="100%"
      height="100%"
      paddingLeft={1}
      onMouseDown={() => props.focus()}
    >
      <Element node={store.tree} context={props.context} press={press} selected={props.focused ? selected() : undefined} />
    </scrollbox>
  )
}

export function Band(props: { context: Context; drawing: Accessor<Drawing | undefined>; failed: (err: unknown) => void }) {
  const [width, setWidth] = createSignal(0)
  const store = useTree(props.drawing, width, props.failed)
  return (
    <box width="100%" flexShrink={0} onSizeChange={function (this: { width: number }) { setWidth(this.width) }}>
      <Show when={!store.isEmpty}>
        <Element node={store.tree} context={props.context} press={node => void props.drawing()?.press(node).catch(props.failed)} />
      </Show>
    </box>
  )
}
