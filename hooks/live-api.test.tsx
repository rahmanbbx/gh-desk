import { expect, mock, test } from 'claude-code/testing'

const NOW = Date.now()

// The engine beneath the mod for a push: a git remote, a token file, GitHub answering.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const engine = (on: any, seen: { runs: string[]; opens: number; urls: string[]; logs: string[]; withRun?: boolean; noRemote?: boolean; pushOut?: unknown; failGitHub?: boolean; git?: Record<string, string> }) => {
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
  on('process.run', (_: unknown, e: unknown) => {
    seen.runs.push(JSON.stringify(e))
    if (seen.noRemote) return { value: { exitCode: 128, stdout: '', stderr: 'fatal: not a git repository' } }
    return { value: { exitCode: 0, stdout: 'https://github.com/octo/app.git\n', stderr: '' } }
  })
  on('fs.exists', () => ({ value: (seen as any).exists ? (seen as any).exists() : false }))
  // A small file tree for git's own files: seen.git maps a path to its text.
  const isDir = (p: string) => Object.keys(seen.git ?? {}).some(f => f.startsWith(`${p}/`))
  on('fs.stat', (_: unknown, e: unknown) => {
    const p = (e as { path: string }).path.replace(/\\/g, '/')
    const text = seen.git?.[p]
    if (text !== undefined) return { value: { kind: 'file', size: text.length, mtimeMs: text.length, isLink: false } }
    if (isDir(p)) return { value: { kind: 'dir', size: 0, mtimeMs: 0, isLink: false } }
    throw new Error('ENOENT')
  })
  on('fs.list', (_: unknown, e: unknown) => {
    const p = (e as { path: string }).path.replace(/\\/g, '/')
    if (!isDir(p)) throw new Error('ENOENT')
    const names = new Set(Object.keys(seen.git ?? {}).filter(f => f.startsWith(`${p}/`)).map(f => f.slice(p.length + 1).split('/')[0]!))
    return {
      value: [...names].map(name => {
        const text = seen.git?.[`${p}/${name}`]
        return text === undefined
          ? { name, kind: 'dir', size: 0, mtimeMs: 0, isLink: false }
          : { name, kind: 'file', size: text.length, mtimeMs: text.length, isLink: false }
      }),
    }
  })
  on('fs.write', (_: unknown, e: unknown) => {
    if ((seen as any).write) (seen as any).write(e)
    seen.logs.push(JSON.stringify(e).slice(-200))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    if ((seen as any).read) { const r = (seen as any).read(e); if (r !== undefined) return r }
    const { offset, length } = e as { offset?: number; length?: number }
    const path = (e as { path: string }).path.replace(/\\/g, '/')
    const text = seen.git?.[path]
    if (text !== undefined) return { value: text.slice(offset ?? 0, length === undefined ? undefined : (offset ?? 0) + length) }
    if (seen.git && !path.endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } }) }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    seen.urls.push(String((e as { url?: string }).url ?? JSON.stringify(e)))
    const url = String((e as { url?: string }).url ?? '')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    if ((seen as any).fetch) return { value: (seen as any).fetch(url, clock.now()) }
    if (seen.failGitHub) return { value: { status: 500, ok: false, headers: {}, text: '' } }
    const run = { id: 77, name: 'scrape', event: 'push', head_branch: 'main', head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'https://github.com/x', created_at: new Date(clock.now()).toISOString(), run_started_at: new Date(clock.now()).toISOString() }
    const body = /\/jobs/.test(url)
      ? { jobs: [{ id: 5, name: 'scrape', status: 'in_progress', conclusion: null, steps: [{ name: 'Run scrapers', status: 'in_progress', conclusion: null }] }] }
      : { default_branch: 'main', full_name: 'octo/app', workflow_runs: seen.withRun ? [run] : [] }
    return { value: { status: 200, ok: true, headers: {}, text: JSON.stringify(body) } }
  })
  on('tool.call', () => ({ result: seen.pushOut ?? {} }))
  return clock
}

const mk = () => ({ runs: [] as string[], opens: 0, urls: [] as string[], logs: [] as string[] })
const iso = (ms: number) => new Date(ms).toISOString()
const ok = (body: unknown, headers: Record<string, string> = {}) => ({ status: 200, ok: true, headers, text: JSON.stringify(body) })


const mockState = (on: any) => {
  const st: Record<string, unknown> = {}
  on('state.set', (_: unknown, e: any) => {
    st[e.key] = e.value
    return { value: undefined }
  })
  on('state.get', (_: unknown, e: any) => ({ value: { value: st[e.key], version: 0 } }))
  return st
}
const start = ($: any) => $.session.start({ cwd: 'C:/repo', surface: 'desktop', isInteractive: true })
const mcpPush = (tool: string, extra: Record<string, unknown> = {}) => ({ tool, owner: 'octo', repo: 'app', branch: 'b', files: [], message: 'm', ...extra }) as never
const TOKEN_JSON = JSON.stringify({ mcpServers: { github: { headers: { Authorization: `Bearer ${['github', 'pat', 'X'.repeat(30)].join('_')}` } } } })

