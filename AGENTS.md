# Разработка gh-aw-codex-subscription

Это инструкции для работы **над движком**, не промпт тестового проекта.
Отвечай и веди документацию по-русски. Команды ниже выполняй из корня
репозитория движка. Перед изменениями проверь `git status -sb`, перед
публикацией — `git remote -v` и состав коммита. Не отправляй изменения
в `main` движка без явного согласования.

## Как устроен проект

- Это универсальный custom engine для GitHub Agentic Workflows (`gh-aw`).
  Задача, права, MCP, Safe Outputs и политика ревью принадлежат workflow
  потребителя. Не добавляй сюда логику AuraAssist, собственный оркестратор
  субагентов или парсер skills.
- `src/engine.ts` — запуск `codex exec --ephemeral`, настройки модели,
  проверка workspace и подключение MCP. Скрипт встраивается в CommonJS
  и исполняется на чужом runner: только встроенные модули Node.js.
- `src/cli.ts` → `renderEngine()` → `engine/codex-subscription.md`.
  Не правь сгенерированный Markdown вручную. После изменения генератора
  или движка выполни `pnpm run build` **до тестов** и сохрани результат
  в том же коммите. `gh aw compile` встраивает код в `.lock.yml`: простая
  замена Markdown в проекте потребителя не обновляет исполняемый workflow.
- `src/runner.ts` — запуск одноразового JIT runner и прогрев образа;
  `src/sandbox.ts` — брокер изолированного `codex-exec-server` для чтения
  файлов и Git без доступа к сессии и сети; `src/auth.ts` — вход и локальный
  preview; `entrypoint.sh`, `Dockerfile` и `docker-compose.yaml` — окружение
  исполнения. `scripts/e2e.ts` — проверка локальной сборки в отдельном приватном
  репозитории.
- В основном проекте в `.github/workflows/` оставляй только пайплайны проверки
  и выпуска движка (`lint.yml`, `build.yml`, `tests.yml`, `validation.yml`,
  `security.yml`, `nightly.yml`, `release.yml`). Тестовые skills, контрольные
  данные и живые workflow находятся в отдельном проекте
  `Vangiks/gh-aw-codex-subscription-e2e`. Не подменяй ими этот `AGENTS.md`.

## Первый запуск

Node.js 24 LTS (минимум 22.18), pnpm 9.14.4, Git. Для интеграции — актуальный
`gh`, `gh-aw` v1.4.8, Docker Engine и Compose v2 на Linux x86_64.

```bash
mise install               # или вручную Node.js 24 + corepack enable pnpm
mise exec -- hk install    # локальные git-хуки pre-commit, commit-msg, pre-push
pnpm install --frozen-lockfile
gh auth status --hostname github.com
gh aw version              # если нет: gh extension install github/gh-aw --pin v1.4.8
pnpm run setup             # сборка движка и локального Docker-образа
pnpm run doctor            # проверка Docker, gh и ChatGPT без запроса к модели
```

Для локальных тестов вход не нужен. Если `doctor` сообщает об отсутствии
сессии, пользователь сам выполняет `pnpm run login` (браузер) или
`pnpm run login --device-auth` (VPS), затем повторяет `pnpm run doctor`.
Не запрашивай у пользователя одноразовый код или файл сессии.

## Обычная проверка изменений

```bash
pnpm run build
pnpm run check:project
pnpm run check:workflow
mise run agents
mise run markdown
mise run shell
mise run docker
mise run actions-security
mise run secrets
mise run vulnerabilities
git diff --check
git status -sb
```

- `pnpm run check:project` запускает `oxfmt --check`, `oxlint`, `tsc --noEmit`,
  `build` и модульные тесты (`pnpm test` проверяет в том числе актуальность
  собранного Markdown). Сообщения коммитов и заголовки PR проверяются
  `commitlint` по Conventional Commits (`pnpm run lint:commits`).
- `pnpm run check:workflow` компилирует примеры документации с `--strict`
  во временном Git-репозитории, без запуска Actions. Сохраняй примеры
  в `docs/configuration.md` исполняемыми: `tests/workflow.ts` извлекает их.
- Для изменений workspace, авторизации, skills и делегирования дополнительно
  выполни `pnpm run check:workspace`. Это реальный Codex CLI в Docker с
  синтетическим репозиторием и локальным имитатором модели, без внешней сети
  и без тома сессии. Сначала нужен `setup`. Это не проверка подписки или AWF.
