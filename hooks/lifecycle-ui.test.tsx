import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.now()
const CTRL = false
const iso = (t: number) => new Date(t).toISOString()

type Seen = {
  urls: string[]
  toasts: string[]
  opens: number
  logs: string[]
  // Programmable GitHub: returns [status, body, headers?].
  gh: (url: string, now: number) => [number, unknown, Record<string, string>?]
  pushOut?: unknown
  during?: () => Promise<void>
  fetchHook?: (url: string) => Promise<void>
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const eng = (on: any, seen: Seen) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  const clock = mock.clock(on, { now: NOW })
  mock.store(on)
  on('session.id', () => ({ value: 'test-session' }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => {
    seen.opens += 1
    return { value: { isPlaced: true } }
  })
  on('ui.toast', (_: unknown, e: unknown) => {
    seen.toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'https://github.com/octo/app.git\n', stderr: '' } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.list', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', () => ({ value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }))
  on('http.fetch', async (_: unknown, e: unknown) => {
    const url = String((e as { url?: string }).url ?? '')
    if (seen.fetchHook) await seen.fetchHook(url)
    seen.urls.push(url)
    const [status, body, headers] = seen.gh(url, clock.now())
    return { value: { status, ok: status >= 200 && status < 300, headers: headers ?? {}, text: JSON.stringify(body) } }
  })
  on('tool.call', async () => {
    if (seen.during) await seen.during()
    return { result: seen.pushOut ?? {} }
  })
  return clock
}

const PUSH_OUT = { stdout: 'To https://github.com/octo/app.git\n   37846b8..5b191de  main -> main\n', stderr: '' }

const mkRun = (o: Record<string, unknown>) => ({
  id: 1,
  name: 'ci',
  event: 'push',
  head_branch: 'main',
  head_sha: 'abcdef0123',
  status: 'completed',
  conclusion: 'success',
  html_url: 'https://github.com/octo/app/actions/runs/1',
  created_at: iso(NOW),
  run_started_at: iso(NOW),
  updated_at: iso(NOW),
  ...o,
})

const base = (runs: () => unknown[], jobs?: (url: string) => [number, unknown]) => (url: string): [number, unknown, Record<string, string>?] => {
  if (/\/jobs/.test(url)) return jobs ? jobs(url) : [200, { jobs: [] }]
  if (/\/actions\/runs\/\d+$/.test(url)) {
    const id = Number(/runs\/(\d+)$/.exec(url)![1])
    const r = (runs() as { id: number }[]).find(x => x.id === id)
    return r ? [200, r] : [404, {}]
  }
  if (/\/actions\/runs/.test(url)) return [200, { workflow_runs: runs() }]
  if (/\/commits\?/.test(url)) return [200, []]
  if (/\/pulls\?/.test(url)) return [200, []]
  if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return [200, { default_branch: 'main', full_name: 'octo/app' }]
  return [200, {}]
}

const START = { cwd: 'C:/repo', surface: 'desktop', isInteractive: true } as const

const PANE = { plugin: 'gh-desk', component: 'Pane', requestId: 'github', surface: 'desktop', props: { title: 'GitHub', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as never
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pane = async ($: any, fn: (ui: any) => Promise<void>) => {
  const ui = await $.ui.mount(PANE)
  try {
    await fn(ui)
  } finally {
    await ui.unmount()
  }
}
// Opens the Actions tab and one card's steps, then draws the pane again.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const openCard = async ($: any, id: number, fn: (ui: any) => Promise<void>) => {
  // A failed run opens Actions by itself: press the button only when the section is closed.
  await pane($, async ui => {
    if (!(await ui.find({ key: `toggle-${id}` }))) await ui.press({ key: 'tab-octo/app-actions' })
  })
  await pane($, async ui => {
    await ui.press({ key: `toggle-${id}` })
  })
  await pane($, fn)
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const actionsCount = async ($: any) => {
  let n = -1
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await pane($, async (ui: any) => {
    const b = await ui.find({ type: 'Button', text: /Actions \d+/ })
    n = b ? Number(/Actions (\d+)/.exec(String(b.text ?? b.label ?? JSON.stringify(b)))![1]) : -1
  })
  return n
}

// R1-T5-01: the push happened early in a long command; the run it started is older than 20 s when the command ends.
test('R1-T5-01 a run started by a push in the middle of a long command is still shown', async ($, on) => {
  let pushedAt = 0
  const seen: Seen = {
    urls: [],
    toasts: [],
    opens: 0,
    logs: [],
    pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null, created_at: iso(pushedAt + 2000), run_started_at: iso(pushedAt + 2000) })]),
  }
  const clock = eng(on, seen)
  seen.during = async () => {
    pushedAt = clock.now()
    // `git push && sleep 60 && gh run list`: the command runs a minute after the push.
    await clock.advance(CTRL ? 1000 : 60_000)
  }
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main && sleep 60 && gh run list' })
  for (let i = 0; i < 3; i++) await clock.advance(5000)
  expect(await actionsCount($)).toBe(1)
})