test('a secondary rate limit (retry-after 60, hourly reset far away) pauses polling for about a minute', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  let limited = true
  let calls = 0
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) {
      calls += 1
      if (limited) {
        limited = false
        return { status: 403, ok: false, headers: { 'retry-after': '60', 'x-ratelimit-remaining': '4000', 'x-ratelimit-reset': String(Math.floor(now / 1000) + 3000) }, text: '{"message":"secondary rate limit"}' }
      }
    }
    return ok({ default_branch: 'main', full_name: 'octo/app', workflow_runs: [] })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files'))
  await clock.advance(4000)
  const first = calls
  await clock.advance(120_000)
  expect(first).toBeGreaterThan(0)
  expect(calls).toBeGreaterThan(first)
})

test('an MCP write through a github server with another name (mcp__plugin_github_github__) is noticed', async ($, on) => {
  const seen = mk()
  engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__plugin_github_github__push_files'))
  expect(seen.logs.some(l => l.includes('watch octo/app'))).toBe(true)
})

test('update_pull_request that reopens a PR is noticed', async ($, on) => {
  const seen = mk()
  engine(on, seen)
  await start($)
  await $.tool.call({ tool: 'mcp__github__update_pull_request', owner: 'octo', repo: 'app', pullNumber: 3, state: 'open' } as never)
  expect(seen.logs.some(l => l.includes('watch octo/app'))).toBe(true)
})

test('an MCP write whose commit message says [skip ci] waits for no run', async ($, on) => {
  const seen = mk()
  const st = mockState(on)
  engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__create_or_update_file', { message: 'docs [skip ci]' }))
  expect((st.watching as string[]) ?? []).toEqual([])
})

test('the watch tool does not say no repository when GitHub is unreachable', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  seen.fetch = () => {
    throw new Error('ENOTFOUND: getaddrinfo ENOTFOUND api.github.com')
  }
  engine(on, seen)
  await start($)
  const r = (await $.tool.call({ tool: 'mcp__gh-desk__watch', repo: 'octo/app' } as never)) as { result?: string }
  expect(String(r.result)).not.toMatch(/no repository/i)
})

test('the watch tool does not say no repository when GitHub rate-limits the lookup', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  seen.fetch = () => ({ status: 403, ok: false, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(NOW / 1000) + 1800) }, text: '{}' })
  engine(on, seen)
  await start($)
  const r = (await $.tool.call({ tool: 'mcp__gh-desk__watch', repo: 'octo/app' } as never)) as { result?: string }
  expect(String(r.result)).not.toMatch(/no repository/i)
})

test('two MCP writes at once that spell the repository differently make one entry', async ($, on) => {
  const seen = mk()
  const st = mockState(on)
  engine(on, seen)
  await start($)
  await Promise.all([
    $.tool.call(mcpPush('mcp__github__push_files', { owner: 'Octo', repo: 'App' })),
    $.tool.call(mcpPush('mcp__github__push_files', { owner: 'octo', repo: 'app' })),
  ])
  expect(((st.known as string[]) ?? []).length).toBe(1)
})

test('two log lines written at the same moment are both kept', async ($, on) => {
  const seen = mk() as any
  let file = ''
  seen.exists = () => file !== ''
  seen.read = (e: { path: string }) => {
    if (!e.path.endsWith('gh-desk.log')) return undefined
    const snap = file
    return new Promise(r => setTimeout(() => r({ value: snap }), 20))
  }
  seen.write = (e: { path: string }) => {
    if (e.path.endsWith('gh-desk.log')) file = (e as any).text
    return undefined
  }
  engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files', { repo: 'seq1' }))
  await $.tool.call(mcpPush('mcp__github__push_files', { repo: 'seq2' }))
  expect(file).toContain('watch octo/seq1')
  expect(file).toContain('watch octo/seq2')
  await Promise.all([$.tool.call(mcpPush('mcp__github__push_files', { repo: 'one' })), $.tool.call(mcpPush('mcp__github__push_files', { repo: 'two' }))])
  expect(file).toContain('watch octo/one')
  expect(file).toContain('watch octo/two')
})

test('a run of another branch, started seconds before the push, is not a run of this chat', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: [{ id: 5, name: 'nightly', event: 'schedule', head_branch: 'someone-elses-branch', head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'u', created_at: iso(now - 5000), run_started_at: iso(now - 5000) }] })
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files', { branch: 'mine' }))
  await clock.advance(8000)
  expect(seen.logs.some(l => l.includes('run octo/app nightly #5'))).toBe(false)
})

test('a run that ends action_required is not toasted as failed', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  const toasts: string[] = []
  on('ui.toast', (_: unknown, e: unknown) => {
    toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: [{ id: 6, name: 'ci', event: 'pull_request', head_branch: 'b', head_sha: 'abcdef0', status: 'completed', conclusion: 'action_required', html_url: 'u', created_at: iso(now), run_started_at: iso(now), updated_at: iso(now) }] })
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files'))
  await clock.advance(8000)
  expect(toasts.join('\n')).not.toMatch(/failed/)
})

