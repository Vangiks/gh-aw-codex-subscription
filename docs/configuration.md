# Настройки и проверки

## Собственный workflow

После [установки](installation.md) сохраните, например, `.github/workflows/translate.md`:

```markdown
---
on:
  workflow_dispatch:
  report-blocked-version: false
if: github.event.repository.private == true && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
runs-on: [self-hosted, linux, codex-subscription]
permissions:
  contents: read
checkout: false
timeout-minutes: 5
imports:
  - Vangiks/gh-aw-codex-subscription/engine/codex-subscription.md@v0.2.0 # x-release-please-version
engine:
  id: codex-subscription
  env:
    CODEX_REASONING_EFFORT: low
tools:
  github: false
  cli-proxy: false
safe-outputs:
  threat-detection: false
  report-issues: false
  create-issue: false
  report-missing-tool: false
  report-missing-data: false
  report-incomplete: false
  noop:
    max: 1
    report-as-issue: false
sandbox:
  agent:
    mounts:
      - /opt/codex:/opt/codex:ro
      - /var/lib/gh-aw-codex:/var/lib/gh-aw-codex:rw
network:
  allowed: [chatgpt.com, auth.openai.com]
---

Translate "The build finished successfully" into French.
If the safeoutputs MCP server is available, call noop once with the translation
as its message. Also print the translation as your final answer.
```

Укажите нужный тег релиза (или точный SHA коммита) в `imports`. Для настроек по умолчанию блок `engine.env` можно опустить, оставив `engine: { id: codex-subscription }`.
Чтобы выбрать модель, укажите её точный ID в `engine.model` (без префикса
провайдера). Иначе модель выбирает Codex. Поддерживаемые параметры `engine.env`:

- `CODEX_REASONING_EFFORT`: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`.
- `CODEX_VERBOSITY`: `low`, `medium`, `high`.
- `CODEX_AGENTS_ENABLED`: `"true"` или `"false"` — разрешить или отключить
  нативное делегирование Codex CLI.
- `CODEX_AGENT_CONCURRENCY`: положительное целое **в кавычках** — предел
  одновременно открытых дочерних сессий, а не число обязательных запусков.
- `CODEX_WORKSPACE`: `"true"` включает [Native Workspace](#native-workspace)
  в Actions. По умолчанию выключен.
- `CODEX_SANDBOX`: `"read-only"` или `"disabled"` — включить
  [безопасное чтение файлов и Git](#безопасное-чтение-файлов-и-git) через
  отдельный изолированный контейнер `codex-exec-server` (требует
  `CODEX_WORKSPACE: "true"`). По умолчанию выключен.

Не все модели поддерживают все значения. `gh-aw` v1.4.8 не передаёт `engine.args`
и `engine.config` в скрипт этого custom engine. Произвольные параметры CLI,
пользовательский `config.toml` и подмена провайдера не поддерживаются.
Каждый запуск — отдельный `codex exec --ephemeral`. По умолчанию используются
настройки делегирования самого Codex. Чтобы попросить модель распределить
работу, задайте роли и условие завершения в тексте задания. Например:

```yaml
engine:
  id: codex-subscription
  env:
    CODEX_AGENTS_ENABLED: "true"
    CODEX_AGENT_CONCURRENCY: "2"
```

> Поручи двум субагентам независимо перевести текст и сравни их варианты.
> Дождись обоих ответов. Только родитель вызывает `noop` с итоговым переводом.

Делегирование зависит от модели. Если порядок и число запусков нужно
гарантировать, опишите их отдельными заданиями в своём проекте.

## Инструменты и доступ к репозиторию

Для этого движка задавайте `tools.cli-proxy: false`. Используйте `tools.github`,
`mcp-servers` и `safe-outputs` в workflow. Адаптер подключает **HTTP-эндпоинты
шлюза gh-aw**, а не исходные команды MCP-серверов. Доступные через шлюз
инструменты вызываются без запроса подтверждения. Ограничивайте права, `allowed`
и тома серверов; промпт не ограничивает доступ. Модель сама вызывает инструменты.
Текст ответа не превращается автоматически в действие или `noop`.

Для чтения через GitHub MCP вместо локального checkout замените блок `tools`
в примере выше и задайте нужный репозиторий и путь в промпте:

```yaml
tools:
  cli-proxy: false
  github:
    toolsets: [repos]
  startup-timeout: 35
  timeout: 80