// R1-T5-02: a secondary limit (retry-after 30) must not stop polling until the primary window resets.
test('R1-T5-02 a short retry-after pause is not stretched to the primary reset time', async ($, on) => {
  let limited = false
  const inner = base(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null, created_at: iso(clockNow()), run_started_at: iso(clockNow()) })])
  let clockNow = () => NOW
  const seen: Seen = {
    urls: [],
    toasts: [],
    opens: 0,
    logs: [],
    pushOut: PUSH_OUT,
    gh: (url, now) => {
      if (!limited && /actions\/runs\?/.test(url)) {
        limited = true
        return [403, {}, { 'retry-after': '30', 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': String(Math.floor((now + 3000_000) / 1000)) }]
      }
      return inner(url)
    },
  }
  const clock = eng(on, seen)
  clockNow = () => clock.now()
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  // First look hits the limit. 30 s later GitHub accepts requests again; the watch lasts 150 s.
  for (let i = 0; i < 14; i++) await clock.advance(5000)
  expect(await actionsCount($)).toBe(1)
})

// R1-T5-03: the jobs request fails on the poll that sees the run complete.
test('R1-T5-03 a run that completes while its jobs request fails does not keep stale steps', async ($, on) => {
  let phase = 0
  const seen: Seen = {
    urls: [],
    toasts: [],
    opens: 0,
    logs: [],
    pushOut: PUSH_OUT,
    gh: base(
      () => [mkRun({ id: 5, status: phase === 0 ? 'in_progress' : 'completed', conclusion: phase === 0 ? null : 'failure', created_at: iso(NOW), run_started_at: iso(NOW) })],
      () => {
        if (phase === 1) return [500, {}]
        const done = phase >= 2
        return [200, { jobs: [{ id: 9, name: 'build', status: done ? 'completed' : 'in_progress', conclusion: done ? 'failure' : null, steps: [{ name: 'Test', status: done ? 'completed' : 'in_progress', conclusion: done ? 'failure' : null }] }] }]
      },
    ),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  expect(await actionsCount($)).toBe(1)
  phase = 1 // run completed, jobs endpoint has a hiccup
  await clock.advance(5000)
  phase = 2 // GitHub is fine again
  for (let i = 0; i < 6; i++) await clock.advance(5000)
  await openCard($, 5, async ui => {
    expect(await ui.find({ type: 'Text', text: /✗ Test/ })).toBeTruthy()
  })
})

// R1-T5-04: a schedule run in the same repository is not this chat's push.
test('R1-T5-04 a schedule run is not shown for a push', async ($, on) => {
  const seen: Seen = {
    urls: [],
    toasts: [],
    opens: 0,
    logs: [],
    pushOut: PUSH_OUT,
    gh: base(() => [
      mkRun({ id: 5, head_branch: 'main', created_at: iso(NOW + 1000), run_started_at: iso(NOW + 1000) }),
      mkRun({ id: 7, head_branch: 'main', event: 'schedule', created_at: iso(NOW + 3000), run_started_at: iso(NOW + 3000) }),
    ]),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  expect(await actionsCount($)).toBe(1)
})

// R1-T5-05: more than 50 jobs (a matrix) are cut at the first page.
test('R1-T5-05 jobs beyond the first 50 are fetched', async ($, on) => {
  const jobs = (n: number, from: number) => Array.from({ length: n }, (_, i) => ({ id: from + i, name: `j${from + i}`, status: 'completed', conclusion: 'success', steps: [] }))
  const seen: Seen = {
    urls: [],
    toasts: [],
    opens: 0,
    logs: [],
    pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, created_at: iso(NOW + 1000), run_started_at: iso(NOW + 1000) })], url => (/page=2/.test(url) ? [200, { total_count: 60, jobs: jobs(10, 51) }] : [200, { total_count: 60, jobs: jobs(50, 1) }])),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  await openCard($, 5, async ui => {
    expect(await ui.find({ type: 'Text', text: /job: j60/ })).toBeTruthy()
  })
})

// R1-T5-06: a run waiting for approval is not a failure.
test('R1-T5-06 a run that needs approval is not announced as failed', async ($, on) => {
  const seen: Seen = {
    urls: [],
    toasts: [],
    opens: 0,
    logs: [],
    pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, status: 'completed', conclusion: 'action_required', created_at: iso(NOW + 1000), run_started_at: iso(NOW + 1000) })]),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  expect(seen.toasts.some(t => /failed/.test(t))).toBe(false)
})