test('a spent hourly quota still waits for its reset', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  let calls = 0
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) {
      calls += 1
      return { status: 403, ok: false, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(now / 1000) + 1800) }, text: '{}' }
    }
    return ok({ default_branch: 'main', full_name: 'octo/app', workflow_runs: [] })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files'))
  await clock.advance(4000)
  const first = calls
  await clock.advance(120_000)
  expect(first).toBeGreaterThan(0)
  expect(calls).toBe(first)
})

test('a run of the pushed branch is this chat run', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: [{ id: 5, name: 'ci', event: 'push', head_branch: 'mine', head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'u', created_at: iso(now), run_started_at: iso(now) }] })
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files', { branch: 'mine' }))
  await clock.advance(8000)
  expect(seen.logs.some(l => l.includes('run octo/app ci #5'))).toBe(true)
})

test('pushes to two branches of one repository listen to both', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) {
      const run = (id: number, branch: string) => ({ id, name: `ci-${branch}`, event: 'push', head_branch: branch, head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'u', created_at: iso(now), run_started_at: iso(now) })
      return ok({ workflow_runs: [run(1, 'a'), run(2, 'b'), run(3, 'c')] })
    }
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files', { branch: 'a' }))
  await $.tool.call(mcpPush('mcp__github__push_files', { branch: 'b' }))
  await clock.advance(8000)
  expect(seen.logs.some(l => l.includes('ci-a #1'))).toBe(true)
  expect(seen.logs.some(l => l.includes('ci-b #2'))).toBe(true)
  expect(seen.logs.some(l => l.includes('ci-c #3'))).toBe(false)
})

test('a dispatch names no branch: its run is taken whatever the branch', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: [{ id: 8, name: 'deploy', event: 'workflow_dispatch', head_branch: 'release', head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'u', created_at: iso(now), run_started_at: iso(now) }] })
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'gh workflow run deploy.yml -R octo/app' })
  await clock.advance(8000)
  expect(seen.logs.some(l => l.includes('run octo/app deploy #8'))).toBe(true)
})

test('update_pull_request that only renames the PR starts nothing to wait for', async ($, on) => {
  const seen = mk()
  engine(on, seen)
  await start($)
  await $.tool.call({ tool: 'mcp__github__update_pull_request', owner: 'octo', repo: 'app', pullNumber: 3, title: 'new title' } as never)
  expect(seen.logs.some(l => l.includes('watch octo/app'))).toBe(false)
})

test('a write marked [skip ci] is followed but not waited for, a plain one is waited for', async ($, on) => {
  const seen = mk()
  const st = mockState(on)
  engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__create_or_update_file', { message: 'notes [CI SKIP]' }))
  expect((st.known as string[]) ?? []).toEqual(['octo/app'])
  expect((st.watching as string[]) ?? []).toEqual([])
  await $.tool.call(mcpPush('mcp__github__push_files', { message: 'real change' }))
  expect((st.watching as string[]) ?? []).toEqual(['octo/app'])
})

test('a stale or neutral run is not drawn or toasted as failed', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  const toasts: string[] = []
  on('ui.toast', (_: unknown, e: unknown) => {
    toasts.push(JSON.stringify(e))
    return { value: undefined }
  })
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) {
      const run = (id: number, conclusion: string) => ({ id, name: `w${id}`, event: 'push', head_branch: 'b', head_sha: 'abcdef0', status: 'completed', conclusion, html_url: 'u', created_at: iso(now), run_started_at: iso(now), updated_at: iso(now) })
      return ok({ workflow_runs: [run(1, 'stale'), run(2, 'neutral'), run(3, 'action_required'), run(4, 'timed_out')] })
    }
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files'))
  await clock.advance(8000)
  const all = toasts.join('\n')
  expect(all).toMatch(/w1: stale/)
  expect(all).toMatch(/w2: neutral/)
  expect(all).toMatch(/w3: waiting for approval/)
  expect(all).toMatch(/w4: failed/)
  expect(all).not.toMatch(/w[123]: failed/)
})
// R2-T2-01: push_files makes a missing branch first, and GitHub runs that creation even for [skip ci].
test('R2-T2-01 a [skip ci] push_files to a new branch still shows the run of the branch creation', async ($, on) => {
  const seen = mk() as ReturnType<typeof mk> & { fetch?: unknown }
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: [{ id: 46356361548, name: 'ping', event: 'push', head_branch: 'newbranch', head_sha: '3c032d1abcdef0', status: 'in_progress', conclusion: null, html_url: 'u', created_at: iso(now - 1000), run_started_at: iso(now - 1000) }] })
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  const clock = engine(on, seen)
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files', { branch: 'newbranch', message: 'x [skip ci]' }))
  await clock.advance(15_000)
  expect(seen.logs.some(l => l.includes('run octo/app ping #46356361548'))).toBe(true)
})

