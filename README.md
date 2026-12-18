# gh-aw-codex-subscription

Неофициальный независимый движок для [GitHub Agentic Workflows](https://github.github.com/gh-aw/).
Запускает Codex CLI с отдельной сессией ChatGPT, без ключей OpenAI API.
Проект не аффилирован с OpenAI или GitHub; пользователи самостоятельно отвечают
за соблюдение условий своей подписки и рекомендаций по
[CI/CD-авторизации ChatGPT](https://learn.chatgpt.com/docs/auth/ci-cd-auth).
Для доверенных приватных проектов, не для публичных runner и PR из форков.

Задача, инструменты и публикация результатов задаются в Markdown workflow
пользователя. Движок передаёт промпт в `codex exec` и подключает разрешённые
MCP-серверы через шлюз `gh-aw`. В доверенной основной ветке можно включить
[загрузку `AGENTS.md` и проектных skills](docs/configuration.md#native-workspace).
Делегированием управляет сам Codex.

## Разработка

Используйте Node.js 24 LTS (также работает 22.18+) и pnpm 9.14.4. Для тестов не нужны Docker,
авторизация или запросы к модели.

```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm run check:project
```

Исходник движка — [src/engine.ts](src/engine.ts). `build` генерирует один
переносимый [engine/codex-subscription.md](engine/codex-subscription.md).
Не редактируйте его вручную. После изменения движка запустите `build` перед
тестами и сохраните Markdown вместе с исходником.

Для проверки незакоммиченных изменений через настоящие GitHub Actions
используется отдельный приватный стенд. После настройки достаточно
`pnpm e2e test workspace`. Эта команда обновляет **только стенд** и расходует
лимит подписки. [Команды разработки и E2E](AGENTS.md#живые-проверки-только-по-запросу).

## Локальный запуск

Нужен Docker Compose. Для компиляции workflow дополнительно нужны Git и `gh` с `gh-aw` v1.4.8.

```bash
pnpm run setup
pnpm run login            # пропустите, если сессия уже есть
pnpm run doctor           # без обращения к модели
pnpm run doctor --live    # один реальный запрос без файлов
```

`pnpm preview путь/к/workflow.md` отправляет только текст задания.
Для передачи дополнительных данных используйте `--stdin`. Этот режим
не подключает MCP, не читает checkout и ничего не публикует.
Для GitHub Actions импортируйте движок по тегу релиза
(`Vangiks/gh-aw-codex-subscription/engine/codex-subscription.md@v0.1.0`) <!-- x-release-please-version --> и укажите
`engine: { id: codex-subscription }` с [настройками runner и sandbox](docs/configuration.md).

- [Архитектура движка, контейнеров и песочницы](docs/architecture.md)
- [Установка и регистрация одноразового runner](docs/installation.md)
- [Настройки, безопасность и локальная разработка](docs/configuration.md)
- [Пример ревью с предпросмотром Issue](docs/workflows/repository-review.md)
- [Участие в разработке](CONTRIBUTING.md) · [Политика безопасности](SECURITY.md) · [Лицензия MIT](LICENSE)
