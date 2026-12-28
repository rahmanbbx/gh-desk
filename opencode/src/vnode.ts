// What the engine draws, as plain data. view.tsx turns it into terminal elements.
export type VNode = {
  /** Unique among its siblings: Solid keeps the elements whose key stays. */
  k: string
  t: string
  p: Record<string, any>
  c: VNode[]
  /** The text of a text node, null for an element. */
  s: string | null
}

export function h(type: string, props: Record<string, any> | null, ...children: unknown[]): VNode {
  const { key, ...rest } = props ?? {}
  const c: VNode[] = []
  let text = ''
  const flush = () => {
    if (text) c.push({ k: `#${c.length}`, t: '#text', p: {}, c: [], s: text })
    text = ''
  }
  const add = (child: unknown) => {
    if (child === null || child === undefined || typeof child === 'boolean') return
    if (Array.isArray(child)) child.forEach(add)
    else if (typeof child === 'object') {
      flush()
      const node = child as VNode
      c.push(node.k ? node : { ...node, k: `#${c.length}:${node.t}` })
    } else text += String(child)
  }
  children.forEach(add)
  flush()
  return { k: key === undefined ? '' : String(key), t: type, p: rest, c, s: null }
}

export const textOf = (node: VNode): string => node.s ?? node.c.map(textOf).join('')

/** Buttons and links, top to bottom. */
export function pressables(node: VNode | null): VNode[] {
  if (!node) return []
  if (node.t === 'button' || node.t === 'link') return [node]
  return node.c.flatMap(pressables)
}