// R2-T2-02
test('R2-T2-02 MCP actions tools that dispatch or re-run a workflow are noticed, cancelling is not', async ($, on) => {
  const seen = mk()
  engine(on, seen)
  await start($)
  await $.tool.call({ tool: 'mcp__github__actions_run_trigger', method: 'cancel_workflow_run', owner: 'octo', repo: 'app', run_id: 5 } as never)
  expect(seen.logs.some(l => l.includes('watch octo/app'))).toBe(false)
  for (const call of [
    { tool: 'mcp__github__run_workflow', workflow_id: 'ping.yml', ref: 'main' },
    { tool: 'mcp__github__rerun_workflow_run', run_id: 5 },
    { tool: 'mcp__github__rerun_failed_jobs', run_id: 5 },
    { tool: 'mcp__github__actions_run_trigger', method: 'rerun_workflow_run', run_id: 5 },
    { tool: 'mcp__github__actions_run_trigger', method: 'run_workflow', workflow_id: 'ping.yml', ref: 'main' },
  ]) {
    seen.logs.length = 0
    await $.tool.call({ ...call, owner: 'octo', repo: 'app' } as never)
    expect(seen.logs.some(l => l.includes('watch octo/app'))).toBe(true)
  }
})

// R2-T2-03
test('R2-T2-03 a merge whose commit title or message says [skip ci] waits for no run', async ($, on) => {
  const seen = mk()
  const st = mockState(on)
  engine(on, seen)
  await start($)
  await $.tool.call({ tool: 'mcp__github__merge_pull_request', owner: 'octo', repo: 'app', pullNumber: 3, commit_title: 'Release [skip ci]' } as never)
  expect((st.watching as string[]) ?? []).toEqual([])
  await $.tool.call({ tool: 'mcp__github__merge_pull_request', owner: 'octo', repo: 'app', pullNumber: 4, commit_title: 'Release', commit_message: 'body\n\n[ci skip]' } as never)
  expect((st.watching as string[]) ?? []).toEqual([])
  await $.tool.call({ tool: 'mcp__github__merge_pull_request', owner: 'octo', repo: 'app', pullNumber: 5, commit_title: 'Release' } as never)
  expect((st.watching as string[]) ?? []).toEqual(['octo/app'])
})

// R2-T2-04
test('R2-T2-04 the watch tool with no repo says it needs one', async ($, on) => {
  const seen = mk()
  engine(on, seen)
  await start($)
  const r = (await $.tool.call({ tool: 'mcp__gh-desk__watch', repo: '' } as never)) as { result?: string }
  expect(String(r.result)).toMatch(/owner\/name/)
  expect(String(r.result)).not.toMatch(/no repository/i)
})

