# GitHub Desk for Claude Code

A Claude Code mod. When Claude runs `git push` or starts a workflow, a "GitHub" pane opens beside the chat, much like the pane that shows running agents. It shows what is happening on GitHub right now.

- Each repository gets its own block in its own colour.
- Actions: workflow runs with their jobs and steps (✓ ● ○ ✗), times and a progress bar. When a run ends, a toast says whether it passed or which step failed.
- Commits: the commits made during this chat on the branch you pushed to (the default branch until then), with the files they changed (A, M, D, R) and line counts.
- Pull requests: the ones opened or updated during this chat.
- A row above the prompt shows the run in progress.

The pane covers the current chat only, so older runs and commits stay out of it.

## Install

From a terminal:

```
claude plugin install gh-desk --marketplace rahmanbbx/gh-desk
```

Or at the prompt of a Claude Code session in a terminal:

```
/plugin install gh-desk --marketplace rahmanbbx/gh-desk
```

In the Claude desktop app (Code tab): click + next to the prompt box, then Plugins, Add marketplace, enter `rahmanbbx/gh-desk`, then Add plugin.

Then run `/reload-plugins` or start a new session.

## GitHub token

The mod reads the GitHub REST API (`api.github.com`) and needs a token. It looks in this order:

1. The `GITHUB_TOKEN` or `GH_TOKEN` environment variable.
2. The `Authorization` header of the `github` MCP server in `~/.claude.json`, if that server is set up.

A fine-grained token with read access to Actions, Contents and Metadata is enough. The pull request list also needs Pull requests (read); without it the pane says so and checks again every 10 minutes. The token is kept in memory only and is never written anywhere.

## Usage

- The pane opens by itself after a `git push` (in Bash or PowerShell, also behind `GIT_CONFIG_*=...` variables), a workflow started through the API (`.../dispatches`, a re-run, `gh workflow run`, `gh api`), or a write through the `github` MCP server (file writes, a new or updated PR, a merge). A dry run, a rejected push and "Everything up-to-date" open nothing.
- `/github` opens the pane. `/github owner/repo` shows a repository. A bare name works too (`/github my-app`): the owner is taken from the token.
- Claude can call the `mcp__gh-desk__watch` tool after starting a workflow some other way.
- The Actions, Commits and PR buttons in a block open and close those sections. Hide removes the block.

The mod's log is `~/.claude/mods-logs/gh-desk.log`.

## License

MIT
