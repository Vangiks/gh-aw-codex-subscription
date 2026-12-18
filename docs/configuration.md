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
  - shared/codex-subscription.md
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

Для настроек по умолчанию замените весь блок `engine` на `engine: codex-subscription`.
Чтобы выбрать модель, укажите её точный ID в `engine.model` (без префикса
провайдера). Иначе модель выбирает Codex. Поддерживаемые параметры `engine.env`:

- `CODEX_REASONING_EFFORT`: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`.
- `CODEX_VERBOSITY`: `low`, `medium`, `high`.
- `CODEX_AGENTS_ENABLED`: `"true"` или `"false"` — разрешить или отключить
  нативное делегирование Codex CLI.
- `CODEX_AGENT_CONCURRENCY`: положительное целое **в кавычках** — предел
  одновременно открытых дочерних сессий, а не число обязательных запусков.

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
CLI запускается в пустом каталоге, не читает `AGENTS.md` и skills из checkout
автоматически. Доверенные инструкции передайте в промпте или через импорт `gh-aw`.

## Локальные команды

| Команда | Что проверяет |
|---|---|
| `pnpm run typecheck` | Строгая проверка типов |
| `pnpm run build` | Генерация `engine/codex-subscription.md` |
| `pnpm test` | Проверки без сети с подставными CLI и шлюзом |
| `pnpm run check:workflow` | Импорт и `gh aw compile --strict` во временном Git-репозитории |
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
