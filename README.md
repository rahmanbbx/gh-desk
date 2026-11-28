# GitHub Desk для Claude Code

Мод для Claude Code. Когда Claude делает `git push` или запускает workflow, сбоку открывается панель «GitHub», как панель агентов. В ней видно, что происходит на GitHub прямо сейчас.

- У каждого репозитория свой блок и свой цвет.
- Раздел Actions: запуски workflow, их jobs и шаги с отметками ✓ ● ○ ✗, время и полоса прогресса. Когда запуск закончится, придёт уведомление: готово или ошибка с названием шага.
- Раздел «Коммиты»: коммиты, сделанные в этой переписке, с изменёнными файлами (A, M, D, R) и числом строк.
- Раздел PR: pull request'ы, открытые или обновлённые в этой переписке.
- Над полем ввода строка с текущим запуском.

Мод показывает только то, что происходит в текущей переписке. Старые запуски и коммиты в панель не попадают.

## Установка

В терминале:

```
claude plugin install gh-desk --marketplace rahmanbbx/gh-desk
```

Или в сессии Claude Code в терминале:

```
/plugin install gh-desk --marketplace rahmanbbx/gh-desk
```

В приложении Claude (вкладка Code): кнопка «+» у поля ввода, затем Plugins, Add marketplace, `rahmanbbx/gh-desk`, затем Add plugin.

Потом `/reload-plugins` или новая сессия.

## Токен GitHub

Мод читает GitHub REST API (`api.github.com`), ему нужен токен. Он ищет его в таком порядке:

1. Переменная окружения `GITHUB_TOKEN` или `GH_TOKEN`.
2. Заголовок `Authorization` MCP-сервера `github` в `~/.claude.json`, если он подключён.

Подойдёт fine-grained token с правами на чтение Actions, Contents и Metadata. Для списка PR нужно ещё право Pull requests. Токен хранится только в памяти и никуда не записывается.

## Как пользоваться

- Ничего делать не нужно: панель открывается сама после `git push` (в Bash или PowerShell), запуска workflow через API (`.../dispatches`, re-run, `gh workflow run`) или записи в репозиторий через MCP `github`.
- `/github` открывает панель, `/github owner/repo` показывает репозиторий. Можно писать просто имя: `/github my-app`, владелец подставится из токена.
- У Claude есть инструмент `mcp__gh-desk__watch`: он вызывает его, когда запускает workflow другим способом.
- Кнопки «Actions», «Коммиты» и «PR» в блоке открывают и сворачивают разделы, «Скрыть» убирает блок.

Журнал мода: `~/.claude/mods-logs/gh-desk.log`.

## English

A Claude Code mod. After `git push` or a workflow dispatch it opens a "GitHub" side pane with the GitHub Actions runs (jobs, steps, status), the commits and the pull requests of the current chat, one coloured block per repository, plus a row above the prompt and a toast when a run ends. Install with `claude plugin install gh-desk --marketplace rahmanbbx/gh-desk`. It reads a token from `GITHUB_TOKEN`, `GH_TOKEN`, or the github MCP server's header in `~/.claude.json`. The interface is in Russian.

MIT License.