// R1-T5-08: a run trimmed from the list (7th+ workflow of one push) is never seen again, even when re-run.
test('R1-T5-08 a re-run of a run that was trimmed off the list is shown', async ($, on) => {
  let t0 = NOW
  let rerun = false
  const many = () => {
    const out: unknown[] = []
    for (let i = 1; i <= 8; i++) {
      const started = t0 + 1000 + i * 100
      out.push(mkRun({ id: i, name: `wf${i}`, created_at: iso(t0 + 1000 + i * 100), run_started_at: iso(i === 1 && rerun ? t0 + 90_000 : started), status: i === 1 && rerun ? 'in_progress' : 'completed', conclusion: i === 1 && rerun ? null : 'success', updated_at: iso(started + 5000) }))
    }
    return out
  }
  const seen: Seen = { urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT, gh: base(many) }
  const clock = eng(on, seen)
  t0 = clock.now()
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  expect(await actionsCount($)).toBe(6) // newest six kept, wf1 and wf2 trimmed
  await clock.advance(60_000)
  rerun = true
  await $.tool.call({ tool: 'Bash', command: 'gh run rerun 1' })
  await clock.advance(3500)
  await clock.advance(5000)
  await pane($, async ui => {
    await ui.press({ key: 'tab-octo/app-actions' })
  })
  await pane($, async ui => {
    expect(await ui.find({ type: 'Text', text: /wf1/ })).toBeTruthy()
  })
})

// Controls: the same probes without the trigger, to show the harness sees runs, steps and jobs.
test('control: a quick push shows its run, jobs and steps', async ($, on) => {
  let t0 = NOW
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, created_at: iso(t0 + 1000), run_started_at: iso(t0 + 1000) })], () => [200, { jobs: [{ id: 9, name: 'build', status: 'completed', conclusion: 'failure', steps: [{ name: 'Test', status: 'completed', conclusion: 'failure' }] }, { id: 10, name: 'j60', status: 'completed', conclusion: 'success', steps: [] }] }]),
  }
  const clock = eng(on, seen)
  t0 = clock.now()
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  expect(await actionsCount($)).toBe(1)
  await openCard($, 5, async ui => {
    expect(await ui.find({ type: 'Text', text: /✗ Test/ })).toBeTruthy()
    expect(await ui.find({ type: 'Text', text: /job: j60/ })).toBeTruthy()
  })
})

test('control: a limit with retry-after 30 and a reset in 30 s recovers', async ($, on) => {
  let limited = false
  let clockNow = () => NOW
  const inner = base(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null, created_at: iso(clockNow()), run_started_at: iso(clockNow()) })])
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: (url, now) => {
      if (!limited && /actions\/runs\?/.test(url)) {
        limited = true
        return [403, {}, { 'retry-after': '30', 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': String(Math.floor((now + 30_000) / 1000)) }]
      }
      return inner(url)
    },
  }
  const clock = eng(on, seen)
  clockNow = () => clock.now()
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  for (let i = 0; i < 14; i++) await clock.advance(5000)
  expect(await actionsCount($)).toBe(1)
})

test('control: the run of a short command shows', async ($, on) => {
  let pushedAt = 0
  const seen: Seen = { urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT, gh: base(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null, created_at: iso(pushedAt + 2000), run_started_at: iso(pushedAt + 2000) })]) }
  const clock = eng(on, seen)
  seen.during = async () => {
    pushedAt = clock.now()
    await clock.advance(5000)
  }
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main && sleep 5' })
  for (let i = 0; i < 3; i++) await clock.advance(5000)
  expect(await actionsCount($)).toBe(1)
})
// ---- round 1 additions ----
const pullsView = async ($: any, fn: (ui: any) => Promise<void>) => {
  await pane($, async ui => {
    // A PR opens its section by itself: press the button only when the section is closed.
    if (!(await ui.find({ type: 'Text', text: /#7/ }))) await ui.press({ key: 'tab-octo/app-pulls' })
  })
  await pane($, fn)
}

// R1-T5-09: a re-run that turns a failed PR check green never updates the cached "fail".
test('R1-T5-09 a PR whose failed check was re-run and passed shows passing checks', async ($, on) => {
  let phase = 1
  const inner = base(() => [])
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: (url, now) => {
      if (/\/pulls\?/.test(url)) return [200, [{ number: 7, title: 'feat', updated_at: iso(now), created_at: iso(now), head: { sha: 'h1abcdef', ref: 'feat' }, base: { ref: 'main' }, html_url: 'https://github.com/octo/app/pull/7' }]]
      if (/\/pulls\/7$/.test(url)) return [200, { changed_files: 1 }]
      if (/head_sha=h1abcdef/.test(url)) return [200, { workflow_runs: [mkRun({ id: 40, status: 'completed', conclusion: phase === 1 ? 'failure' : 'success' })] }]
      return inner(url)
    },
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.command.run({ command: 'github', args: 'octo/app' })
  await clock.advance(3000)
  await pullsView($, async ui => {
    if (!(await ui.find({ type: 'Text', text: /✗ checks/ }))) throw new Error('CONTROL BROKEN: first look shows no fail mark')
  })
  phase = 2 // user ran `gh run rerun 40`; it passed
  await clock.advance(130_000)
  await clock.advance(3000)
  // The tab stays open between mounts: pressing it again would close it.
  await pane($, async ui => {
    expect(await ui.find({ type: 'Text', text: /✓ checks/ })).toBeTruthy()
  })
})

// R1-T5-10: a skipped run is announced as failed.
test('R1-T5-10 a run whose conclusion is skipped is not announced as failed', async ($, on) => {
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, status: 'completed', conclusion: 'skipped', created_at: iso(NOW + 1000), run_started_at: iso(NOW + 1000) })]),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(3500)
  expect(seen.toasts.some(t => /failed/.test(t))).toBe(false)
})

