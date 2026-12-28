# GitHub Desk for Codex

A live GitHub panel for [Codex](https://developers.openai.com/codex). When Codex pushes, starts a workflow or merges a pull request, the panel shows what happens next: workflow runs with their steps, the commits and pull requests of this chat, and the state of your local clone.

This is a separate plugin from the Claude Code one in the root of this repository. It has no npm dependencies.

## What you get

| Where you use Codex | What you see |
| --- | --- |
| Desktop app | A panel in a tab next to the chat, with buttons and links |
| Terminal (macOS, Linux, WSL) | A status line, plus the panel as a Markdown file in the sidebar |
| Terminal on native Windows | A status line, plus a link to the panel file at the end of the answer |
| IDE extension, Codex on the web | Nothing: this plugin does not run there |

The status line looks like this while a run goes on, and after it:

```
● ci  3/4 Complete job 0:21
✓ ci  done in 0:24
```

Tested so far: Codex CLI 0.180.0 on Linux, and the desktop app on Windows 11, where the panel opens by itself after a push. The Windows terminal and macOS have not been tried yet. If something breaks there, please open an issue.

## Install

You need Node.js 20 or newer, git, and a Codex version with plugins.

```
codex plugin marketplace add rahmanbbx/gh-desk
codex plugin add gh-desk@gh-desk
```

1. Quit Codex completely, start it again and open a new chat: chats that were already open do not get the plugin. The plugin runs a small script around shell commands to notice pushes, and Codex runs it only after you trust it. In the terminal use `/hooks`, in the desktop app **Settings > Hooks**. Read the three hooks and trust them. Without that the panel cannot open by itself. Codex asks again when an update changes the hooks.
2. Sign in to GitHub with `gh auth login`, or set `GITHUB_TOKEN` or `GH_TOKEN`. For private repositories a fine-grained token needs read access to Actions, Contents and Pull requests.
3. In the terminal, run `/statusline` once and choose GitHub Desk.

## Use

Work as usual. After a push Codex is asked to open the panel. You can also ask for it: "Open the GitHub panel", or "Show owner/name in the GitHub panel" for a repository this chat has not touched.

In the terminal the panel opens as a snapshot. Press Ctrl+X, then S, to move to the sidebar, and Enter to make it live. The sidebar needs a window at least 100 columns wide.

To stop the panel from opening by itself, create `~/.codex/gh-desk/config.json`:

```json
{ "autoOpen": false }
```

## Good to know

- A hook in Codex cannot open a panel. It can only ask the model to do it, so now and then the model may skip it. Asking for the panel always works.
- A command that Codex leaves running in the background is noticed when Codex reads its result. If it never does, the push is missed.
- Behind a proxy, Node.js 20 ignores `HTTPS_PROXY`. Use Node.js 24.

## Privacy

The plugin talks only to `api.github.com`, and only reads. The token stays in memory. The files in `~/.codex/gh-desk` hold repository names, branches, folders and times, plus the panel's text. They contain no tokens, commands or command output, and they go after a week without use. On native Windows the panel file is in `.git/gh-desk` of your clone, because Codex opens only files inside the workspace.

## Development

```
cd codex
node --test test/*.test.mjs
```

`src/shell.mjs` is generated from the Claude Code mod, so both read shell commands the same way. After a change in `hooks/register.tsx`, run `node scripts/sync-parser.mjs ../hooks/register.tsx` (it needs the `typescript` package).