// --- Round 3, fixer 2: dispatches and re-runs, repository names ---
type F2Seen = { runs: string[]; opens: number; logs: string[]; urls: string[]; out?: unknown; isError?: boolean; fetch?: (url: string, now: number) => unknown }
const f2Mk = (): F2Seen => ({ runs: [], opens: 0, logs: [], urls: [] })
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const f2Engine = (on: any, seen: F2Seen) => {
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
  on('process.run', (_: unknown, e: unknown) => {
    seen.runs.push(JSON.stringify((e as { argv?: string[] }).argv ?? []))
    return { value: { exitCode: 0, stdout: 'https://github.com/octo/root.git\n', stderr: '' } }
  })
  on('fs.exists', () => ({ value: false }))
  on('fs.stat', () => {
    throw new Error('ENOENT')
  })
  on('fs.list', () => {
    throw new Error('ENOENT')
  })
  on('fs.write', (_: unknown, e: unknown) => {
    seen.logs.push(JSON.stringify(e).slice(-300))
    return { value: undefined }
  })
  on('fs.read', (_: unknown, e: unknown) => {
    if (!(e as { path: string }).path.replace(/\\/g, '/').endsWith('.claude.json')) throw new Error('ENOENT')
    return { value: TOKEN_JSON }
  })
  on('http.fetch', (_: unknown, e: unknown) => {
    const url = String((e as { url?: string }).url ?? '')
    seen.urls.push(url)
    if (seen.fetch) return { value: seen.fetch(url, clock.now()) }
    return { value: ok({ default_branch: 'main', full_name: 'octo/app', workflow_runs: [] }) }
  })
  on('tool.call', () => ({ result: seen.out ?? '', isError: seen.isError }))
  return clock
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function f2Go(on: any, $: any, cmd: string, tool = 'Bash', out: unknown = { stdout: '', stderr: '' }) {
  const seen = f2Mk()
  seen.out = out
  const clock = f2Engine(on, seen)
  await start($)
  await $.tool.call({ tool, command: cmd })
  const watched = [...new Set(seen.logs.map(l => /watch (\S+) \(/.exec(l)?.[1]).filter((x): x is string => !!x))]
  return { seen, watched, clock }
}
const F2_API = 'https://api.github.com/repos/octo/app/actions/workflows/ping.yml/dispatches'
const F2_404 = '{\n  "message": "Not Found",\n  "documentation_url": "https://docs.github.com/rest/actions/workflows#create-a-workflow-dispatch-event",\n  "status": "404"\n}'

// R3-T2-01
for (const [name, tool, cmd, out] of [
  ['curl 404', 'Bash', `curl.exe -s -X POST ${F2_API} -d '{"ref":"main"}'`, F2_404],
  ['curl 422', 'Bash', `curl -s -X POST ${F2_API}`, F2_404.replace('Not Found', "Workflow does not have 'workflow_dispatch' trigger").replace('404', '422')],
  ['curl rerun 403', 'Bash', 'curl -s -X POST https://api.github.com/repos/octo/app/actions/runs/123/rerun', '{"message":"Workflow run cannot be rerun","documentation_url":"https://docs.github.com/rest/actions/workflow-runs#re-run-a-workflow","status":"403"}'],
  ['curl -i 404', 'Bash', `curl.exe -i -s -X POST ${F2_API}`, `HTTP/2 404 \r\ncontent-type: application/json\r\n\r\n${F2_404}`],
  ['curl -w code', 'Bash', `curl -s -o /dev/null -w "%{http_code}" -X POST ${F2_API}`, '422'],
  ['PowerShell StatusCode', 'PowerShell', `Invoke-WebRequest -Method Post -SkipHttpErrorCheck -Uri ${F2_API}`, `StatusCode        : 404\nStatusDescription : Not Found\nContent           : ${F2_404}`],
  ['gh 422 hidden', 'Bash', 'gh workflow run ping.yml -R octo/app || true', "could not create workflow dispatch event: HTTP 422: Workflow does not have 'workflow_dispatch' trigger (https://api.github.com/repos/octo/app/actions/workflows/1/dispatches)"],
  ['gh no workflow', 'Bash', 'gh workflow run nope.yml -R octo/app; echo done', 'could not find any workflows named nope.yml'],
  ['gh rerun 403', 'Bash', 'gh run rerun 9 -R octo/app || true', 'failed to rerun: HTTP 403: Workflow run cannot be rerun'],
  ['gh api 422', 'Bash', 'gh api -X POST repos/octo/app/actions/workflows/ping.yml/dispatches -f ref=nobranch 2>&1 | cat', 'gh: No ref found for: nobranch (HTTP 422)'],
] as Array<[string, string, string, string]>) {
  test(`R3-T2-01 a dispatch GitHub rejected (exit code 0) is not waited for: ${name}`, async ($, on) => {
    const r = await f2Go(on, $, cmd, tool, { stdout: out, stderr: '' })
    expect(r.watched).toEqual([])
    expect(r.seen.opens).toBe(0)
  })
}
test('R3-T2-01 a dispatch that answered 204 (empty output) is still watched', async ($, on) => {
  const r = await f2Go(on, $, `curl -s -X POST ${F2_API} -d '{"ref":"main"}'`)
  expect(r.watched).toEqual(['octo/app'])
})
test('R3-T2-01 one refusal in the output of two dispatches: which one is unknown, both are watched', async ($, on) => {
  const r = await f2Go(on, $, `curl -s -X POST ${F2_API}; gh workflow run b.yml -R octo/other`, 'Bash', { stdout: F2_404, stderr: '' })
  expect(r.watched).toEqual(['octo/app', 'octo/other'])
})

// R3-T2-02
for (const [name, tool, cmd] of [
  ['$env:GH_REPO with spaces', 'PowerShell', '$env:GH_REPO = "octo/app"; gh workflow run ping.yml'],
  ['$env:GH_REPO no spaces', 'PowerShell', "$env:GH_REPO='octo/app'\ngh workflow run ping.yml"],
  ['export on its own line', 'Bash', 'export GH_REPO=octo/app\ngh run rerun 5'],
  ['export &&', 'Bash', 'export GH_REPO=octo/app && gh workflow run ping.yml'],
  ['GH_REPO= inline', 'Bash', 'GH_REPO=octo/app gh workflow run ping.yml'],
] as Array<[string, string, string]>) {
  test(`R3-T2-02 GH_REPO set before gh names the repository: ${name}`, async ($, on) => {
    const r = await f2Go(on, $, cmd, tool)
    expect({ watched: r.watched, asked: r.seen.runs.filter(x => x.includes('get-url')).length }).toEqual({ watched: ['octo/app'], asked: 0 })
  })
}

// R3-T2-03
test('R3-T2-03 a push of a branch then a dispatch of another ref: the dispatched run is shown', async ($, on) => {
  const seen = f2Mk()
  seen.out = { stdout: 'To https://github.com/octo/app.git\n   111aaaa..222bbbb  feat -> feat\n', stderr: '' }
  seen.fetch = (url: string, now: number) => {
    if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: [{ id: 8, name: 'deploy', event: 'workflow_dispatch', head_branch: 'main', head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'u', created_at: iso(now), run_started_at: iso(now) }] })
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  const clock = f2Engine(on, seen)
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'git push origin feat && gh workflow run deploy.yml -R octo/app --ref main' })
  await clock.advance(8000)
  expect(seen.logs.some(l => l.includes('run octo/app deploy #8'))).toBe(true)
})