// R1-T5-11: a run stuck in "waiting" (environment approval) keeps a 5 s poll alive for hours.
test('R1-T5-11 a run waiting for approval does not keep polling every 5 s for an hour', async ($, on) => {
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, status: 'waiting', conclusion: null, created_at: iso(NOW + 1000), run_started_at: iso(NOW + 1000) })]),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(6 * 60_000)
  const n0 = seen.urls.filter(u => /actions\/runs/.test(u)).length
  await clock.advance(10 * 60_000)
  const n1 = seen.urls.filter(u => /actions\/runs/.test(u)).length
  expect(n1 - n0).toBeLessThan(60) // 10 min at 5 s is 120 polls (the test must finish well inside the 5 s limit)
})

// R1-T5-12: Hide, a commit lands elsewhere, /github again: stale branch head starts a false watch.
test('R1-T5-12 re-opening a hidden repository does not start a "waiting for a run" watch', async ($, on) => {
  let head = 'a'.repeat(40)
  const inner = base(() => [])
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: (url, now) => {
      if (/\/commits\?/.test(url)) return [200, [{ sha: head, html_url: 'x', commit: { message: 'm', author: { name: 'a', date: iso(now) }, committer: { date: iso(now) } } }]]
      return inner(url)
    },
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.command.run({ command: 'github', args: 'octo/app' })
  await clock.advance(3000)
  await pane($, async ui => {
    await ui.press({ key: 'forget-octo/app' })
  })
  await clock.advance(3000)
  head = 'b'.repeat(40) // someone pushed while the block was hidden
  await clock.advance(3_600_000)
  await $.command.run({ command: 'github', args: 'octo/app' })
  await clock.advance(3000)
  await pane($, async ui => {
    expect(await ui.find({ type: 'Text', text: /waiting for a run/i })).toBeFalsy()
  })
})

// R1-T5-13: Hide pressed while a poll waits for the jobs of a new run: the run comes back.
test('R1-T5-13 a block hidden while a poll is in flight does not come back with its run', async ($, on) => {
  let hid = false
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null, created_at: iso(NOW + 1000), run_started_at: iso(NOW + 1000) })]),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  seen.fetchHook = async url => {
    if (hid || !/runs\/5\/jobs/.test(url)) return
    hid = true
    await pane($, async ui => {
      await ui.press({ key: 'forget-octo/app' })
    })
  }
  await clock.advance(3500)
  await clock.advance(10_000)
  expect(hid).toBe(true) // control: Hide was pressed during the poll
  await pane($, async ui => {
    expect(await ui.find({ type: 'Button', text: /Actions/ })).toBeFalsy()
  })
})
// ---- Round 2, tester 5: chat switches, saved state, token and failures ----

