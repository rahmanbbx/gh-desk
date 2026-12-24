# Installing gh-desk with Claude

This file is for Claude (or another AI agent) that installs the mod for someone. People can follow it too.

## Rules for the agent

- Talk to the user in their language. Ask one question at a time and wait for the answer.
- Check what you can yourself first, and ask only about what is missing.
- Never ask the user to paste a token into the chat, and never print one. The user types it in their own terminal.
- Before you install a program, change an environment variable or add an MCP server, say what will change and ask.

## 1. Check the computer

| Check | Command | If it is missing |
|---|---|---|
| Claude Code | `claude --version` | Required. Tested with 2.1.353; on an older version, suggest an update |
| git | `git --version` | Required. https://git-scm.com/downloads |
| GitHub CLI | `gh auth status` | Optional. It makes the token step easier. https://cli.github.com |
| Access to `api.github.com` | open https://api.github.com/zen | Required. A company network may block it |
| A token the mod can see | see step 3; check only whether it is set, not its value | Required, also for public repositories |

## 2. Ask the user

1. Do you have a GitHub account, and which repositories should the pane show: only your own, or an organization's too? An organization may have to approve the token.
2. Do you use the terminal, the desktop app, or both?
3. If no token is visible to the mod: which of the options in step 3 do you prefer? Recommend A when `gh` is signed in, otherwise B.

## 3. The token

Being signed in with `gh auth login` is not enough by itself: the mod does not read the CLI's own storage. It reads `GITHUB_TOKEN`, then `GH_TOKEN`, then the `Authorization` header of an MCP server named `github` in `~/.claude.json`.

**A. Reuse the GitHub CLI's token.** Quick, and `gh` keeps working as before. This token can usually write to your repositories, and it is stored as plain text in your user environment or shell profile.

Windows (PowerShell):

```powershell
[Environment]::SetEnvironmentVariable('GITHUB_TOKEN', (gh auth token), 'User')
```

macOS or Linux (zsh; use `~/.bashrc` for bash):

```sh
echo 'export GITHUB_TOKEN="$(gh auth token)"' >> ~/.zshrc
```

**B. A read-only token in the github MCP server.** The mod gets no write access and `gh` is not affected. Create a fine-grained token at https://github.com/settings/personal-access-tokens/new with read access to Actions, Contents, Metadata and Pull requests, then the user runs this in their own terminal with the token in place of `YOUR_TOKEN`:

```sh
claude mcp add --scope user --transport http github https://api.githubcopilot.com/mcp/ --header "Authorization: Bearer YOUR_TOKEN"
```

This also gives Claude the GitHub MCP tools, with the same read-only access. If a server named `github` exists already, do not replace it without asking.

**Avoid:** a read-only token in `GITHUB_TOKEN` or `GH_TOKEN`. The GitHub CLI prefers those variables to its own sign-in, so `gh pr create` and other writes would start to fail.

## 4. Install

```
claude plugin install gh-desk --marketplace rahmanbbx/gh-desk
```

Without a terminal, in the desktop app (Code tab): + next to the prompt box, Plugins, Add marketplace, `rahmanbbx/gh-desk`, Add plugin.

Then restart Claude Code. After a new environment variable, quit the desktop app fully, or it keeps the old environment.

## 5. Check that it works

1. In a new session, run `/github owner/repo` with one of the user's repositories. A block with its name appears.
2. If the pane shows a message instead:

| Message | What to do |
|---|---|
| No GitHub token | The mod sees no token: repeat step 3 and restart |
| GitHub rejected the token (401) | The token is wrong or expired: make a new one |
| No access to Actions (403) | Give the token Actions (read) |
| PRs hidden | Give the token Pull requests (read) |
| Repository not found | Check the name, and that the token covers this repository |

3. Tell the user that the pane opens by itself after the next `git push`, and that it shows only what happens during the current chat.
