import type { h } from './vnode.js'

/** The Claude Code mod's register(on), with state of its own on every call. */
export function createCore(factory: typeof h): (on: (...args: any[]) => unknown) => void