// R3-T2-04
for (const [name, tool, cmd] of [
  ['for loop', 'Bash', 'for i in 1 2; do curl -X POST https://api.github.com/repos/octo/app/actions/runs/$i/rerun; done'],
  ['xargs', 'Bash', 'echo 1 | xargs -I{} curl -X POST https://api.github.com/repos/octo/app/actions/runs/{}/rerun'],
  ['${RUN}', 'Bash', 'RUN=77; curl -X POST "https://api.github.com/repos/octo/app/actions/runs/${RUN}/rerun"'],
  ['$(...)', 'Bash', 'curl -X POST "https://api.github.com/repos/octo/app/actions/runs/$(gh run list -L1 --json databaseId -q .[0].databaseId)/rerun"'],
  ['PowerShell loop', 'PowerShell', 'foreach ($id in 11,12) { Invoke-RestMethod -Method Post -Uri "https://api.github.com/repos/octo/app/actions/runs/$id/rerun" }'],
  ['job rerun', 'Bash', 'curl -X POST https://api.github.com/repos/octo/app/actions/jobs/123/rerun'],
  ['rerun-failed-jobs', 'Bash', 'curl -X POST https://api.github.com/repos/octo/app/actions/runs/123/rerun-failed-jobs'],
] as Array<[string, string, string]>) {
  test(`R3-T2-04 a re-run through the API is noticed: ${name}`, async ($, on) => {
    const r = await f2Go(on, $, cmd, tool)
    expect(r.watched).toEqual(['octo/app'])
  })
}
test('R3-T2-04 a GET of runs or of one run is not a re-run', async ($, on) => {
  const r = await f2Go(on, $, 'curl -s https://api.github.com/repos/octo/app/actions/runs/123 https://api.github.com/repos/octo/app/actions/jobs/5/logs')
  expect(r.watched).toEqual([])
})

