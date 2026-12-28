# GitHub Desk for OpenCode

An OpenCode plugin. When the agent runs `git push` or starts a workflow, a GitHub panel opens beside the chat and shows what is happening on GitHub right now. It is the OpenCode version of [GitHub Desk for Claude Code](../README.md).

<img src="images/panel.png" width="600" alt="GitHub panel in OpenCode: a ping run on step 2 of 5 with step times, and the commit that started it">

- Actions: workflow runs with their jobs, steps and times. When a run ends, a toast says whether it passed or which step failed.
- Commits: the commits made or pushed during this chat, with changed files and line counts.
- Pull requests: the ones opened or updated during this chat, with their checks.
- Local: the branch, changed files and unpushed commits of the clone on your computer.
- A row above the prompt shows the run in progress.

## What you need

- OpenCode 2.x in the terminal (tested with 2.6.7 on Windows and Linux). OpenCode 1.x and OpenCode Desktop use other plugin systems and are not supported.
- git.
- A GitHub token, or the GitHub CLI signed in with `gh auth login`.
- Access to `api.github.com`.

## Install

From GitHub:

```
opencode plugin add 'github:rahmanbbx/gh-desk#main::path:opencode'
```

From a local clone, add the full path of this folder to `plugins` in `~/.config/opencode/opencode.json` (on Windows `C:\Users\<you>\.config\opencode\opencode.json`, with `/` in the path):

```json
{
  "plugins": ["/path/to/gh-desk/opencode"]
}
```

Restart OpenCode after either one.

## GitHub token

The plugin uses `GITHUB_TOKEN` or `GH_TOKEN` if one is set, and otherwise asks the GitHub CLI for its token (`gh auth token`). A fine-grained token with read access to Actions, Contents, Metadata and Pull requests is enough.

The token stays in memory, is sent only to `api.github.com`, and is not written to the log.

## Usage

The panel opens by itself after a push or a workflow start in the chat, including a push from a script, from a background command, or one you type yourself with `!`. Commands such as `git status` add the Local section without opening the panel.

`/github` opens the panel in the current chat. `/github owner/repo` shows a repository.

The agent has a tool, `gh_desk_watch`, for a workflow it started some other way.

Typing stays in the prompt when the panel opens by itself. Press `ctrl+x` then `→` to move into the panel and `ctrl+x` then `←` to go back. The mouse works too.

| Key in the panel | What it does |
| --- | --- |
| `tab`, `shift+tab` | next or previous button |
| `enter` | press the button |
| `↑`, `↓`, `PgUp`, `PgDn` | scroll |
| `f` | full screen |
| `q` | close |

## Limits

- In a terminal narrower than 101 columns OpenCode can only show the panel full screen, so it does not open by itself. The row above the prompt still shows the run, and `/github` opens the panel.
- Only chats you have opened in this OpenCode window are followed.
- If OpenCode is connected to a server on another computer, the Local section and quiet pushes (`git push -q`) are not visible to the plugin.
- If the same chat is open in two windows, the list of repositories saved last is the one kept.
- Not tested on macOS.

The log is `~/.local/state/gh-desk/opencode.log`.

## Development

`src/core.js` is generated from `../hooks/register.tsx`, the code of the Claude Code mod. Do not edit it by hand. After a change in `register.tsx`:

```
npm install
bun run core
bun run typecheck
bun test
```

`bun run check` tells whether `src/core.js` is up to date.

## License

MIT