type Seen5 = {
  urls: string[]
  toasts: string[]
  sid: string
  store: Map<string, unknown>
  state?: Map<string, unknown>
  storeGate?: (key: string) => Promise<void>
  storeFails?: boolean
  gh: (url: string, now: number) => [number, unknown, Record<string, string>?]
  pushOut: (cmd: string) => unknown
  reads: string[]
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const eng5 = (on: any, seen: Seen5) => {
  on('session.start', (_: unknown, e: unknown) => ({ cwd: (e as { cwd: string }).cwd }))
  const clock = mock.clock(on, { now: NOW })
  if (seen.state) {
    const sm = seen.state
    on('state.get', (_: unknown, e: unknown) => ({ value: { value: sm.get((e as { key: string }).key), version: 1 } }))
    on('state.set', (_: unknown, e: unknown) => {
      const { key, value } = e as { key: string; value: unknown }
      sm.set(key, value === undefined ? undefined : JSON.parse(JSON.stringify(value)))
      return { value: { isSet: true, version: 1 } }
    })
  }
  on('store.get', async (_: unknown, e: unknown) => {
    const key = (e as { key: string }).key
    if (seen.storeGate) await seen.storeGate(key)
    if (seen.storeFails) throw new Error('store down')
    return { value: seen.store.get(key) }
  })
  on('store.set', (_: unknown, e: unknown) => {
    const { key, value } = e as { key: string; value: unknown }
    seen.store.set(key, JSON.parse(JSON.stringify(value)))
    return { value: undefined }
  })
  on('store.delete', (_: unknown, e: unknown) => {
    seen.store.delete((e as { key: string }).key)
    return { value: undefined }
  })
  on('store.keys', () => ({ value: [...seen.store.keys()] }))
  on('session.id', () => ({ value: seen.sid }))
  on('session.root', () => ({ value: 'C:/repo' }))
  on('command.register', () => ({ value: { command: 'github' } }))
  on('tool.register', () => ({ value: { tool: 'watch' } }))
  on('ui.open', () => ({ value: { isPlaced: true } }))
  on('ui.toast', (_: unknown, e: unknown) => {
    seen.toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  on('process.run', () => ({ value: { exitCode: 0, stdout: 'https://github.com/octo/app.git\n', stderr: '' } }))
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.list', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', () => ({ value: undefined }))
  on('fs.read', (_: unknown, e: unknown) => {
    seen.reads.push(String((e as { path?: string }).path))
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', async (_: unknown, e: unknown) => {
    const url = String((e as { url?: string }).url ?? '')
    seen.urls.push(url)
    const [status, body, headers] = seen.gh(url, clock.now())
    return { value: { status, ok: status >= 200 && status < 300, headers: headers ?? {}, text: JSON.stringify(body) } }
  })
  on('tool.call', async (_: unknown, e: unknown) => ({ result: seen.pushOut(String((e as { command?: string }).command ?? '')) }))
  return clock
}

const out5 = (repo: string) => ({ stdout: `To https://github.com/${repo}.git\n   37846b8..5b191de  main -> main\n`, stderr: '' })

const base5 = (runs: () => unknown[]) => (url: string): [number, unknown, Record<string, string>?] => {
  if (/\/jobs/.test(url)) return [200, { jobs: [] }]
  if (/\/actions\/runs\/\d+$/.test(url)) {
    const id = Number(/runs\/(\d+)$/.exec(url)![1])
    const r = (runs() as { id: number }[]).find(x => x.id === id)
    return r ? [200, r] : [404, {}]
  }
  if (/\/actions\/runs/.test(url)) return [200, { workflow_runs: runs() }]
  if (/\/commits\?/.test(url)) return [200, []]
  if (/\/pulls\?/.test(url)) return [200, []]
  if (/\/repos\/[^/]+\/[^/]+$/.test(url)) return [200, { default_branch: 'main', full_name: url.split('/repos/')[1] }]
  return [200, {}]
}

const mk5 = (o: Partial<Seen5> = {}): Seen5 => ({
  urls: [],
  toasts: [],
  sid: 'A',
  store: new Map(),
  reads: [],
  gh: base5(() => []),
  pushOut: cmd => out5(/lib/.test(cmd) ? 'octo/lib' : 'octo/app'),
  ...o,
})

// The pane's drawing as text.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const shown5 = async ($: any): Promise<string> => {
  const ui = await $.ui.mount(PANE)
  try {
    return JSON.stringify(await ui.drawn())
  } finally {
    await ui.unmount()
  }
}
const blocks5 = (s: string) => [...s.matchAll(/"blk-([^"]+)"/g)].map(m => m[1]!).sort()
const waits5 = (s: string) =>
  s
    .split('"blk-')
    .slice(1)
    .filter(b => /waiting for a run/i.test(b.slice(0, 1500)))
    .map(b => b.split('"')[0]!)
    .sort()

const info5 = (o: Record<string, unknown> = {}) => ({
  repo: 'octo/app',
  branch: 'feature',
  commits: [{ sha: 'abc1234', title: 'work', author: 'me', at: NOW - 1000, url: 'https://github.com/octo/app/commit/abc1234', files: 1, additions: 1, deletions: 0, names: ['a.txt'], fileList: [] }],
  pulls: [],
  pullsDenied: false,
  fetchedAt: NOW - 1000,
  ...o,
})

// R2-T5-01: two pushes noticed at once right after /clear: the second used to see the new session id as
// already adopted and carry on with the old chat's lists; the first then cleared them.
test('R2-T5-01 two parallel pushes right after /clear both stay watched', async ($, on) => {
  let release: () => void = () => undefined
  const gate = new Promise<void>(r => {
    release = r
  })
  const seen = mk5()
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(1000)
  seen.sid = 'B'
  seen.storeGate = async key => {
    if (key === 's:B') await gate
  }
  const p1 = $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  const p2 = $.tool.call({ tool: 'Bash', command: 'cd lib && git push origin main' })
  await clock.settle()
  release()
  await Promise.all([p1, p2])
  await clock.settle()
  const s = await shown5($)
  expect(blocks5(s)).toEqual(['octo/app', 'octo/lib'])
  expect(waits5(s)).toEqual(['octo/app', 'octo/lib'])
})

test('R2-T5-01 same two pushes with a fast store keep both watches', async ($, on) => {
  const seen = mk5()
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(1000)
  seen.sid = 'B'
  await Promise.all([$.tool.call({ tool: 'Bash', command: 'git push origin main' }), $.tool.call({ tool: 'Bash', command: 'cd lib && git push origin main' })])
  await clock.settle()
  const s = await shown5($)
  expect(blocks5(s)).toEqual(['octo/app', 'octo/lib'])
  expect(waits5(s)).toEqual(['octo/app', 'octo/lib'])
})

// R2-T5-02: the chat the session switched to has saved repositories; nothing followed before, so no timer ran.
test('R2-T5-02 a resumed chat with saved repositories shows them without waiting for a push', async ($, on) => {
  const seen = mk5()
  seen.store.set('s:B', { since: NOW - 600_000, known: ['octo/app'], at: NOW })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await clock.advance(1000)
  seen.sid = 'B'
  await clock.advance(10 * 60_000)
  expect(blocks5(await shown5($))).toEqual(['octo/app'])
})

// R2-T5-03: a 404 on the repository when it is first loaded: the block goes, and the person is told why.
test('R2-T5-03 a push to a repository the token cannot read is explained, not silently dropped', async ($, on) => {
  const seen = mk5({ gh: () => [404, { message: 'Not Found' }] })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(10_000)
  expect(seen.toasts.some(t => /octo\/app not found on GitHub/.test(t))).toBe(true)
})

// R2-T5-04: Actions readable, Contents not: the commits tab says so instead of "Loading commits" for ever.
test('R2-T5-04 a repository whose commits the token cannot read does not say "Loading commits" for ever', async ($, on) => {
  const inner = base5(() => [mkRun({ id: 5, status: 'completed', conclusion: 'success' })])
  const seen = mk5({ gh: url => (/\/commits\?/.test(url) ? [403, { message: 'Resource not accessible by personal access token' }] : inner(url)) })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(70_000)
  const s = await shown5($)
  expect(/Loading commits/.test(s)).toBe(false)
  expect(/Contents \(read\)/.test(s)).toBe(true)
  // The pull request list was still asked for.
  expect(seen.urls.some(u => /\/pulls\?/.test(u))).toBe(true)
})

// R2-T5-05: state saved before `branch` existed still draws.
test('R2-T5-05 saved repository info without a branch still draws', async ($, on) => {
  const state = new Map<string, unknown>()
  const old = info5()
  delete (old as Record<string, unknown>).branch
  state.set('repos', [old])
  state.set('known', ['octo/app'])
  const seen = mk5({ state, gh: () => [500, {}] })
  seen.store.set('s:A', { since: NOW - 60_000, known: ['octo/app'], at: NOW })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await clock.advance(5000)
  expect(blocks5(await shown5($))).toEqual(['octo/app'])
})

// R2-T5-06: after a reload the branch the chat pushed to is still the one shown.
test('R2-T5-06 a reload keeps showing the branch the chat pushed to', async ($, on) => {
  const state = new Map<string, unknown>()
  state.set('repos', [info5()])
  state.set('known', ['octo/app'])
  const seen = mk5({
    state,
    gh: url => {
      if (/commits\?sha=feature/.test(url)) return [200, [{ sha: 'abc1234def', commit: { message: 'work', author: { name: 'me', date: iso(NOW - 1000) }, committer: { date: iso(NOW - 1000) } }, html_url: 'x' }]]
      if (/commits\?/.test(url)) return [200, []]
      return base5(() => [])(url)
    },
  })
  seen.store.set('s:A', { since: NOW - 60_000, known: ['octo/app'], at: NOW })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await clock.advance(5000)
  const repos = state.get('repos') as { branch: string }[]
  expect(repos[0]?.branch).toBe('feature')
})

// R2-T5-07: the session id shows up after session.start: the saved entry is merged, not replaced.
test("R2-T5-07 a session id that shows up late does not wipe that chat's saved repositories", async ($, on) => {
  const seen = mk5({ sid: '' })
  seen.store.set('s:A', { since: NOW - 60_000, known: ['octo/old'], at: NOW })
  const clock = eng5(on, seen)
  await $.session.start(START)
  seen.sid = 'A'
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(5000)
  const saved = seen.store.get('s:A') as { known: string[]; since: number }
  expect(saved.known).toContain('octo/old')
  expect(saved.known).toContain('octo/app')
  expect(saved.since).toBe(NOW - 60_000)
})

test('R2-T5-07 a store that cannot be read at start does not overwrite the chat entry later', async ($, on) => {
  const seen = mk5()
  seen.store.set('s:A', { since: NOW - 60_000, known: ['octo/old'], at: NOW })
  seen.storeFails = true
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(1000)
  expect((seen.store.get('s:A') as { known: string[] }).known).toEqual(['octo/old'])
  seen.storeFails = false
  await clock.advance(20_000)
  const saved = seen.store.get('s:A') as { known: string[] }
  expect(saved.known).toContain('octo/old')
  expect(saved.known).toContain('octo/app')
})

// R2-T5-08: the pane no longer draws the old chat after /clear.
test('R2-T5-08 right after /clear the pane no longer shows the old chat', async ($, on) => {
  const seen = mk5()
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(1000)
  seen.sid = 'B'
  await clock.advance(1000)
  expect(blocks5(await shown5($))).toEqual([])
})

// R2-T5-09: a chat that stays open keeps its store entry fresh.
test('R2-T5-09 a chat that is still running keeps its store entry fresh', { timeoutMs: 120000 }, async ($, on) => {
  const seen = mk5()
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  const first = (seen.store.get('s:A') as { at: number }).at
  for (let i = 0; i < 120; i++) await clock.advance(60_000)
  const last = (seen.store.get('s:A') as { at: number }).at
  expect(last).toBeGreaterThan(first)
})

// R2-T5-10: a live run whose repository keeps failing is polled less and less often.
test('R2-T5-10 a live run is not polled every 5 s for hours while GitHub keeps answering 401', { timeoutMs: 120000 }, async ($, on) => {
  let dead = false
  const inner = base5(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null, created_at: iso(NOW), run_started_at: iso(NOW) })])
  const seen = mk5({ gh: url => (dead ? [401, {}] : inner(url)) })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(10_000)
  dead = true
  await clock.advance(60_000)
  const n = seen.urls.length
  for (let i = 0; i < 60; i++) await clock.advance(60_000)
  expect(seen.urls.length - n).toBeLessThan(200)
})

