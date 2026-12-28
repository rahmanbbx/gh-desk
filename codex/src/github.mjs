// GitHub's REST API, read only. The token stays in this process's memory.
import { run } from './git.mjs'

const API = 'https://api.github.com'
const TIMEOUT_MS = 20_000
const RETRY_TOKEN_MS = 60_000
const MAX_CACHE = 400
export const NO_TOKEN = 'No GitHub token: run `gh auth login`, or set GITHUB_TOKEN, then start Codex again'
export const REJECTED = 'GitHub rejected the token (401): run `gh auth login`, or renew GITHUB_TOKEN'

/** Where a token may come from: the variables first, then the GitHub CLI's own sign-in. */
export async function findTokens(env = process.env) {
  const out = []
  for (const k of ['GITHUB_TOKEN', 'GH_TOKEN']) {
    const v = String(env[k] ?? '').trim()
    if (v && !out.includes(v)) out.push(v)
  }
  // Without the variables: with them gh would only give them back.
  const rest = { ...env }
  delete rest.GITHUB_TOKEN
  delete rest.GH_TOKEN
  const cli = await run('gh', ['auth', 'token', '--hostname', 'github.com'], { env: rest, timeout: 5000 })
  const v = cli.ok ? cli.stdout.trim() : ''
  if (v && !out.includes(v)) out.push(v)
  return out
}

export class GitHub {
  constructor({ fetch: f = fetch, tokens = findTokens, now = Date.now, api = API } = {}) {
    Object.assign(this, { fetch: f, tokens, now, api })
    this.token = null
    this.bad = new Set()
    this.lookAt = 0
    this.limitedUntil = 0
    this.problem = null
    this.cache = new Map()
  }

  /** Requests that start together share one search. */
  findToken() {
    if (this.token) return Promise.resolve(this.token)
    this.finding ??= this.searchToken().finally(() => {
      this.finding = null
    })
    return this.finding
  }

  async searchToken() {
    if (this.now() < this.lookAt) return null
    this.lookAt = this.now() + RETRY_TOKEN_MS
    const all = await this.tokens()
    this.token = all.find(t => !this.bad.has(t)) ?? null
    if (!this.token) {
      this.problem = all.length ? REJECTED : NO_TOKEN
      // A token GitHub refused may be good again later (a wrong clock, an outage).
      this.bad.clear()
    }
    return this.token
  }

  /** { status, data }: data is null unless GitHub answered 200. status 0: no answer, 429: over the limit. */
  async get(path) {
    if (this.now() < this.limitedUntil) return { status: 429, data: null }
    for (let round = 0; round < 3; round += 1) {
      const token = await this.findToken()
      if (!token) return { status: 401, data: null }
      const known = this.cache.get(path)
      let res
      try {
        res = await this.fetch(this.api + path, {
          headers: {
            accept: 'application/vnd.github+json',
            'x-github-api-version': '2022-11-28',
            'user-agent': 'gh-desk-codex',
            authorization: `Bearer ${token}`,
            // An unchanged answer (304) does not count against the hourly limit.
            ...(known ? { 'if-none-match': known.etag } : {}),
          },
          redirect: 'follow',
          signal: AbortSignal.timeout(TIMEOUT_MS),
        })
      } catch {
        this.problem = 'GitHub does not answer; trying again'
        return { status: 0, data: null }
      }
      if (res.status === 401) {
        await res.body?.cancel().catch(() => {})
        this.bad.add(token)
        if (this.token === token) this.token = null
        this.lookAt = 0
        this.cache.clear()
        continue
      }
      const left = res.headers.get('x-ratelimit-remaining')
      const after = Number(res.headers.get('retry-after'))
      if (res.status === 429 || (res.status === 403 && (left === '0' || after > 0))) {
        await res.body?.cancel().catch(() => {})
        const reset = Number(res.headers.get('x-ratelimit-reset')) * 1000
        const until = after > 0 ? this.now() + after * 1000 : left === '0' && reset > 0 ? reset : this.now() + 60_000
        this.limitedUntil = Math.min(Math.max(until, this.now() + 5000), this.now() + 3600_000)
        this.problem = 'GitHub rate limit reached; waiting for it to lift'
        return { status: 429, data: null }
      }
      this.problem = null
      if (res.status === 304 && known) {
        this.cache.delete(path)
        this.cache.set(path, known)
        return { status: 200, data: known.data }
      }
      if (!res.ok) {
        await res.body?.cancel().catch(() => {})
        return { status: res.status, data: null }
      }
      let data
      try {
        data = await res.json()
      } catch {
        return { status: 0, data: null }
      }
      const etag = res.headers.get('etag')
      // A commit never changes, and its answer is long: the desk keeps what it needs of it.
      if (etag && !/\/commits\/\w+$/.test(path)) {
        this.cache.delete(path)
        this.cache.set(path, { etag, data })
        if (this.cache.size > MAX_CACHE) this.cache.delete(this.cache.keys().next().value)
      }
      return { status: 200, data }
    }
    this.problem = REJECTED
    return { status: 401, data: null }
  }
}