// R3-T2-05, R3-T2-07
const F2_KNOWN = new Set(['octo/app', 'me/site', 'me/app'])
const f2Gh = (url: string) => {
  const m = /\/repos\/([^/?]+\/[^/?]+)(?:\?|$)/.exec(url)
  if (/\/user$/.test(url)) return { status: 200, ok: true, headers: {}, text: JSON.stringify({ login: 'me' }) }
  if (m && F2_KNOWN.has(m[1]!.toLowerCase())) return ok({ default_branch: 'main', full_name: m[1]!.toLowerCase() })
  if (/\/repos\//.test(url) && !/\/(actions|commits|pulls)/.test(url)) return { status: 404, ok: false, headers: {}, text: '{"message":"Not Found"}' }
  return ok({ workflow_runs: [], default_branch: 'main' })
}
test('R3-T2-05 the watch tool does not swap an unreadable repository for the token owner\'s namesake', async ($, on) => {
  const seen = f2Mk()
  seen.fetch = f2Gh as never
  f2Engine(on, seen)
  await start($)
  const res = (await $.tool.call({ tool: 'mcp__gh-desk__watch', repo: 'acme/site' } as never)) as { result?: unknown } | undefined
  expect(seen.logs.some(l => l.includes('watch me/site'))).toBe(false)
  expect(JSON.stringify(res)).not.toContain('Watching')
  expect(JSON.stringify(res)).toContain('acme/site')
})
test('R3-T2-05 the watch tool still takes a bare name as the token owner\'s', async ($, on) => {
  const seen = f2Mk()
  seen.fetch = f2Gh as never
  f2Engine(on, seen)
  await start($)
  const res = (await $.tool.call({ tool: 'mcp__gh-desk__watch', repo: 'site' } as never)) as { result?: unknown } | undefined
  expect(JSON.stringify(res)).toContain('Watching me/site')
})
for (const [name, arg, want] of [
  ['quoted', '"octo/app"', ['octo/app']],
  ['single quoted', "'octo/app'", ['octo/app']],
  ['backticked', '`octo/app`', ['octo/app']],
  ['trailing dot', 'octo/app.', ['octo/app']],
  ['api url', 'https://api.github.com/repos/octo/app', ['octo/app']],
  ['api url with path', 'https://api.github.com/repos/octo/app/pulls/3', ['octo/app']],
  ['owner/name#pr', 'octo/app#12', ['octo/app']],
  ['owner/name tree', 'octo/app/tree/main', ['octo/app']],
  ['owner/name with branch', 'octo/app:main', ['octo/app']],
  ['plain owner/name', 'octo/app', ['octo/app']],
  ['github.com without scheme', 'github.com/octo/app', ['octo/app']],
  ['hash only', '#12', []],
  ['two repos', 'octo/app me/site', []],
  ['unknown owner falls back for /github', 'zzz/site', ['me/site']],
] as Array<[string, string, string[]]>) {
  test(`R3-T2-07 /github argument: ${name}`, async ($, on) => {
    const seen = f2Mk()
    seen.fetch = f2Gh as never
    f2Engine(on, seen)
    await start($)
    await $.command.run({ command: 'github', args: arg })
    const shown = [...new Set(seen.logs.map(l => /show (\S+) \(\/github\)/.exec(l)?.[1]).filter((x): x is string => !!x))]
    expect(shown).toEqual(want)
  })
}
test('R3-T2-07 the watch tool takes a quoted repository', async ($, on) => {
  const seen = f2Mk()
  seen.fetch = f2Gh as never
  f2Engine(on, seen)
  await start($)
  const res = (await $.tool.call({ tool: 'mcp__gh-desk__watch', repo: '"octo/app"' } as never)) as { result?: unknown } | undefined
  expect(JSON.stringify(res)).toContain('Watching octo/app')
})

// R3-T2-06
test('R3-T2-06 a re-run that already finished when it is first seen replaces the old failure', async ($, on) => {
  const seen = f2Mk()
  const t = { v: NOW, rerun: false }
  const mkr = (o: Record<string, unknown>) => ({ id: 5, name: 'ci', event: 'push', head_branch: 'main', head_sha: 'abcdef0', status: 'completed', conclusion: 'failure', html_url: 'u', run_attempt: 1, ...o })
  seen.fetch = (url: string) => {
    if (/\/jobs/.test(url)) return ok({ jobs: [] })
    if (/\/actions\/runs\?/.test(url)) {
      const base = t.v
      return ok({ workflow_runs: [t.rerun
        ? mkr({ conclusion: 'success', run_attempt: 2, created_at: iso(base), run_started_at: iso(base + 90_000), updated_at: iso(base + 92_000) })
        : mkr({ created_at: iso(base), run_started_at: iso(base), updated_at: iso(base + 5000) })] })
    }
    if (/\/(commits|pulls)\?/.test(url)) return ok([])
    return ok({ default_branch: 'main', full_name: 'octo/root' })
  }
  seen.out = { stdout: 'To https://github.com/octo/root.git\n   111aaaa..222bbbb  main -> main\n', stderr: '' }
  const clock = f2Engine(on, seen)
  t.v = clock.now()
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(8000)
  t.rerun = true
  await clock.advance(80_000)
  await $.tool.call({ tool: 'Bash', command: 'gh run rerun 5 --failed' })
  await clock.advance(8000)
  const P = { plugin: 'gh-desk', component: 'Pane', requestId: 'github', surface: 'desktop', props: { title: 'GitHub', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } } as never
  const ui = await $.ui.mount(P)
  // The section is already open while a run is awaited: press the button only when it is closed.
  if (!(await ui.find({ type: 'Text', text: /Done|Failed/ }))) await ui.press({ key: 'tab-octo/root-actions' })
  await ui.unmount()
  const ui2 = await $.ui.mount(P)
  const done = await ui2.find({ type: 'Text', text: /Done/ })
  const failed = await ui2.find({ type: 'Text', text: /Failed/ })
  await ui2.unmount()
  expect({ done: !!done, failed: !!failed }).toEqual({ done: true, failed: false })
})

// R3-T2-08
for (const [name, tool, cmd] of [
  ['parenthesised -Uri', 'PowerShell', `Invoke-RestMethod -Method Post -Uri ("${F2_API}")`],
  ['python heredoc', 'Bash', `python - <<'EOF'\nimport requests\nrequests.post('${F2_API}')\nEOF`],
  ['ruby', 'Bash', `ruby -rnet/http -e "Net::HTTP.post(URI('${F2_API}'), '{}')"`],
  ['perl', 'Bash', `perl -MLWP::UserAgent -e "LWP::UserAgent->new->post('${F2_API}')"`],
  ['php', 'Bash', `php -r "file_get_contents('${F2_API}');"`],
  ['deno', 'Bash', `deno eval "await fetch('${F2_API}',{method:'POST'})"`],
  ['bun', 'Bash', `bun -e "await fetch('${F2_API}',{method:'POST'})"`],
] as Array<[string, string, string]>) {
  test(`R3-T2-08 a dispatch URL is read: ${name}`, async ($, on) => {
    const r = await f2Go(on, $, cmd, tool)
    expect(r.watched).toEqual(['octo/app'])
  })
}
test('R3-T2-08 a heredoc that only mentions the URL for another program is not a dispatch', async ($, on) => {
  const r = await f2Go(on, $, `cat <<'EOF' > notes.txt\ncurl -X POST ${F2_API}\nEOF`)
  expect(r.watched).toEqual([])
})
test('R3-T2-08 a cd in parentheses is still read as a folder', async ($, on) => {
  const r = await f2Go(on, $, 'cd (Get-Location); gh workflow run ping.yml -R octo/app', 'PowerShell')
  expect(r.watched).toEqual(['octo/app'])
})

// ---- Round 4, fixer 2 ----
const r4mkr = (o: Record<string, unknown>) => ({ id: 5, name: 'ping', event: 'push', head_branch: 'main', head_sha: 'abcdef0', status: 'in_progress', conclusion: null, html_url: 'u', run_attempt: 1, ...o })
const r4runsOf = (st: Record<string, unknown>) => ((st.runs as Array<{ id: number }>) ?? []).map(r => r.id)
const r4fetchRuns = (clock: { now: () => number }, runsFn: () => unknown[]) => (url: string) => {
  if (/\/jobs/.test(url)) return ok({ jobs: [] })
  if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: runsFn() })
  if (/\/(commits|pulls)\?/.test(url)) return ok([])
  return ok({ default_branch: 'main', full_name: 'octo/app' })
}