test('R2-T5-10 a live run is polled quickly again once GitHub answers', async ($, on) => {
  let dead = false
  let done = false
  const inner = base5(() => [mkRun({ id: 5, status: done ? 'completed' : 'in_progress', conclusion: done ? 'success' : null })])
  const seen = mk5({ gh: url => (dead ? [500, {}] : inner(url)) })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(10_000)
  dead = true
  await clock.advance(5 * 60_000)
  dead = false
  done = true
  // A new push asks again at once, whatever the earlier polls met.
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(10_000)
  const ui = await $.ui.mount(PANE)
  const text = JSON.stringify(await ui.drawn())
  await ui.unmount()
  expect(/in progress/i.test(text)).toBe(false)
})

// R2-T5-11: a rejected token is not looked for in ~/.claude.json on every request.
test('R2-T5-11 a token GitHub rejects does not make the mod re-read ~/.claude.json on every request', { timeoutMs: 60000 }, async ($, on) => {
  let dead = false
  const inner = base5(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null })])
  const seen = mk5({ gh: url => (dead ? [401, {}] : inner(url)) })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(10_000)
  dead = true
  const r0 = seen.reads.filter(p => /claude\.json$/.test(p)).length
  await clock.advance(10 * 60_000)
  const r1 = seen.reads.filter(p => /claude\.json$/.test(p)).length
  expect(r1 - r0).toBeLessThan(10)
})