```

Оставьте `permissions: { contents: read }`. Токен GitHub получает шлюз,
а не Codex. `startup-timeout` и `timeout` задают время подключения и вызова
инструмента в секундах для каждого MCP-сервера. Они не продлевают общий
`timeout-minutes` задания. Если их опустить, действуют настройки CLI.

В [примере ревью](workflows/repository-review.md) шаг `Stage review inputs`
копирует только четыре обычных файла из checkout в отдельный каталог. Список
меняется в этом шаге. Сервер `workspace` видит только копии в режиме `ro`.
Не монтируйте весь `github.workspace` с `ro`: Safe Outputs нужен тот же корень
с `rw`, а `gh-aw-mcpg` отклоняет конфликтующие режимы одного пути.
Для записи в отдельное дерево нужен `rw` для этого дерева и разрешённые инструменты
записи на соответствующем MCP-сервере. Права GitHub и публикация изменений
настраиваются отдельно. В примере `publish: false` оставляет Issue в режиме
предпросмотра; `publish: true` разрешает отдельному заданию создать одну Issue.

`tools.bash` и `tools.edit` не включают локальный shell или редактор Codex.
По умолчанию CLI запускается в пустом каталоге даже при наличии checkout.
В этом режиме передавайте доверенные инструкции в промпте или через импорт `gh-aw`.

## Native Workspace

Для доверенного проекта удалите `checkout: false` из первого примера,
замените блок `engine` и повторно выполните `gh aw compile --strict`:

```yaml
engine:
  id: codex-subscription
  env:
    CODEX_WORKSPACE: "true"
    CODEX_AGENTS_ENABLED: "true"
```

Codex стартует в корне `GITHUB_WORKSPACE`. Он сам выбирает корневой
`AGENTS.override.md` или `AGENTS.md` и обнаруживает `.agents/skills/`.
Укажите имена skills **в исходном промпте**. Например:

> Используй `$review` и `$test-review` как два независимых задания.
> Создай двух субагентов с чистым контекстом. Каждому передай полный
> текст инструкций только его skill, а не одно название. Дождись обоих ответов.

В Codex CLI 0.177.4 режим `multi_agent_v1` раскрывает `$skill` в первом
сообщении субагенту, но `multi_agent_v2` передаёт его как обычный текст.
Режим зависит в том числе от модели. В примере выше Codex загружает оба
skill для родителя, поэтому этот способ не изолирует их от родителя.

Вложенные `src/AGENTS.md`
не загружаются при старте из корня. Скрипты skills, shell и локальный Git
в этом режиме без `CODEX_SANDBOX` не включаются. Для чтения остальных файлов
используйте MCP или режим `CODEX_SANDBOX: "read-only"` ниже.
`preview` не монтирует checkout даже с этими настройками.

Движок проверяет приватность, событие (`workflow_dispatch`, `push` или
`schedule`), точное имя основной ветки и совпадение `HEAD` с `GITHUB_SHA`.
Нужен обычный checkout с каталогом `.git`. Корневые инструкции, `.agents`
и `.codex` должны быть без локальных изменений, дополнительных файлов и
символических ссылок. Не изменяйте их другими шагами во время работы агента.
При нарушении условий задание завершается до запроса к модели.
Для внутренних PR приватного репозитория (без форков, с целевой веткой по умолчанию)
движок загружает корневые инструкции и `.agents/skills` строго из доверенного
коммита `base.sha` (см. [Доверенное ревью PR](#доверенное-ревью-pr));
`pull_request_target` и PR из форков всегда отклоняются.

Движок не выдаёт `--trust` для проектной конфигурации. У каждого запуска
свой `CODEX_HOME` внутри закрытого каталога сессии со ссылкой на постоянный
`auth.json` для обновления логина. Если Docker запрещает создание вложенного
пространства имён `bubblewrap`, Codex не может читать проектные инструкции
через свой файловый sandbox. Тогда движок подключает проверенные корневые
инструкции и `.agents/skills` через временные домашние каталоги Codex.
В этом случае skills видны как пользовательские, а не проектные. Профиль
доступа не расширяется. При других ошибках проверки sandbox запуск отменяется.

## Безопасное чтение файлов и Git

Чтобы разрешить модели и субагентам выполнять команды чтения (`cat`, `rg`,
`find`, `git diff`, `git log`, `git show`, `git status`) без доступа к
`auth.json` и секретам runner, включите `CODEX_SANDBOX: "read-only"` и
смонтируйте каталог сокета брокера в режиме `ro`:

```yaml
engine:
  id: codex-subscription
  env:
    CODEX_WORKSPACE: "true"
    CODEX_SANDBOX: "read-only"
    CODEX_AGENTS_ENABLED: "true"
sandbox:
  agent:
    mounts:
      - /opt/codex:/opt/codex:ro
      - /var/lib/gh-aw-codex:/var/lib/gh-aw-codex:rw
      - /run/gh-aw-codex-exec:/run/gh-aw-codex-exec:ro
```

Runner запускает локальный брокер песочницы на `/run/gh-aw-codex-exec/broker.sock`.
Перед стартом модели движок запрашивает у брокера одноразовый контейнер с
`codex-exec-server` (`--network none`, `--read-only`, `--cap-drop ALL`,
`no-new-privileges`) и монтированием только проверенного `GITHUB_WORKSPACE`
в режиме `ro`. Все вызовы `exec_command` родителя и субагентов выполняются
в этом изолированном контейнере без сети, без `auth.json`, без `docker.sock`
и без переменных окружения runner. Сессия ChatGPT и вызовы MCP-шлюза остаются
в основном контейнере AWF. При отсутствии сокета брокера, активных учётных
данных в `.git/config` или нарушении условий `CODEX_WORKSPACE` задание
завершается с ошибкой до запроса к модели. По окончании запроса контейнер исполнения сразу удаляется.

### Доверенное ревью PR

Для событий `pull_request`, `pull_request_review` и `pull_request_review_comment`
в приватном репозитории (только внутренние PR в ветку по умолчанию, без форков)
укажите `checkout: { fetch-depth: 0 }`, чтобы базовый коммит `base.sha` был
доступен в локальной истории Git для `git diff` и извлечения доверенных инструкций:

```yaml
on:
  pull_request:
    types: [opened, synchronize]
  report-blocked-version: false
