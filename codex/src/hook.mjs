// The hook Codex runs at the start of a chat and around its commands. It writes what it found
// for the server and, when something started on GitHub, asks the model to open the panel.
// It never blocks a command: any trouble ends quietly with exit code 0.
import fs from 'node:fs'
import os from 'node:os'

import { afterCommand, afterMcp, beforeCommand } from './detect.mjs'
import { setHome } from './shell.mjs'
import { append, config, prune, read, validId, viewedAt } from './store.mjs'

// "codex-tui", "codex_exec", "Codex Desktop"...: which Codex this chat runs in.
function originatorOf(transcript) {
  try {
    const fd = fs.openSync(transcript, 'r')
    try {
      const buf = Buffer.alloc(4096)
      const text = buf.subarray(0, fs.readSync(fd, buf, 0, buf.length, 0)).toString('utf8')
      return /"originator":"([^"\\]{1,80})"/.exec(text)?.[1] ?? ''
    } finally {
      fs.closeSync(fd)
    }
  } catch {
    return ''
  }
}

const VIEWED_MS = 15_000
/** Whether to ask for the panel now: not when it is on screen, and in a terminal once per chat. */
export function shouldAsk(history, now, { viewedAt = 0 } = {}) {
  if (viewedAt && now - viewedAt < VIEWED_MS) return false
  // Counted from the last start or resume: a restarted Codex has no panel open.
  const asked = history.slice(history.findLastIndex(e => e.type === 'start' || e.type === 'resume') + 1).some(e => e.type === 'asked')
  // An app panel that was open and is closed now opens again for new work, as in Claude Code.
  return !asked || viewedAt > 0
}

const WORDS = { push: 'pushed to', dispatch: 'started a workflow in', merge: 'merged a pull request in', 'pull request': 'opened a pull request in', 'gh watch': 'follows a run of' }
export const askText = e =>
  // No branch or other free text here: a command's output may hold anything, and this reaches the model.
  `GitHub Desk: this command ${WORDS[e.type === 'merge' ? 'merge' : e.why] ?? 'changed'} the GitHub repository ${e.repo.slice(0, 140)}. ` +
  'Call the show_github tool of the gh-desk MCP server once now, with no arguments, so the user sees the live GitHub panel. If it names a panel file, open that file for the user as it says. ' +
  'Then go on with the task. Do not report on the runs unless the user asks.'

export async function handle(input, now = Date.now()) {
  const id = input.session_id
  if (!validId(id)) return null
  const event = input.hook_event_name
  if (event === 'SessionStart') {
    // A resumed chat keeps its start; /clear begins a new chat with an id of its own.
    if (read(id).events.some(e => e.type === 'start')) {
      if (input.source !== 'compact') append(id, [{ type: 'resume', at: now }])
    } else append(id, [{ type: 'start', at: now, cwd: input.cwd, originator: originatorOf(input.transcript_path) }])
    prune(now)
    return null
  }
  const tool = String(input.tool_name ?? '')
  const command = tool === 'Bash' ? String(input.tool_input?.command ?? '') : ''
  const cwd = String(input.cwd ?? '')
  // Codex runs PowerShell on Windows and the user's shell elsewhere; both are named Bash here.
  const ps = process.platform === 'win32'
  let events = []
  if (event === 'PreToolUse') {
    if (!command || !cwd) return null
    events = await beforeCommand({ command, cwd, now, ps })
    append(id, [{ type: 'begin', call: input.tool_use_id, at: now }, ...events])
  } else if (event === 'PostToolUse') {
    if (command && cwd) {
      const begun = read(id).events.findLast(e => e.type === 'begin' && e.call === input.tool_use_id)
      events = await afterCommand({ command, output: input.tool_response, cwd, start: begun?.at ?? now - 1000, now, ps })
    } else if (tool.startsWith('mcp__')) {
      events = afterMcp({ tool, args: input.tool_input ?? {}, response: input.tool_response, start: now })
    }
    append(id, events)
  } else return null

  const first = events.find(e => e.open)
  if (!first || config().autoOpen === false) return null
  if (!shouldAsk(read(id).events, now, { viewedAt: viewedAt(id) })) return null
  append(id, [{ type: 'asked', at: now, originator: originatorOf(input.transcript_path) }])
  return { hookSpecificOutput: { hookEventName: event, additionalContext: askText(first) } }
}

async function main() {
  setHome(os.homedir().replace(/\\/g, '/'))
  const out = await handle(JSON.parse(fs.readFileSync(0, 'utf8')))
  if (out) process.stdout.write(`${JSON.stringify(out)}\n`)
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url))) {
  main().catch(err => {
    if (process.env.GH_DESK_DEBUG) process.stderr.write(`gh-desk: ${String(err?.stack ?? err)}\n`)
  })
}