// ---- Round 3, fixer 5: tree size and text cuts ----
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const flat3 = (n: any, out: string[] = []): string[] => {
  if (typeof n === 'string') out.push(n)
  else if (n && Array.isArray(n.children)) for (const c of n.children) flat3(c, out)
  return out
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const text3 = async (ui: any) => flat3(await ui.drawn()).join('\n')
const adv3 = async (clock: { advance: (n: number) => Promise<unknown> }, n: number, step = 1000) => {
  for (let i = 0; i < n; i++) await clock.advance(step)
}
const matrixJobs = (count: number, steps: number, failAt = -1) =>
  Array.from({ length: count }, (_, j) => ({
    id: 1000 + j,
    name: `build-${j}`,
    status: 'in_progress',
    conclusion: null,
    started_at: iso(NOW),
    completed_at: null,
    steps: Array.from({ length: steps }, (_, s) => ({
      name: j === failAt && s === 7 ? 'Broken step' : `step ${s}`,
      status: s < 5 || (j === failAt && s === 7) ? 'completed' : 'queued',
      conclusion: j === failAt && s === 7 ? 'failure' : s < 5 ? 'success' : null,
      started_at: iso(NOW),
      completed_at: s < 5 ? iso(NOW + 1000) : null,
    })),
  }))

// R3-T5-01: a matrix run with hundreds of jobs made the tree bigger than the engine's limit; the pane drew nothing.
test('R3-T5-01 a live run of 300 jobs x 12 steps still draws the pane', { timeoutMs: 60000 }, async ($, on) => {
  const jobs = matrixJobs(300, 12, 250)
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null })], url => {
      const pg = Number(/[&?]page=(\d+)/.exec(url)?.[1] ?? 1)
      return [200, { total_count: 300, jobs: jobs.slice((pg - 1) * 100, pg * 100) }]
    }),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 8)
  await pane($, async ui => {
    const t = await text3(ui)
    expect(t).toContain('GitHub')
    expect(t).toMatch(/\d+ steps more on GitHub/)
    // A failed step is kept when the rest is cut.
    expect(t).toContain('Broken step')
  })
})