if: github.event.repository.private == true && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == github.event.repository.default_branch
checkout:
  fetch-depth: 0
engine:
  id: codex-subscription
  env:
    CODEX_WORKSPACE: "true"
    CODEX_SANDBOX: "read-only"
    CODEX_AGENTS_ENABLED: "true"
sandbox:
  agent:
    mounts:
      - /opt/codex:/opt/codex:ro
      - /var/lib/gh-aw-codex:/var/lib/gh-aw-codex:rw
      - /run/gh-aw-codex-exec:/run/gh-aw-codex-exec:ro
```

В этом режиме движок извлекает `AGENTS.override.md`/`AGENTS.md` и `.agents/skills`
напрямую из Git-дерева доверенного коммита `github.event.pull_request.base.sha`
во временный каталог запуска (`project_doc_max_bytes=0`), а брокер песочницы
маскирует в изолированном контейнере `AGENTS.md`, `AGENTS.override.md`, `.agents`
и `.codex` ветки PR пустыми read-only точками монтирования. При этом код PR и
история Git (`git diff <base>...HEAD`, `rg`, `cat`) доступны модели на чтение.
Подмена, добавление или удаление `AGENTS.override.md`, `.agents` или `.codex`
внутри PR не влияет на инструкции агента.

### Дневной лимит AI Credits в `gh-aw`

В `gh-aw` v1.4.8 по умолчанию действует суточный guardrail
`GH_AW_DEFAULT_MAX_DAILY_AI_CREDITS` (`5000`). Поскольку сессия ChatGPT ходит
на `chatgpt.com` напрямую (без API-key прокси AWF), учётный файл
`token_usage.jsonl` остаётся пустым, и `gh-aw` консервативно начисляет по
`1000` условных AI Credits за каждый запуск — после 5 запусков за 24 часа
задание `agent` начинает пропускаться (`skipped`). Это внутренний предохранитель
`gh-aw`, а не биллинг провайдера. Чтобы поднять суточный порог для своего
репозитория, задайте переменную GitHub Actions:

```bash
gh variable set GH_AW_DEFAULT_MAX_DAILY_AI_CREDITS --body 100000 -R OWNER/REPO
```

Служебные задания `gh-aw` (`pre_activation`, `activation`, `safe_outputs`,
`conclusion`) лучше оставлять на стандартном `ubuntu-slim` (не переносить их
через `runs-on-slim` на `codex-subscription`), чтобы том с сессией ChatGPT
монтировался только в единственное задание `agent`.

## Локальные команды

| Команда | Что проверяет |
|---|---|
| `pnpm run typecheck` | Строгая проверка типов |
| `pnpm run build` | Генерация `engine/codex-subscription.md` |
| `pnpm test` | Проверки без сети с подставными CLI и шлюзом |
| `pnpm run check:workflow` | Импорт и `gh aw compile --strict` во временном Git-репозитории |
| `pnpm run check:workspace` | После `setup`: реальный Codex CLI и субагент в Docker с локальной заглушкой модели, без сети и тома сессии |
| `pnpm run doctor` | Docker, Compose, компоненты образа, вход в `gh` и Codex |
| `pnpm run doctor --live` | Дополнительно один запрос с ожидаемым ответом `CODEX_SUBSCRIPTION_OK` |
| `pnpm preview путь/к/workflow.md` | Реальный запрос с текстом задания и настройками модели |

`preview` не запускает Actions, не обрабатывает импорты и выражения GitHub,
не эмулирует AWF, MCP или публикацию. Через `--stdin` можно добавить данные:

```bash
printf 'README.md: Run start.\nentrypoint.sh: Only run is supported.\n' \
  | pnpm preview docs/workflows/repository-review.md --stdin
```

## Граница доверия

Используйте [авторизацию аккаунта в CI/CD](https://learn.chatgpt.com/docs/auth/ci-cd-auth)
только для доверенной приватной автоматизации. Содержимое промпта и результаты
инструментов передаются модели, итоговый ответ попадает в лог. Запросы расходуют
лимит аккаунта. При ошибках входа переключения на API-ключ нет.

Контейнер `codex` непривилегированный. Runner использует вложенный Docker с
`privileged: true`. Сокет хоста не монтируется, но это не надёжная изоляция от
хоста. Сессия доступна процессу Codex на запись для обновления токенов.
Встроенный shell, плагины, hooks и веб-поиск отключены, профиль инструментов
запрещает доступ к каталогу сессии. Не монтируйте его в MCP-серверы.
Защита не распространяется на произвольные шаги Actions: доверяйте всем
авторам workflow и запускайте runner в выделенной VM. В примерах отдельный
AI-анализ угроз отключён. Не запускайте их на недоверенном коде.
