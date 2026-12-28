/** GitHub's own words: queued, in_progress, completed, waiting, requested, pending. */
export type GhStatus = string
/** success, failure, cancelled, skipped, timed_out, action_required, neutral; null while running. */
export type GhConclusion = string | null

export type GhStep = {
  name: string
  status: GhStatus
  conclusion: GhConclusion
  /** Epoch ms, 0 when GitHub has not said. */
  startedAt: number
  endedAt: number
}

export type GhJob = {
  id: number
  name: string
  status: GhStatus
  conclusion: GhConclusion
  startedAt: number
  endedAt: number
  steps: GhStep[]
}

export type GhRun = {
  id: number
  /** owner/name */
  repo: string
  /** The workflow's name, e.g. "scrape". */
  name: string
  /** push, workflow_dispatch, schedule... */
  event: string
  branch: string
  sha: string
  /** The commit message's first line or the run title. */
  title: string
  status: GhStatus
  conclusion: GhConclusion
  url: string
  startedAt: number
  endedAt: number
  jobs: GhJob[]
}

export type GhCommit = {
  sha: string
  /** The message's first line. */
  title: string
  author: string
  /** Epoch ms. */
  at: number
  url: string
  /** -1 until the commit's details arrive. */
  files: number
  additions: number
  deletions: number
  /** The first few file names (kept for state saved by 0.2.x). */
  names: string[]
  /** The changed files, up to 50; absent in state saved by 0.2.x. */
  fileList?: GhFile[]
  /** Its branch, when that is not the one the block shows. */
  branch?: string
}

export type GhFile = {
  name: string
  /** added, modified, removed, renamed, copied, changed, unchanged */
  status: string
  additions: number
  deletions: number
}

/** One workflow of a PR's head commit. */
export type GhCheck = { name: string; status: GhStatus; conclusion: GhConclusion; url: string }

/** The clone on this computer: changed files and commits not pushed yet. */
export type GhLocal = {
  /** The clone's top folder. */
  dir: string
  branch: string
  /** origin/main, or '' when the branch follows none. */
  upstream: string
  ahead: number
  behind: number
  /** The first changed files; total counts them all. */
  files: GhFile[]
  total: number
  unpushed: { sha: string; title: string }[]
  at: number
}

export type GhPull = {
  number: number
  title: string
  head: string
  base: string
  at: number
  url: string
  /** -1 until the PR's details arrive. */
  files: number
  /** ok, fail, running, approval (a fork's PR waits for a maintainer), or none when GitHub has no checks (or no access to them). */
  checks: 'ok' | 'fail' | 'running' | 'approval' | 'none'
  /** The checks one by one; absent when there are none. */
  checkList?: GhCheck[]
  /** Absent in state saved before 0.12.2: open. */
  state?: 'open' | 'draft' | 'merged' | 'closed'
}

export type GhRepoInfo = {
  /** owner/name */
  repo: string
  branch: string
  commits: GhCommit[]
  pulls: GhPull[]
  /** True when GitHub refused the PR list (the token lacks Pull requests: read). */
  pullsDenied: boolean
  /** True when GitHub refused the commit list (the token lacks Contents: read). */
  commitsDenied?: boolean
  fetchedAt: number
}

/** Which sections of a repository's block are open; absent keys take the defaults. */
export type SectionView = { actions?: boolean; commits?: boolean; pulls?: boolean; more?: boolean; local?: boolean }

declare module 'claude-code' {
  interface PluginState {
    'gh-desk': {
      runs: GhRun[]
      /** Recent commits and open PRs of each repository the mod has followed this session. */
      repos: GhRepoInfo[]
      /** owner/name of the repositories the mod follows this session, newest first. */
      known: string[]
      /** Clock time of the last tick, for live elapsed times. */
      clock: { now: number }
      /** Per repository (owner/name): the state of its clone here. */
      local: Record<string, GhLocal>
      /** Repositories being watched now. */
      watching: string[]
      /** Run ids whose cards show every step. */
      open: number[]
      /** Commit shas whose cards list every file. */
      openCommits: string[]
      /** Per repository (owner/name): which sections the person opened or closed. */
      sections: Record<string, SectionView>
      /** When this chat began (epoch ms): earlier runs and commits are not shown. */
      since: number
      /** The last problem (no token, 401, no remote), null when none. */
      problem: string | null
    }
  }
}