// R3-T5-02: a file name with an astral character was cut in the middle of its surrogate pair.
test('R3-T5-02 a long file name with emoji is not cut inside a surrogate pair', async ($, on) => {
  const name = `docs/${'😀'.repeat(40)}.mdx`
  const inner = base(() => [mkRun({ id: 5 })])
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: url => {
      if (/\/commits\?/.test(url)) return [200, [{ sha: 'c0ffee0123456789', html_url: 'https://github.com/octo/app/commit/c0ffee0', commit: { message: 'add docs', author: { name: 'me', date: iso(NOW + 1000) }, committer: { date: iso(NOW + 1000) } } }]]
      if (/\/commits\/c0ffee/.test(url)) return [200, { stats: { additions: 3, deletions: 0 }, files: [{ filename: name, status: 'added', additions: 3, deletions: 0 }] }]
      return inner(url)
    },
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 8)
  await pane($, async ui => {
    const t = await text3(ui)
    expect(t).toContain('mdx')
    expect(t).not.toContain('\ufffd')
  })
})

// R3-T5-03: a workflow name was cut inside a ZWJ emoji sequence, leaving a joiner before the ellipsis.
test('R3-T5-03 a workflow name is not cut inside a ZWJ sequence', async ($, on) => {
  const seen: Seen = {
    urls: [], toasts: [], opens: 0, logs: [], pushOut: PUSH_OUT,
    gh: base(() => [mkRun({ id: 5, name: `${'a'.repeat(17)}\u{1F468}\u200D\u{1F469}\u200D\u{1F467} deploy` })]),
  }
  const clock = eng(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 8)
  const narrow = { ...(PANE as object), props: { ...(PANE as { props: object }).props, bodyColumns: 30 } } as never
  const ui0 = await $.ui.mount(narrow)
  await ui0.press({ key: 'tab-octo/app-actions' })
  await ui0.unmount()
  const ui = await $.ui.mount(narrow)
  try {
    const t = await text3(ui)
    expect(t).toContain('aaaa')
    expect(t).not.toContain('\u200D…')
  } finally {
    await ui.unmount()
  }
})
// ---- Round 4, fixer 5: problem line and rate limits ----
const withState4 = (o: Partial<Seen5> = {}) => mk5({ state: new Map<string, unknown>(), ...o })

test('R4-T5-01 after a 401 the problem line keeps saying the token was rejected', async ($, on) => {
  let dead = false
  const inner = base5(() => [mkRun({ id: 5, status: 'in_progress', conclusion: null })])
  const seen = withState4({ gh: url => (dead ? [401, {}] : inner(url)) })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 10)
  dead = true
  await adv3(clock, 30)
  expect(String(seen.state!.get('problem'))).toMatch(/401|rejected/i)
})

test('R4-T5-02 a rate-limit line is cleared once GitHub answers again, even when commits cannot be read', async ($, on) => {
  let limited = false
  const inner = base5(() => [mkRun({ id: 5, status: 'completed', conclusion: 'success' })])
  const seen = withState4({
    gh: url => {
      if (/\/commits\?/.test(url)) return [403, { message: 'Resource not accessible by personal access token' }]
      if (limited && /\/actions\/runs\?/.test(url)) {
        limited = false
        return [429, {}, { 'retry-after': '30' }]
      }
      return inner(url)
    },
  })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 10)
  limited = true
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 10)
  expect(String(seen.state!.get('problem'))).toMatch(/rate limit/)
  await adv3(clock, 600, 1000)
  expect(seen.state!.get('problem') ?? null).toBe(null)
})

test('R4-T5-03 a junk x-ratelimit-reset does not leave the watch open for ever', { timeoutMs: 90000 }, async ($, on) => {
  let limited = true
  const inner = base5(() => [])
  const seen = withState4({
    gh: url => {
      if (limited && /\/actions\/runs\?/.test(url)) {
        limited = false
        return [403, {}, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': 'soon' }]
      }
      return inner(url)
    },
  })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 10)
  await adv3(clock, 600, 1000)
  expect(seen.urls.filter(u => /actions\/runs\?/.test(u)).length).toBeLessThan(60)
  expect(String(seen.state!.get('problem') ?? '')).not.toMatch(/NaN/)
})

test('R4-T5-04 a secondary-rate-limit 403 without headers is not taken for a missing PR permission', async ($, on) => {
  let n = 0
  const inner = base5(() => [])
  const seen = withState4({
    gh: url => {
      if (/\/pulls\?/.test(url) && n++ === 0) return [403, { message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.' }]
      return inner(url)
    },
  })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 130)
  const infos = (seen.state!.get('repos') as { pullsDenied?: boolean }[]) ?? []
  expect(infos[0]?.pullsDenied).toBe(false)
})

test('R4-T5-05 commits show even when the PR list keeps failing with 502', async ($, on) => {
  const inner = base5(() => [])
  const commit = { sha: 'a'.repeat(40), commit: { message: 'work', author: { name: 'me', date: iso(NOW + 1000) }, committer: { date: iso(NOW + 1000) } }, html_url: 'x' }
  const seen = withState4({ gh: url => (/\/pulls\?/.test(url) ? [502, {}] : /\/commits\?/.test(url) ? [200, [commit]] : inner(url)) })
  const clock = eng5(on, seen)
  await $.session.start(START)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await adv3(clock, 70)
  const infos = (seen.state!.get('repos') as unknown[]) ?? []
  expect(infos.length).toBe(1)
})