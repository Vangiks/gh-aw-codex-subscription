# Разработка gh-aw-codex-subscription

`gh-aw-codex-subscription` — универсальный custom engine и self-hosted JIT runner
для GitHub Agentic Workflows (`gh-aw`), запускающий Codex CLI по сессии ChatGPT
без ключей OpenAI API.

Это инструкции для работы **над движком**, не промпт тестового проекта.
Отвечай и веди документацию и ADR по-русски. Сообщения коммитов и заголовки PR
оформляй по Conventional Commits (`pnpm run lint:commits`). Команды выполняй из
корня репозитория. Перед изменениями проверяй `git status -sb`, перед
публикацией — `git remote -v` и состав коммита. Не отправляй изменения в `main`
без явного согласования.

## Куда смотреть перед изменениями

Архитектура, обоснования ограничений и пользовательские руководства вынесены из
этого файла. Перед правками читай релевантные ADR и документы:

| Область | Документ |
|---|---|
| Карта файлов, топология контейнеров, сокеты и потоки данных | [docs/architecture.md](docs/architecture.md) |
| Однофайловый CommonJS-движок и отказ от собственного оркестратора | [ADR-0001](adr/0001-single-file-engine-without-orchestrator.md) |
| Одноразовый DinD JIT runner и блокировка тома сессии ChatGPT | [ADR-0002](adr/0002-ephemeral-dind-runner-and-session-lock.md) |
| Инструменты только через HTTP-шлюз `gh-aw` и публикация Safe Outputs | [ADR-0003](adr/0003-gateway-only-mcp-and-safe-outputs.md) |
| Верификация `CODEX_WORKSPACE`, PR `base.sha` и fallback `bubblewrap` | [ADR-0004](adr/0004-trusted-workspace-and-pr-base-instructions.md) |
| Изолированный брокер чтения файлов и Git (`CODEX_SANDBOX: "read-only"`) | [ADR-0005](adr/0005-isolated-readonly-exec-sandbox-broker.md) |
| Внешний приватный E2E-стенд и верификация по артефактам | [ADR-0006](adr/0006-external-private-e2e-stand.md) |
| Установка, сборка образа, вход и подключение проектов-потребителей | [docs/installation.md](docs/installation.md) |
| Параметры `engine.env`, режимы работы и компилируемые примеры | [docs/configuration.md](docs/configuration.md) |

## Инварианты разработки и безопасности

- Не добавляй логику конкретных проектов-потребителей (включая AuraAssist),
  собственный оркестратор субагентов или парсер skills.
- В `src/engine.ts` используй только встроенные модули `node:*`. Не редактируй
  `engine/codex-subscription.md` вручную: после правок движка или `src/cli.ts`
  выполни `pnpm run build` **до тестов** и сохрани результат в том же коммите.
- В `.github/workflows/` держи только CI и выпуск движка; тестовые skills и
  живые workflow находятся в `Vangiks/gh-aw-codex-subscription-e2e`.
- Сохраняй примеры в `docs/configuration.md` исполняемыми: их извлекает
  `tests/workflow.ts`.
- Не читай и не логируй `auth.json`, JIT-конфиг, заголовки MCP и токены; не
  запрашивай у пользователя одноразовый код или файл сессии; не коммить `.build`,
  `.env` и `~/.codex`.
- Не используй `docker compose down -v` и `docker compose up`; не обходи
  проверки workspace и песочницы через `--trust`, локальный shell в контейнере
  сессии, hooks или плагины.
- При обновлении Codex CLI согласованно обновляй версии и контрольные суммы и
  перепроверяй вход по ссылке, fallback `bubblewrap` и передачу `$skill` в
  `multi_agent_v1` / `multi_agent_v2`.

## Первый запуск

Node.js 24 LTS (минимум 22.18), pnpm 9.14.4, Git. Для интеграции — `gh`,
`gh-aw` v1.4.8, Docker Engine и Compose v2 на Linux x86_64.

```bash
mise install               # или вручную Node.js 24 + corepack enable pnpm
mise exec -- hk install    # локальные git-хуки pre-commit, commit-msg, pre-push
pnpm install --frozen-lockfile
gh auth status --hostname github.com
gh aw version              # если нет: gh extension install github/gh-aw --pin v1.4.8
pnpm run setup             # сборка движка и локального Docker-образа
pnpm run doctor            # проверка Docker, gh и ChatGPT без запроса к модели
```

Для локальных тестов вход не нужен. При отсутствии сессии пользователь сам
выполняет `pnpm run login` (или `pnpm run login --device-auth` на VPS) и
повторяет `pnpm run doctor`.

## Команды разработки и проверок

