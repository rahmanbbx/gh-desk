import assert from 'node:assert/strict'
import { test } from 'node:test'

import { Desk, runsOf } from '../src/desk.mjs'
import { GitHub } from '../src/github.mjs'
import { FakeGitHub } from './fake-github.mjs'

const T0 = Date.parse('2026-12-28T10:00:00Z')
function setup({ seconds = 20 } = {}) {
  const t = { now: T0 }
  const now = () => t.now
  const hub = new FakeGitHub({ now, seconds })
  const events = []
  const github = new GitHub({ fetch: hub.fetch, tokens: async () => ['t'], now })
  const make = () => new Desk('chat-00000001', { github, now, readEvents: (_, from) => ({ events: events.slice(from), next: events.length }), local: async () => null })
  const desk = make()
  events.push({ type: 'start', at: T0 - 60_000 })
  const go = async (d, s) => {
    for (let i = 0; i < s; i += 1) {
      t.now += 1000
      await d.tick()
    }
  }
  return { t, hub, events, desk, make, go, push: (branch = 'main', more = {}) => events.push({ type: 'watch', repo: 'acme/app', why: 'push', at: t.now, branch, open: true, ...more }) }
}
const block = d => d.snapshot().repos[0]

test('a push: waiting, then the run step by step, then done and quiet', async () => {
  const { t, hub, desk, go, push } = setup()
  hub.commit('acme/app', 'main', 'old', { at: T0 - 9e6 })
  hub.commit('acme/app', 'main', 'new thing')
  push()
  await desk.tick()
  assert.equal(block(desk).waiting, true)
  assert.deepEqual(block(desk).commits.map(c => c.title), ['new thing'])
  hub.run('acme/app', { at: t.now + 3000 })
  await go(desk, 10)
  let r = block(desk).runs[0]
  assert.equal(r.status, 'in_progress')
  assert.equal(block(desk).waiting, false)
  assert.ok(r.jobs[0].steps.some(s => s.status === 'in_progress'))
  await go(desk, 25)
  r = block(desk).runs[0]
  assert.equal(r.conclusion, 'success')
  assert.ok(r.jobs[0].steps.every(s => s.status === 'completed'), 'the last look has every step')
  // Long after: the runs are not asked for any more.
  await go(desk, 200)
  assert.equal(desk.live, false)
  hub.asked.length = 0
  await go(desk, 50)
  assert.equal(hub.asked.filter(u => /actions\/runs\?per_page=30/.test(u)).length, 0)
})
test('runs of other branches, schedules and older ones stay out', async () => {
  const { hub, desk, go, push } = setup()
  hub.commit('acme/app', 'main', 'x')
  hub.commit('acme/app', 'feature', 'y')
  hub.run('acme/app', { at: T0 - 600_000 })
  hub.run('acme/app', { branch: 'main' })
  hub.run('acme/app', { branch: 'feature', event: 'schedule' })
  const mine = hub.run('acme/app', { branch: 'feature' })
  push('feature')
  await go(desk, 8)
  assert.deepEqual(block(desk).runs.map(r => r.id), [mine.id])
})
test('a run started by the end of another one (workflow_run) is followed', async () => {
  const { hub, desk, go, events, t } = setup({ seconds: 200 })
  hub.commit('acme/app', 'main', 'x')
  events.push({ type: 'watch', repo: 'acme/app', why: 'dispatch', at: t.now, open: true })
  hub.run('acme/app', { event: 'workflow_dispatch' })
  const next = hub.run('acme/app', { workflow: 'deploy', event: 'workflow_run', at: T0 + 206_000 })
  await go(desk, 215)
  assert.ok(block(desk).runs.some(r => r.id === next.id))
})
test('a restarted server finds the same runs', async () => {
  const { hub, desk, make, go, push, t } = setup()
  hub.commit('acme/app', 'main', 'x')
  hub.run('acme/app')
  push()
  await go(desk, 60)
  t.now += 3600_000
  const again = make()
  await again.tick()
  assert.deepEqual(block(again).runs.map(r => [r.id, r.conclusion]), block(desk).runs.map(r => [r.id, r.conclusion]))
  assert.equal(block(again).waiting, false)
})
test('no run comes: the wait ends', async () => {
  const { hub, desk, go, push } = setup()
  hub.commit('acme/app', 'main', 'x')
  push()
  await go(desk, 100)
  assert.equal(block(desk).waiting, true)
  await go(desk, 60)
  assert.equal(block(desk).waiting, false)
  assert.equal(desk.live, false)
})
test('[skip ci] never says it waits', async () => {
  const { hub, desk, go, push } = setup()
  hub.commit('acme/app', 'main', 'x')
  push('main', { quick: true })
  await go(desk, 3)
  assert.equal(block(desk).waiting, false)
})
test('a re-run of an old run is followed', async () => {
  const { hub, desk, go, events, t } = setup()
  hub.commit('acme/app', 'main', 'x')
  const run = hub.run('acme/app', { at: T0 - 3600_000 })
  Object.assign(run, { at: t.now + 1000, attempt: 2 })
  events.push({ type: 'watch', repo: 'acme/app', why: 'dispatch', at: t.now, open: true })
  await go(desk, 6)
  assert.equal(block(desk).runs[0]?.id, run.id)
  assert.equal(block(desk).runs[0].status, 'in_progress')
})
test('gh run watch shows a run that began long before', async () => {
  const { hub, desk, go, events, t } = setup({ seconds: 900 })
  hub.commit('acme/app', 'main', 'x')
  const run = hub.run('acme/app', { at: T0 - 300_000 })
  events.push({ type: 'watch', repo: 'acme/app', why: 'gh watch', at: t.now, live: true, quick: true })
  await go(desk, 2)
  assert.equal(block(desk).runs[0]?.id, run.id)
})
test('commits pushed by this chat show even when made before it', async () => {
  const { hub, desk, push } = setup()
  const base = hub.commit('acme/app', 'main', 'base', { at: T0 - 9e8 })
  hub.commit('acme/app', 'main', 'made yesterday', { at: T0 - 8e7 })
  push('main', { from: base.slice(0, 7) })
  await desk.tick()
  assert.deepEqual(block(desk).commits.map(c => c.title), ['made yesterday'])
})
test('a pull request with its checks; merged on the website it moves to the base branch', async () => {
  const { hub, desk, go, push, t } = setup()
  hub.commit('acme/app', 'main', 'base', { at: T0 - 9e8 })
  hub.commit('acme/app', 'feature', 'work')
  hub.run('acme/app', { branch: 'feature', event: 'pull_request' })
  const p = hub.pull('acme/app')
  push('feature', { from: '' })
  await go(desk, 90)
  assert.equal(block(desk).pulls[0].checks, 'ok')
  assert.equal(block(desk).pulls[0].state, 'open')
  assert.equal(block(desk).pulls[0].files, 2)
  const at = new Date(t.now).toISOString()
  Object.assign(p, { state: 'closed', merged_at: at, closed_at: at, updated_at: at })
  hub.commit('acme/app', 'main', 'Merge pull request #1')
  const run = hub.run('acme/app', { branch: 'main' })
  await go(desk, 70)
  assert.equal(block(desk).pulls[0].state, 'merged')
  assert.ok(block(desk).runs.some(r => r.id === run.id))
  assert.equal(block(desk).branch, 'main')
})
test('gh pr merge that did not merge shows nothing new; one that did follows the base', async () => {
  const { hub, desk, go, events, t } = setup()
  hub.commit('acme/app', 'main', 'base')
  const p = hub.pull('acme/app', { at: T0 - 9e7 })
  events.push({ type: 'merge', repo: 'acme/app', num: 1, head: '', at: t.now })
  await go(desk, 2)
  assert.equal(block(desk).waiting, false)
  const at = new Date(t.now).toISOString()
  Object.assign(p, { state: 'closed', merged_at: at, closed_at: at })
  await go(desk, 6)
  assert.equal(block(desk).waiting, true)
})
test('an unknown repository says so and is left alone', async () => {
  const { hub, desk, go, push } = setup()
  push()
  await go(desk, 5)
  assert.match(block(desk).problem, /Not found/)
  hub.asked.length = 0
  await go(desk, 50)
  assert.ok(hub.asked.length <= 2, `asked ${hub.asked.length} times`)
})
test('GitHub down for a moment: what was there stays', async () => {
  const { hub, desk, go, push } = setup()
  hub.commit('acme/app', 'main', 'x')
  hub.run('acme/app')
  push()
  await go(desk, 8)
  hub.fail = 502
  await go(desk, 80)
  assert.equal(block(desk).runs.length, 1)
  assert.equal(block(desk).commits.length, 1)
  hub.fail = null
  await go(desk, 70)
  assert.equal(block(desk).runs[0].conclusion, 'success')
})
test('a hidden repository goes and comes back with its next push', async () => {
  const { hub, desk, go, push, events, t } = setup()
  hub.commit('acme/app', 'main', 'x')
  push()
  await go(desk, 2)
  events.push({ type: 'hide', repo: 'ACME/app', at: t.now })
  await desk.tick()
  assert.equal(desk.snapshot().repos.length, 0)
  push()
  await desk.tick()
  assert.equal(desk.snapshot().repos.length, 1)
})
test('runsOf: a mark of one branch is not met by another', () => {
  const run = (id, branch, at) => ({ id, branch, startedAt: at, endedAt: at + 1000, status: 'completed', event: 'push' })
  const got = runsOf([{ at: 0, grace: 1000, branches: ['a'] }], [run(1, 'a', 100), run(2, 'b', 100)], 5000)
  assert.deepEqual(got.runs.map(r => r.id), [1])
})
test('a command that took ten minutes: its run is still waited for, counted from its end', async () => {
  const { hub, desk, go, push, t } = setup()
  hub.commit('acme/app', 'main', 'x')
  const at = t.now
  t.now += 600_000
  push('main', { at, until: t.now })
  await go(desk, 2)
  assert.equal(block(desk).waiting, true)
  const run = hub.run('acme/app')
  await go(desk, 8)
  assert.equal(block(desk).runs[0]?.id, run.id)
})
test('runsOf: a watched run id takes that run only', () => {
  const run = id => ({ id, branch: 'main', sha: `s${id}`, startedAt: 100, endedAt: 0, status: 'in_progress', attempt: 1, event: 'push' })
  const got = runsOf([{ at: 200, grace: 1000, branches: null, live: true, run: 2 }], [run(1), run(2)], 300)
  assert.deepEqual(got.runs.map(r => r.id), [2])
})
test('runsOf: a workflow start does not take the pushes of others', () => {
  const run = (id, event, attempt = 1) => ({ id, branch: 'main', sha: `s${id}`, startedAt: 100, endedAt: 200, status: 'completed', attempt, event })
  const got = runsOf([{ at: 0, grace: 1000, branches: null, dispatch: true }], [run(1, 'push'), run(2, 'workflow_dispatch'), run(3, 'push', 2)], 5000)
  assert.deepEqual(got.runs.map(r => r.id), [2, 3])
})
test('runsOf: in a busy repository the mark ends, whoever pushes on', () => {
  const runs = Array.from({ length: 40 }, (_, i) => ({ id: i, branch: 'main', sha: `s${i}`, startedAt: i * 10_000, endedAt: i * 10_000 + 30_000, status: 'completed', attempt: 1, event: 'push' }))
  const got = runsOf([{ at: 0, grace: 50_000, branches: ['main'] }], runs, 400_000)
  assert.equal(got.runs.length, 6)
  assert.equal(got.polling, false)
})
test('GitHub down at the first look: asked again until it answers, ever more seldom', async () => {
  const { hub, desk, go, push } = setup()
  hub.commit('acme/app', 'main', 'x')
  hub.run('acme/app')
  hub.fail = 502
  push()
  await go(desk, 400)
  assert.ok(hub.asked.filter(u => /actions\/runs\?/.test(u)).length < 15)
  hub.fail = null
  await go(desk, 70)
  assert.equal(block(desk).runs[0]?.conclusion, 'success')
})
test('more live runs than fit: only the newest are followed', async () => {
  const { hub, desk, go, push } = setup({ seconds: 900 })
  hub.commit('acme/app', 'main', 'x')
  for (let i = 0; i < 14; i += 1) hub.run('acme/app', { workflow: `w${i}` })
  push()
  await go(desk, 12)
  assert.equal(block(desk).runs.length, 8)
})
