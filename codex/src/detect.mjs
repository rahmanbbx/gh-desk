// What one command of the chat did on GitHub. Codex gives a hook the command and what it
// printed, but not its exit code, so a push counts only with proof: git's own output or reflog.
import fs from 'node:fs'
import path from 'node:path'

import { branchOf, cloneOf, pushesBetween, repoOfClone, repoOfGh, repoOfUrl } from './git.mjs'
import {
  GH_REFUSED, NO_DIR, PUSH_FAILED, REPO_RE, SKIP_CI_RE, branchOfPushOutput, dryRunText, githubChange, githubTool, githubWrite, isAbs,
  looksPushed, normPath, outputText, pathsIn, pushedMoreThanOne, pushedRemotes, readShell, readsOnly, refusals, repoInText, toolRefused,
} from './shell.mjs'

const MAX_CHILDREN = 40
const same = (a, b) => a.toLowerCase() === b.toLowerCase()
// A command that may push without saying so: git itself, a script file, a build tool's task, or a telling word.
const MAY_PUSH = /\b(?:git|gh|push|release|deploy|publish|ship|sync)\b|\.(?:sh|bash|ps1|psm1|cmd|bat|py|js|mjs|cjs|ts|rb|pl)\b|(?:^|[\s;&|])(?:make|just|task|rake|invoke)\b/i
const native = p => (process.platform === 'win32' ? p.replace(/\//g, '\\') : p)

/** The folders to look in: absolute, existing. */
function foldersOf(list, cwd) {
  const out = []
  for (const d of list) {
    if (!d && d !== '') continue
    if (d === NO_DIR) continue
    const p = native(isAbs(d) ? d : normPath(`${cwd}/${d}`))
    if (out.includes(p)) continue
    try {
      if (fs.statSync(p).isDirectory()) out.push(p)
    } catch {
      // No such folder (any more).
    }
  }
  return out
}

// The clones holding these folders; a folder that is none itself brings the ones right under it.
async function clonesOf(dirs) {
  const out = new Map()
  for (const d of dirs) {
    const c = await cloneOf(d)
    if (c) {
      out.set(c.common, c)
      continue
    }
    let names = []
    try {
      names = fs.readdirSync(d, { withFileTypes: true }).filter(e => e.isDirectory() && fs.existsSync(path.join(d, e.name, '.git'))).slice(0, MAX_CHILDREN)
    } catch {
      continue
    }
    for (const e of names) {
      const k = await cloneOf(path.join(d, e.name))
      if (k) out.set(k.common, k)
    }
  }
  return [...out.values()]
}

/** Before a command: `gh run watch` and `gh pr checks --watch` end when the run does, so follow it now. */
export async function beforeCommand({ command, cwd, now, ps }) {
  if (!/\bgh\b[\s\S]*\bwatch\b/.test(command)) return []
  const events = []
  for (const c of readShell(command, ps, 0, cwd.replace(/\\/g, '/')).writes) {
    if (c.kind !== 'watch' && !(c.kind === 'checks' && c.auto)) continue
    const repo = c.repo === NO_DIR ? null : c.repo ?? (await repoOfGh(c.dir))
    if (!repo) continue
    if (c.kind === 'checks') events.push(await checksEvent(repo, c, now))
    // `gh run watch 123`: that run only.
    const run = c.kind === 'watch' ? Number(/\bwatch\b(?:\s+-\S+)*\s+(\d{5,})\b/.exec(c.text)?.[1]) || 0 : 0
    events.push({ type: 'watch', repo, why: 'gh watch', at: now, live: true, quick: true, open: true, ...(run ? { run } : {}) })
  }
  return events.filter(Boolean)
}

async function checksEvent(repo, c, now) {
  const head = c.num || c.head ? c.head : await branchOf(c.dir)
  return c.num || head ? { type: 'checks', repo, num: c.num || 0, head: head || '', at: now } : null
}

/** After a command: the events of this chat. */
export async function afterCommand({ command, output, cwd, start, now, ps }) {
  const events = []
  const root = cwd.replace(/\\/g, '/')
  const read = readShell(command, ps, 0, root)
  const said = outputText(output)
  const viewOnly = readsOnly(command, ps)
  const typed = read.pushes.length > 0
  const real = read.pushes.filter(p => !p.stop)
  const quick = typed && SKIP_CI_RE.test(command)

  // --- Pushes ---
  const pushes = []
  const add = (repo, branch, from, wide = false, sure = true) => {
    const old = pushes.find(p => same(p.repo, repo) && p.branch === branch)
    if (old) {
      old.from ??= from
      old.wide ||= wide
    } else pushes.push({ repo, branch, from, wide, sure })
  }
  const shows = looksPushed(said) && (typed ? real.length > 0 : !dryRunText(command, ps) && !viewOnly)
  if (shows) {
    for (const b of pushedRemotes(said)) {
      const branch = branchOfPushOutput(b.text)
      const wide = pushedMoreThanOne(b.text)
      if (branch === null && !wide && PUSH_FAILED.test(b.text)) continue
      let from
      for (const line of b.text.split('\n')) {
        const m = /^\s*(?:([0-9a-f]{7,40})\.\.[0-9a-f]{7,40}|\*\s+\[new branch\])\s+\S+\s+->\s+(\S+)\s*$/.exec(line)
        if (m && m[2] === branch) from ??= m[1] ?? ''
      }
      add(b.repo, branch, from, wide)
    }
  }
  // git's own record: a quiet push (-q), a script, a worktree, an ssh alias in the output.
  if (!viewOnly) {
    // Git does not record who pushed. During `npm test` it was a terminal or another chat: listed, no panel.
    const sure = real.length > 0 || MAY_PUSH.test(command)
    const dirs = foldersOf([root, ...read.dirs, ...pathsIn(command)], root)
    for (const c of await clonesOf(dirs)) {
      for (const p of await pushesBetween(c.common, start, now)) add(p.repo, p.branch, p.from, false, sure)
    }
  }
  // A push to an address (no remote name) leaves no record: believed when nothing says it failed.
  for (const p of real) {
    if (!p.remote || p.remote === NO_DIR || !/^[a-z+]+:\/\/|^[\w.-]+@[\w.-]+:/i.test(p.remote) || PUSH_FAILED.test(said)) continue
    const repo = await repoOfUrl(p.remote)
    if (repo && !pushes.some(x => same(x.repo, repo))) add(repo, p.branch, undefined)
  }
  for (const p of pushes) {
    events.push({ type: 'watch', repo: p.repo, why: 'push', at: start, until: now, ...(p.sure ? { open: true } : {}), ...(p.branch ? { branch: p.branch } : {}), ...(p.from !== undefined ? { from: p.from } : {}), ...(p.wide ? { wide: true } : {}), ...(quick ? { quick: true } : {}) })
  }

  // --- Workflow starts ---
  const refused = refusals(said) > 0 || GH_REFUSED.test(said)
  if (read.dispatches.length && refusals(said) < read.dispatches.length && !GH_REFUSED.test(said)) {
    for (const d of read.dispatches) {
      const repo = d.repo === NO_DIR ? null : d.repo ?? repoInText(d.text, false) ?? (await repoOfGh(d.dir))
      if (repo && !events.some(e => e.why === 'dispatch' && same(e.repo, repo))) events.push({ type: 'watch', repo, why: 'dispatch', at: start, until: now, open: true })
    }
  }

  // --- Pull requests, releases and files written with gh or the API ---
  for (const c of read.writes) {
    if (c.kind === 'watch') continue
    const made = c.kind === 'create' ? /https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(said) : null
    if (c.kind !== 'checks' && c.kind !== 'merge' && refused && !made) continue
    const repo = made?.[1] ?? (c.repo === NO_DIR ? null : c.repo) ?? (await repoOfGh(c.dir))
    if (!repo) continue
    const skip = SKIP_CI_RE.test(c.text) ? { skip: true } : {}
    if (c.kind === 'checks') events.push(await checksEvent(repo, c, now))
    else if (c.kind === 'merge') {
      // No number and no branch: the one merged last (gh may have left the branch it merged).
      events.push({ type: 'merge', repo, num: c.num || 0, head: c.head || '', at: start, until: now, open: true, ...skip })
    } else if (c.kind === 'refresh') events.push({ type: 'refresh', repo, at: now })
    else {
      if (made) events.push({ type: 'own', repo, num: Number(made[2]), at: now })
      const branch = c.head || (c.kind === 'create' ? await branchOf(c.dir) : '')
      events.push({ type: 'watch', repo, why: c.kind === 'create' ? 'pull request' : 'gh', at: start, until: now, open: true, ...(branch ? { branch } : {}), ...skip })
    }
  }

  // --- The clone on this computer ---
  const looks = foldersOf(read.looks, root)
  for (const c of await clonesOf(looks.slice(0, 5))) {
    const repo = await repoOfClone(c.top)
    if (repo) events.push({ type: 'local', repo, dir: c.top, at: now })
  }
  return events.filter(Boolean)
}

/** After a call of a GitHub MCP server that may start runs. */
export function afterMcp({ tool, args, response, start }) {
  if (!githubTool(tool, args) || response?.isError === true || response?.is_error === true || toolRefused(response)) return []
  const repo = `${String(args.owner ?? '')}/${String(args.repo ?? '')}`
  if (!REPO_RE.test(repo)) return []
  if (githubChange(tool, args)) return [{ type: 'refresh', repo, at: start }]
  if (!githubWrite(tool, args)) return []
  const what = tool.slice(tool.lastIndexOf('__') + 2)
  const num = Number(args.pullNumber ?? args.pull_number) || 0
  if (what === 'merge_pull_request') {
    const skip = SKIP_CI_RE.test(`${String(args.commit_title ?? '')}\n${String(args.commit_message ?? '')}`)
    return [{ type: 'merge', repo, num, head: '', at: start, open: true, ...(skip ? { skip: true } : {}) }]
  }
  const raw = what === 'create_pull_request' ? args.head : args.branch
  const branch = String(raw ?? '').trim().replace(/^refs\/heads\//, '').replace(/^[^:]+:/, '')
  const skip = /^(?:push_files|create_or_update_file|delete_file)$/.test(what) && SKIP_CI_RE.test(String(args.message ?? ''))
  return [{ type: 'watch', repo, why: what, at: start, open: true, ...(branch ? { branch } : {}), ...(skip ? { skip: true } : {}) }]
}