- После изменений содержимого образа (`Dockerfile`, `entrypoint.sh`,
  контейнерный код, версия CLI) пересобери его через `pnpm run setup`.
  Для диагностики вложенного Docker только на выделенной машине:
  `docker compose run --rm -T runner check-docker` (привилегированный запуск).
- После подготовки коммита проверь `git diff --cached --check` и
  `git diff --cached --stat`. В чистом checkout после сборки
  `git diff --exit-code -- engine/` проверяет воспроизводимость.

## Живые проверки: только по запросу

Реальные вызовы расходуют лимит подписки. Для короткой проверки авторизации
есть `pnpm run doctor --live`. `pnpm preview docs/workflows/repository-review.md`
отправляет только задание; `--stdin` добавляет данные. Не передавай секреты.
Preview не подключает checkout, AWF, MCP, импорты и Safe Outputs.

### Проверка локальных изменений без публикации движка

```bash
# Один раз в текущем рабочем каталоге, под учётной записью владельца:
pnpm e2e init Vangiks/gh-aw-codex-subscription-e2e

# Основной способ: собрать текущие исходники, синхронизировать стенд и проверить:
pnpm e2e test workspace
```

`init` привязывает существующий стенд в игнорируемом `.build/e2e.json`.
`test` берёт **локальные исходники, включая незакоммиченные правки**.
Коммит в основном репозитории, релиз и публикация Docker-образа не нужны.
Проверяй, что отправляешь: `sync` и `test` могут создать коммит в `main`
**тестового** репозитория с копией движка и сгенерированными lock-файлами.
Не запускай их для непроверенного кода. Исходные `verify-*.md` и данные берутся
из стенда, не из текущего checkout. Не редактируй `.lock.yml` вручную.

| Команда | Когда нужна |
|---|---|
| `pnpm e2e sync` | Собрать и обновить только стенд, без запуска модели |
| `pnpm e2e run workspace` | Повторить уже опубликованный на стенде сценарий без синхронизации |
| `pnpm e2e verify RUN_ID` | Проверить артефакты завершённого запуска без нового вызова модели |
| `pnpm e2e test session` | Проверить подписку и один `noop` |
| `pnpm e2e test workspace` | Корневые инструкции, два skill, передача заданий субагентам |
| `pnpm e2e test sandbox` | Чтение файлов (`rg`, `cat`, `find`) и Git в изолированном `codex-exec-server` |
| `pnpm e2e test github-mcp` | Чтение тестового файла через GitHub MCP |
| `pnpm e2e test delegation` | Два чтения тестового файла и объединённый результат |
| `pnpm e2e test --all` | Последовательно запустить пять сценариев без создания Issues |
| `pnpm e2e test issue` | Создать настоящую Issue на стенде. Только с отдельного разрешения |

`run` и `test` сами запускают одноразовый runner с меткой конкретного запуска.
Не запускай параллельно `pnpm start` или второй тест с тем же томом сессии.
При ошибке не повторяй публикацию вслепую. Подставь номер из ссылки команды:

```bash
repo=Vangiks/gh-aw-codex-subscription-e2e
gh run list -R "$repo" -L 5
gh run view RUN_ID -R "$repo" --json status,conclusion,headSha,jobs
pnpm e2e verify RUN_ID
gh api "repos/$repo/actions/runners" --jq '.runners[] | [.name,.status,.busy]'
```

Проверяй конкретный SHA, итог workflow, `safeoutputs.jsonl` и вызовы из
файла `rpc-messages.jsonl` (каталог `mcp-logs` артефакта `agent`). Зелёный job `agent` или
текст модели сами по себе не доказывают успех. Два чтения не доказывают
независимость субагентов. Не публикуй сырые логи и артефакты. В отчёте
разделяй офлайн-проверки, реальные запуски и непроверенные предположения.

### Обычный проект-потребитель (не E2E)

Только для согласованного проекта. Опубликованные релизы подключаются по тегу:
`imports: [Vangiks/gh-aw-codex-subscription/engine/codex-subscription.md@vX.Y.Z]`
(после смены тега в целевом проекте выполни `gh aw compile --strict`, проверь
каталог `.github/aw/` с `actions-lock.json` и `.lock.yml`, а на VM
пересобери образ из того же тега). Для проверки ещё не выпущенной локальной сборки:

```bash
# Из движка, когда в целевом проекте временно используется imports: [shared/codex-subscription.md]:
pnpm run build
target=/path/to/consumer
mkdir -p "$target/.github/workflows/shared"
cp engine/codex-subscription.md "$target/.github/workflows/shared/"
(cd "$target" && gh aw compile --strict && git status -sb)
```

После согласованной публикации в целевом проекте:

```bash
# Терминал 1, из движка:
pnpm start OWNER/REPO
# Терминал 2, после Listening for Jobs, для ручного workflow:
gh workflow run WORKFLOW.lock.yml -R OWNER/REPO --ref main
gh run watch RUN_ID -R OWNER/REPO --exit-status
```

Для прогрева образа: `pnpm run setup --cache /path/to/workflow.lock.yml`
только с проверенным lock-файлом. Обычный `setup` сбрасывает прогрев.

## Границы доверия и особенности версий

- Только сессия ChatGPT через `codex login`, без переключения на API-ключ.
  Не читай и не логируй `auth.json`, JIT-конфигурацию, заголовки MCP и токены.
  Не коммить `.build`, `.env`, личный `~/.codex`. Том `session` монтируется
  в `/var/lib/gh-aw-codex` на запись для обновления логина. Не передавай его
  MCP-серверам. Не используй `docker compose down -v` или `docker compose up`.
- Runner привилегированный, с вложенным Docker, без сокета хоста. Используй
  выделенную VM и только доверенные приватные проекты. Метка runner не
  заменяет контроль доступа: любой автор workflow потенциально управляет
  шагами Actions. Не запускай задания из форков и недоверенных PR.
- Оставляй `tools.cli-proxy: false`. Подключай только HTTP-эндпоинты шлюза
  `gh-aw`, не команды MCP из репозитория. Токен GitHub нужен шлюзу, не модели.
  Ограничивай права в workflow, не промптом. Публикацию выполняет отдельный
  job Safe Outputs. `engine.args` и `engine.config` в `gh-aw` v1.4.8 не
  передаются этому custom engine; поддерживаемые параметры см. в документации.
- `CODEX_WORKSPACE` по умолчанию выключен. Для `"true"` нужны обычный checkout
  приватного репозитория: либо основная ветка (`workflow_dispatch`, `push`,
  `schedule`, точный `GITHUB_SHA`), либо внутренний PR в основную ветку без
  форков (`pull_request`, `pull_request_review`, `pull_request_review_comment`,
  с `checkout: { fetch-depth: 0 }`). Не обходи проверку изменений и ссылок в
  инструкциях, `.agents` и `.codex`. На PR инструкции и `.agents/skills`
  извлекаются строго из доверенного коммита `base.sha`, а в контейнере
  `codex-exec-server` пути `AGENTS.md`, `AGENTS.override.md`, `.agents` и
  `.codex` ветки PR маскируются пустыми `:ro` точками монтирования.
  `pull_request_target` и PR из форков всегда запрещены.
- Не включай `--trust`, локальный shell в контейнере сессии, hooks, плагины
  или полный доступ к диску для обхода ошибок sandbox. При запрете namespace
  `bubblewrap` движок подключает проверенные инструкции через временные
  домашние каталоги, не расширяя права. `tools.bash` и `tools.edit` не
  включают локальные инструменты Codex. Для безопасного чтения файлов и Git
  используется `CODEX_SANDBOX: "read-only"` с монтированием
  `/run/gh-aw-codex-exec:/run/gh-aw-codex-exec:ro`: команды выполняются в
  отдельном одноразовом контейнере `codex-exec-server` (`--network none`,
  `--read-only`, `GITHUB_WORKSPACE:ro`, без `auth.json` и `docker.sock`).
- В Codex CLI 0.177.4 `multi_agent_v1` раскрывает `$skill` в первом сообщении
  субагенту, `multi_agent_v2` может передать имя как текст. Для совместимости
  указывай skills в исходном задании и проси родителя передать каждому
  дочернему агенту текст только его инструкций. Родитель видит оба skill.
  При обновлении CLI перепроверь оба режима, обновление логина через ссылку
  и поведение sandbox. Обновляй версии и контрольные суммы согласованно.

Подробности: [архитектура](docs/architecture.md), [установка](docs/installation.md),
[настройки](docs/configuration.md), [пример ревью](docs/workflows/repository-review.md).
