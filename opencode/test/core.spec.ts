import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { buildCore } from '../scripts/build-core.js'

const source = readFileSync(new URL('../../hooks/register.tsx', import.meta.url), 'utf8')

test('core.js is what the build makes of register.tsx', () => {
  const built = readFileSync(new URL('../src/core.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
  expect(built === buildCore(source)).toBe(true)
})

test('Windows line ends in the source change nothing', () => {
  expect(buildCore(source.replace(/\r?\n/g, '\r\n')) === buildCore(source)).toBe(true)
})

test('the build stops when a replaced sentence is gone', () => {
  expect(() => buildCore(source.replace('No GitHub token: set', 'No token: set'))).toThrow('Expected exactly once')
})

test('the build stops at a run-time import', () => {
  expect(() => buildCore(`import { x } from 'x'\nconsole.log(x)\n${source}`)).toThrow('imports a module')
})