| Команда | Назначение |
|---|---|
| `pnpm run build` | Сгенерировать `engine/codex-subscription.md` из исходников |
| `pnpm run format` | Отформатировать код через `oxfmt` |
| `pnpm run check:project` | `format:check`, `lint`, `typecheck`, `build` и модульные тесты `pnpm test` |
| `pnpm run check` | `check:project` и проверка последнего коммита `lint:commits` |
| `pnpm run check:workflow` | Скомпилировать примеры из `docs/configuration.md` через `gh aw compile --strict` |
| `pnpm run check:workspace` | Реальный Codex CLI в Docker с локальной заглушкой модели (нужен `setup`) |
| `pnpm run setup` | Пересобрать образ после правок `Dockerfile`, `entrypoint.sh`, контейнерного кода или CLI |
| `mise run agents` | Проверка инструкций агентов (`agnix --strict`) |
| `mise run markdown` | Проверка Markdown (`rumdl`) |
| `mise run shell` | Проверка `entrypoint.sh` (`shellcheck`) |
| `mise run docker` | Проверка `Dockerfile` (`hadolint`) и `docker-compose.yaml` |
| `mise run actions-security` | Проверка `.github/workflows/*.yml` (`gh aw lint --shellcheck`) |
| `mise run secrets` | Поиск секретов в рабочей копии (`betterleaks`) |
| `mise run vulnerabilities` | Проверка зависимостей (`osv-scanner`) |

Обычный набор перед коммитом:

```bash
pnpm run check:project
pnpm run check:workflow
mise run agents && mise run markdown && mise run shell && mise run docker
mise run actions-security && mise run secrets && mise run vulnerabilities
git diff --check
git status -sb
```

- Для правок workspace, авторизации, skills и делегирования дополнительно
  запусти `pnpm run check:workspace` (без сети и без тома сессии).
- После подготовки коммита проверь `git diff --cached --check`,
  `git diff --cached --stat`, а в чистом checkout после сборки —
  `git diff --exit-code -- engine/`.
- Для диагностики вложенного Docker только на выделенной VM:
  `docker compose run --rm -T runner check-docker`.

## Живые проверки: только по запросу

Реальные вызовы расходуют лимит подписки. Для короткой проверки авторизации
есть `pnpm run doctor --live`. `pnpm preview docs/workflows/repository-review.md`
(с `--stdin` для данных) отправляет только промпт без checkout, AWF, MCP и Safe
Outputs; не передавай туда секреты.

### E2E-стенд для локальных изменений

```bash
pnpm e2e init Vangiks/gh-aw-codex-subscription-e2e  # один раз, сохраняет .build/e2e.json
pnpm e2e test workspace                             # собрать локальные правки, обновить стенд и прогнать
```

`sync` и `test` берут **текущие локальные исходники (включая незакоммиченные)**
и могут создать коммит в `main` стенда — не запускай их для непроверенного кода
и не редактируй `.lock.yml` вручную.

| Команда | Когда нужна |
|---|---|
| `pnpm e2e sync` | Собрать и обновить стенд без запуска модели |
| `pnpm e2e run workspace` | Повторить уже опубликованный сценарий без синхронизации |
| `pnpm e2e verify RUN_ID` | Сверить артефакты завершённого запуска без нового вызова модели |
| `pnpm e2e test session` | Подписка и один `noop` |
| `pnpm e2e test workspace` | Корневые инструкции, два skill и делегирование субагентам |
| `pnpm e2e test sandbox` | Чтение файлов (`rg`, `cat`, `find`) и Git в `codex-exec-server` |
| `pnpm e2e test github-mcp` | Чтение тестового файла через GitHub MCP |
| `pnpm e2e test delegation` | Два чтения тестового файла и объединённый результат |
| `pnpm e2e test --all` | Пять сценариев последовательно без создания Issues |
| `pnpm e2e test issue` | Создать настоящую Issue на стенде (только с отдельного разрешения) |

`run` и `test` сами поднимают одноразовый runner. Не запускай параллельно
`pnpm start` или второй тест на одном томе `session`. При ошибке не повторяй
публикацию вслепую — сними диагностику:

```bash
repo=Vangiks/gh-aw-codex-subscription-e2e
gh run list -R "$repo" -L 5
gh run view RUN_ID -R "$repo" --json status,conclusion,headSha,jobs
pnpm e2e verify RUN_ID
gh api "repos/$repo/actions/runners" --jq '.runners[] | [.name,.status,.busy]'
```

Проверяй конкретный SHA, итог workflow, `safeoutputs.jsonl` и вызовы из файла
`rpc-messages.jsonl` (каталог `mcp-logs` артефакта `agent`): зелёный job `agent`
или текст модели сами по себе успех не доказывают. Не публикуй сырые логи и
артефакты; в отчёте разделяй офлайн-проверки, реальные запуски и непроверенные
предположения.

Подключение и запуск на обычном проекте-потребителе (только по согласованию)
описаны в [docs/installation.md](docs/installation.md).
