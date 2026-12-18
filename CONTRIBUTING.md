# Участие в разработке

Спасибо за интерес к `gh-aw-codex-subscription`. Перед открытием Pull Request
ознакомьтесь с архитектурой в [docs/architecture.md](docs/architecture.md) и
решениями в каталоге [adr/](adr/).

## Границы проекта

Движок остаётся универсальным и минимальным:

- не добавляйте логику конкретных проектов-потребителей, собственный
  оркестратор субагентов или парсер skills;
- в [src/engine.ts](src/engine.ts) используйте только встроенные модули
  Node.js (`node:*`);
- не редактируйте [engine/codex-subscription.md](engine/codex-subscription.md)
  вручную — он генерируется командой `pnpm run build` и должен коммититься
  вместе с исходниками.

## Требования и настройка окружения

Нужны Node.js 24 LTS (минимум 22.18), `pnpm` 9.14.4 и Git. Для полной проверки
удобно установить инструменты через [mise](https://mise.jdx.dev/):

```bash
mise install
mise exec -- hk install
pnpm install --frozen-lockfile
```

Для модульных тестов не требуются Docker, подписка ChatGPT или запросы к модели.
Для проверки компиляции примеров (`pnpm run check:workflow`) нужен `gh` с
расширением `gh-aw` v1.4.8; для проверки контейнера (`pnpm run check:workspace`) —
Docker Engine и Compose v2 на Linux x86_64.

## Проверки перед отправкой PR

Сообщения коммитов и заголовки Pull Request проверяются по
[Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`,
`docs:`, `refactor:`, `ci:`, `chore:`, `test:`).

```bash
pnpm run check:project
pnpm run check:workflow
mise run agents
mise run markdown
mise run shell
mise run docker
mise run actions-security
mise run secrets
mise run vulnerabilities
```

Если изменения затрагивают `src/engine.ts` или `src/cli.ts`, убедитесь, что
пересобранный [engine/codex-subscription.md](engine/codex-subscription.md)
включён в коммит (`pnpm run build && git diff --exit-code -- engine/`).

## Живые E2E-проверки

Внешние Pull Request проверяются автоматическими офлайн-тестами и песочницей
в GitHub Actions (без доступа к сессии ChatGPT). Интеграционные прогоны с
настоящей подпиской выполняются мейнтейнером отдельно на приватном E2E-стенде
(см. [ADR-0006](adr/0006-external-private-e2e-stand.md)).

## Безопасность

Не публикуйте секреты, `auth.json`, сырые логи и отчёты об уязвимостях в Issues
или Pull Requests — см. [SECURITY.md](SECURITY.md).
