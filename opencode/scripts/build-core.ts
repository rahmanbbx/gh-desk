// Builds src/core.js from the Claude Code mod's own source (../hooks/register.tsx), so both
// versions share one engine: push detection, polling, commits, pull requests and the pane's layout.
//
//   bun run core    write src/core.js
//   bun run check    fail when src/core.js no longer matches the source
import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SOURCE = fileURLToPath(new URL('../../hooks/register.tsx', import.meta.url))
const TARGET = fileURLToPath(new URL('../src/core.js', import.meta.url))

// Words that are only true in Claude Code. Each must be found exactly once, or the build stops:
// a change in the source is then looked at by a person instead of being lost.
const WORDS: [from: string, to: string][] = [
  [
    'No GitHub token: set GITHUB_TOKEN, or connect the github MCP server with a token',
    'No GitHub token: run gh auth login, or set GITHUB_TOKEN',
  ],
  ['The mod checks again every 10 minutes.', 'The plugin checks again every 10 minutes.'],
]

// GitHub's newer tokens (those of Actions and GitHub Apps since 2026) also have dots and dashes:
// cut at the first one, a token is refused, and hidden only so far, its end is written to the log.
const TOKENS: [from: string, to: string][] = [
  ['(?:github_pat_|gh[pousr]_)[A-Za-z0-9_]{20,}', '(?:github_pat_|gh[pousr]_)[A-Za-z0-9_.-]{20,}'],
  ['github_pat_\\w+|gh[pousr]_\\w+', 'github_pat_[\\w.-]+|gh[pousr]_[\\w.-]+'],
  // The source has a backspace character here where \b was meant, so "Bearer ..." was not hidden.
  ['\x08(bearer|basic|token)', '\\b(bearer|basic|token)'],
]

// Claude Code keeps one shell per chat, so a cd lasts. OpenCode says where each command starts.
const FOLDER = { from: 'shellDirs.get(tool)', to: 'args.startDir', times: 3 }

export function buildCore(source: string): string {
  let text = source.replace(/\r\n/g, '\n')
  for (const [from, to] of [...WORDS, ...TOKENS]) {
    if (text.split(from).length !== 2) throw new Error(`Expected exactly once in register.tsx: "${from}"`)
    text = text.replace(from, () => to)
  }
  if (text.split(FOLDER.from).length !== FOLDER.times + 1) throw new Error(`Expected ${FOLDER.times} times in register.tsx: "${FOLDER.from}"`)
  text = text.replaceAll(FOLDER.from, FOLDER.to)
  const js = new Bun.Transpiler({
    loader: 'tsx',
    target: 'node',
    tsconfig: { compilerOptions: { jsx: 'react', jsxFactory: 'h', jsxFragmentFactory: 'Fragment' } },
  }).transformSync(text)
  if (/^\s*import\b/m.test(js)) throw new Error('register.tsx imports a module at run time: the OpenCode build has no place for it')
  const exports = js.match(/^export .*$/gm) ?? []
  if (exports.length !== 1 || !exports[0]!.startsWith('export const register =')) {
    throw new Error(`Expected one export, "register"; found: ${exports.join(' | ') || 'none'}`)
  }
  // One copy of the module's state per chat: OpenCode keeps several chats open in one process.
  return `// GENERATED from hooks/register.tsx by scripts/build-core.ts. Do not edit: run "bun run core".
export function createCore(h) {
${js.replace('export const register =', 'const register =').trimEnd()}
return register;
}
`
}

if (import.meta.main) {
  const built = buildCore(readFileSync(SOURCE, 'utf8'))
  if (process.argv.includes('--check')) {
    const now = readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n')
    if (now !== built) {
      console.error('src/core.js is out of date: run "bun run core"')
      process.exit(1)
    }
    console.log('src/core.js matches hooks/register.tsx')
  } else {
    writeFileSync(TARGET, built)
    console.log(`src/core.js written (${built.length} bytes)`)
  }
}
