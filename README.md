# GitHub Desk for Claude Code

A Claude Code mod. When Claude runs `git push` or starts a workflow, a "GitHub" pane opens beside the chat, much like the pane that shows running agents. It shows what is happening on GitHub right now.

<p align="center">
  <img src="images/pane-live.gif" width="560" alt="GitHub pane: a ci run goes through its six steps and passes, with a second repository's block below it">
</p>

- Each repository gets its own block in its own colour.
- Actions: workflow runs with their jobs and steps (✓ ● ○ ✗), times and a progress bar. When a run ends, a toast says whether it passed or which step failed.
- Commits: the commits made or pushed during this chat on the branches you pushed to (the last three) and on the default branch, with the files they changed (A, M, D, R) and line counts.
- Pull requests: the ones opened or updated during this chat. A draft, a merged and a closed one say so. An open one lists its workflows with their results.
- Local: the clone on your computer, as `git status`, `git diff` and `git log` see it. It shows the branch, how far it is ahead or behind, changed files with line counts, and commits not pushed yet.
- A row above the prompt shows the run in progress.

The pane covers the current chat only, so older runs and commits stay out of it.

## What it looks like

<table>
  <tr>
    <td width="50%" valign="top"><b>Actions</b>: steps, times and what failed<br><br><img src="images/pane-actions.png" alt="Actions section: a ci run that failed at Run tests, with the time of each step, and a lint run that passed"></td>
    <td width="50%" valign="top"><b>Commits</b>: changed files with line counts<br><br><img src="images/pane-commits.png" alt="Commits section: two commits with their added, modified and removed files"></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>Pull requests</b>: workflow results and merges<br><br><img src="images/pane-pull-requests.png" alt="PR section: an open pull request with two passed workflows and a merged one"></td>
    <td width="50%" valign="top"><b>Local</b>: what is changed and not pushed yet<br><br><img src="images/pane-local.png" alt="Local section: a branch two commits ahead of GitHub, three changed files and two commits not pushed"></td>
  </tr>
</table>

The pictures are drawn by the mod's own pane code from made-up repositories. Fonts and spacing in your Claude Code differ a little, and in a terminal the pane is made of text characters.

## OpenCode and Codex

This page is about the mod for Claude Code. There are also versions for two other coding agents, each in its own folder with its own README.

[GitHub Desk for OpenCode](opencode/README.md) works in the terminal version of OpenCode 2.x:

```
opencode plugin add 'github:rahmanbbx/gh-desk#main::path:opencode'
```

[GitHub Desk for Codex](codex/README.md) works in the Codex desktop app and the Codex CLI:

```
codex plugin marketplace add rahmanbbx/gh-desk
codex plugin add gh-desk@gh-desk
```

Codex runs the plugin's hooks only after you trust them, and its README shows where.

## What you need

- Claude Code (tested with 2.1.353), in the terminal or the desktop app.
- git.
- A GitHub token that the mod can read, also for public repositories. Being signed in with `gh auth login` is not enough by itself; see [GitHub token](#github-token).
- Access to `api.github.com`.

The GitHub CLI (`gh`) is optional.

## Install

### Let Claude do it

Paste this into a Claude Code chat. Claude checks what is missing, asks you a few questions and helps with the token:

```
Install the gh-desk mod for me. Follow https://raw.githubusercontent.com/rahmanbbx/gh-desk/main/INSTALL.md and ask me what you need to know.
```

### By hand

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
2. The `Authorization` header of the `github` MCP server in `~/.claude.json`, if that server is set up: this project's server first, then the one for every project. Tokens anywhere else in that file are never used.

A fine-grained token with read access to Actions, Contents and Metadata is enough. The pull request list also needs Pull requests (read); without it the pane says so and checks again every 10 minutes. The token is kept in memory only and is never written anywhere.

Do not put a read-only token in `GITHUB_TOKEN` or `GH_TOKEN` if you use the GitHub CLI: `gh` prefers those variables to its own sign-in, and its writes would fail. [INSTALL.md](INSTALL.md#3-the-token) shows two ways to set the token up.

## Usage

- The pane opens by itself after a push, whatever ran it: `git push` in Bash or PowerShell, a script or alias that pushes (its output names the repository), or a quiet push (`-q`, hidden output, a background task, a worktree), which git records in `.git/logs/refs/remotes`. The mod reads those files in the chat's folder, the repositories right under it and any folder Claude works in, after each command, at the end of a turn and every 15 seconds. Git does not record which chat pushed, so such a push counts only when a command or a background task of this chat was running at that moment; a push from another chat or a terminal in the same folder opens nothing by itself. If several chats were running commands at that moment, the one that most likely pushed opens the pane, up to 20 seconds later; if the mod cannot tell which, none does. A background command counts for its first hour, a process left behind with `nohup`, `&` or `Start-Process` for ten minutes. A new commit on a branch the pane follows (pushed from another chat or a terminal) is listed within a minute, with its run, but does not open the pane. A workflow started through the API (`.../dispatches`, a re-run, `gh workflow run`, `gh api`) and a write through a GitHub MCP server (file writes, a new branch, a new or updated PR, a merge, a workflow run or re-run) open it too. So do `gh pr merge`, `gh pr create`, `gh pr reopen`, `gh pr ready`, `gh release create` and the same writes through `gh api`, curl or `Invoke-RestMethod`. For a merge the mod asks GitHub whether the PR really was merged. A merge of the chat's own PR on the website, by auto-merge or by a merge queue is noticed within a minute; a colleague's merge is only listed. A dry run, a rejected or failed push, a deleted branch and "Everything up-to-date" open nothing. A commit marked `[skip ci]` shows no "waiting for a run". A quiet push to a remote with a `pushurl` or `remote.pushDefault` is shown for the repository it went to.
- `gh run watch` and `gh pr checks --watch` open the pane when they start. `gh pr checks` adds its pull request to the pane without opening it, even if the pull request is older than the chat.
- `git status`, `git log`, `git diff` and other everyday git commands add the Local section for a GitHub repository. They do not open the pane.
- `/github` opens the pane. `/github owner/repo` shows a repository. A bare name works too (`/github my-app`): the owner is taken from the token.
- Claude can call the `mcp__gh-desk__watch` tool after starting a workflow some other way (a dispatch from a script, the web).
- A block shows only the sections where something happened in this chat: no pull requests, no PR button. Pull requests open by themselves and the commits then fold into a button. Actions is open while a run is live or awaited, and stays open when the latest run of a workflow failed. Without a pull request, the commits are open on the top block.
- The PR, Actions, Commits and Local buttons open and close those sections, and your choice stays for the chat. The ✕ in the top right corner hides the block.

The mod's log is `~/.claude/mods-logs/gh-desk.log`.

## License

MIT