test('R4-T2-P1 the watch tool shows a run that is already live (started 90 s ago)', async ($, on) => {
  const seen = f2Mk()
  const st = mockState(on)
  const clock = f2Engine(on, seen)
  const t0 = clock.now()
  seen.fetch = (url: string) => {
    if (/\/jobs/.test(url)) return ok({ jobs: [] })
    if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: [r4mkr({ id: 9, created_at: iso(t0 - 90_000), run_started_at: iso(t0 - 90_000) })] })
    if (/\/(commits|pulls)\?/.test(url)) return ok([])
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  await start($)
  await $.tool.call({ tool: 'mcp__gh-desk__watch', repo: 'octo/app' } as never)
  await clock.advance(12_000)
  expect(r4runsOf(st)).toEqual([9])
})

test('R4-T2-P2 a PR merged into a non-default base shows that base branch commits', async ($, on) => {
  const seen = f2Mk()
  mockState(on)
  const clock = f2Engine(on, seen)
  seen.fetch = (url: string) => {
    if (/\/actions\/runs\?/.test(url)) return ok({ workflow_runs: [] })
    if (/\/pulls\/5$/.test(url)) return ok({ number: 5, base: { ref: 'develop' }, head: { ref: 'f' }, changed_files: 1 })
    if (/\/(commits|pulls)\?/.test(url)) return ok([])
    return ok({ default_branch: 'main', full_name: 'octo/app' })
  }
  await start($)
  await $.tool.call({ tool: 'mcp__github__merge_pull_request', owner: 'octo', repo: 'app', pullNumber: 5 } as never)
  await clock.advance(1000)
  expect(seen.urls.some(u => /commits\?sha=develop/.test(u))).toBe(true)
})

test('R4-T2-P7 re-run (MCP rerun_workflow_run) of a run trimmed off the pane that is already done when first seen', async ($, on) => {
  const seen = f2Mk()
  const st = mockState(on)
  const clock = f2Engine(on, seen)
  const t0 = clock.now()
  let phase = 0
  const old = (i: number) => r4mkr({ id: 100 + i, head_branch: 'main', status: 'completed', conclusion: 'failure', created_at: iso(t0 + i * 1000), run_started_at: iso(t0 + i * 1000), updated_at: iso(t0 + i * 1000 + 500) })
  seen.fetch = r4fetchRuns(clock, () => {
    const list = [1, 2, 3, 4, 5, 6, 7, 8].map(old)
    if (phase === 1) list[0] = r4mkr({ ...old(1), conclusion: 'success', run_attempt: 2, run_started_at: iso(t0 + 60_000), updated_at: iso(t0 + 61_000) })
    return list
  })
  seen.out = { stdout: 'To https://github.com/octo/app.git\n   111aaaa..222bbbb  main -> main\n', stderr: '' }
  await start($)
  await $.tool.call({ tool: 'Bash', command: 'git push origin main' })
  await clock.advance(10_000)
  phase = 1
  await clock.advance(50_000)
  await $.tool.call({ tool: 'mcp__github__rerun_workflow_run', owner: 'octo', repo: 'app', run_id: 101 } as never)
  await clock.advance(10_000)
  const r = ((st.runs as Array<{ id: number; conclusion: string }>) ?? []).find(x => x.id === 101)
  expect(r?.conclusion).toBe('success')
})

for (const name of ['mcp__claude_ai_GitHub__push_files', 'mcp__GitHub__push_files', 'mcp__claude_ai_Github__create_pull_request']) {
  test(`R4-T2-P10 a GitHub MCP server whose name has capitals is noticed: ${name}`, async ($, on) => {
    const seen = f2Mk()
    const clock = f2Engine(on, seen)
    await start($)
    await $.tool.call(mcpPush(name, { head: 'b', base: 'main', title: 't' }))
    await clock.advance(1000)
    expect(seen.logs.some(l => l.includes('watch octo/app'))).toBe(true)
  })
}

test('R4-T2-P11 a push, then the watch tool for the same repo: once that run is done the pane does not wait for another', async ($, on) => {
  const seen = f2Mk()
  const st = mockState(on)
  const clock = f2Engine(on, seen)
  const t0 = clock.now()
  seen.fetch = r4fetchRuns(clock, () => [
    clock.now() < t0 + 15_000
      ? r4mkr({ id: 71, head_branch: 'b', created_at: iso(t0 + 2000), run_started_at: iso(t0 + 2000) })
      : r4mkr({ id: 71, head_branch: 'b', status: 'completed', conclusion: 'success', created_at: iso(t0 + 2000), run_started_at: iso(t0 + 2000), updated_at: iso(t0 + 14_000) }),
  ])
  await start($)
  await $.tool.call(mcpPush('mcp__github__push_files', { branch: 'b' }))
  await clock.advance(4000)
  await $.tool.call({ tool: 'mcp__gh-desk__watch', repo: 'octo/app' } as never)
  await clock.advance(60_000)
  expect(r4runsOf(st)).toEqual([71])
  expect((st.runs as Array<{ status: string }>)[0]!.status).toBe('completed')
  expect((st.watching as string[]) ?? []).toEqual([])
})
