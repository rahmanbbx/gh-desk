import assert from 'node:assert/strict'
import { test } from 'node:test'

import { GitHub } from '../src/github.mjs'

const answer = (status, body = {}, headers = {}) => new Response(status === 304 ? null : JSON.stringify(body), { status, headers })
test('a refused token gives way to the next one', async () => {
  const used = []
  const g = new GitHub({ tokens: async () => ['old', 'new'], fetch: async (_, o) => (used.push(o.headers.authorization), answer(o.headers.authorization === 'Bearer new' ? 200 : 401, { a: 1 })) })
  assert.deepEqual(await g.get('/x'), { status: 200, data: { a: 1 } })
  assert.deepEqual(used, ['Bearer old', 'Bearer new'])
  assert.equal(g.problem, null)
})
test('no token: said plainly, looked for again only after a while', async () => {
  let looks = 0
  const t = { now: 1e12 }
  const g = new GitHub({ now: () => t.now, tokens: async () => (looks++, []), fetch: () => assert.fail('no request without a token') })
  await g.get('/x')
  await g.get('/x')
  assert.equal(looks, 1)
  assert.match(g.problem, /gh auth login/)
  t.now += 61_000
  await g.get('/x')
  assert.equal(looks, 2)
})
test('all tokens refused: no storm of requests', async () => {
  let n = 0
  const g = new GitHub({ tokens: async () => ['a'], fetch: async () => (n++, answer(401)) })
  for (let i = 0; i < 10; i += 1) assert.equal((await g.get('/x')).status, 401)
  assert.equal(n, 1)
  assert.match(g.problem, /rejected/)
})
test('the rate limit is waited out', async () => {
  let n = 0
  const t = { now: 1e12 }
  const g = new GitHub({ now: () => t.now, tokens: async () => ['a'], fetch: async () => (n++, n === 1 ? answer(403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(t.now / 1000 + 100) }) : answer(200, [])) })
  assert.equal((await g.get('/x')).status, 429)
  assert.equal((await g.get('/x')).status, 429)
  assert.equal(n, 1)
  t.now += 101_000
  assert.equal((await g.get('/x')).status, 200)
})
test('a plain 403 is no rate limit', async () => {
  const g = new GitHub({ tokens: async () => ['a'], fetch: async () => answer(403) })
  assert.equal((await g.get('/x')).status, 403)
  assert.equal(g.limitedUntil, 0)
})
test('an unchanged answer comes from the cache', async () => {
  const g = new GitHub({ tokens: async () => ['a'], fetch: async (_, o) => (o.headers['if-none-match'] === '"1"' ? answer(304) : answer(200, { v: 1 }, { etag: '"1"' })) })
  await g.get('/x')
  assert.deepEqual(await g.get('/x'), { status: 200, data: { v: 1 } })
})
test('requests that start together share one search for a token', async () => {
  let looks = 0
  const g = new GitHub({ tokens: async () => (looks++, ['a']), fetch: async () => answer(200, []) })
  await Promise.all([g.get('/x'), g.get('/y'), g.get('/z')])
  assert.equal(looks, 1)
})
