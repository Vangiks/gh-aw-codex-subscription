# Установка

Для разработки достаточно Node.js 24 и pnpm (версия задана в `package.json`).
Если pnpm не установлен, выполните `corepack enable pnpm`. Для Docker и GitHub Actions
используйте выделенную Linux x86_64 VM с Docker Engine, Compose v2 с поддержкой
`cgroup: private`, Git и GitHub CLI. Внешний HTTP-сервер и туннель не требуются.

## 1. Собрать образ и войти

Из каталога движка:

```bash
pnpm install --frozen-lockfile
gh extension install github/gh-aw --pin v1.4.8  # если ещё не установлено
pnpm run setup
pnpm run login
pnpm run doctor
```

`setup` генерирует движок и собирает образ с полным дистрибутивом Codex CLI
0.177.4, проверяя SHA-256. Файлы чужого проекта, `gh-aw` и компиляция примера
для этого не нужны. `setup` создаёт `.build/cache.json` перед Docker-сборкой.
По умолчанию список пуст, и runner скачивает зависимости при получении задания.

Для обычного входа откройте ссылку из терминала на том же компьютере.
Порт `127.0.0.1:1455` используется только на время входа. На VPS используйте
`pnpm run login --device-auth` с включённым Device Code Login в ChatGPT.
Не передавайте ссылку, код и `auth.json` другим людям.

Сессия остаётся в томе Compose `session` между запусками; это тот же том,
что у прежнего `local.sh`. Не копируйте личный `~/.codex`, не используйте один
том на нескольких машинах и не запускайте `docker compose down -v`, если хотите
сохранить сессию. При отзыве токена повторите вход.

## 2. Подключить приватный проект

Ручное копирование файлов движка в целевой репозиторий не требуется. Создайте
[свой workflow](configuration.md) в `.github/workflows/` (или возьмите за основу
[пример ревью](workflows/repository-review.md)) и подключите движок через `imports`
с привязкой к тегу релиза или точному SHA коммита:

```yaml
imports:
  - Vangiks/gh-aw-codex-subscription/engine/codex-subscription.md@v0.1.0 # x-release-please-version
engine:
  id: codex-subscription
```

В целевом проекте выполните `gh aw compile --strict`. Компилятор сам скачает
определение движка, зафиксирует SHA коммита релиза в `.github/aw/imports/` и
встроит скрипты в `.lock.yml`. Проверьте и опубликуйте в основной ветке Markdown
workflow, `.lock.yml`, `.github/aw/imports/` и `.github/aw/actions-lock.json`.

При выходе нового релиза обновите тег в `imports:`, повторно выполните
`gh aw compile --strict` в целевом проекте и пересоберите образ на VM из того же
тега (`git fetch --tags && git checkout vX.Y.Z && pnpm install --frozen-lockfile && pnpm run setup`).
Для локальной проверки ещё не выпущенной ревизии (или автономного vendoring)
можно скопировать `engine/codex-subscription.md` в
`.github/workflows/shared/codex-subscription.md` и указать `imports: [shared/codex-subscription.md]`.

Если при холодном старте скачивание AWF не укладывается в тайм-аут, из каталога
движка выполните `pnpm run setup --cache /path/to/your-workflow.lock.yml`.
Этот вариант кэширует публичные Actions из задания `agent` по SHA и заранее
скачивает образ AWF по digest при старте runner. Используйте только проверенный
lock-файл без приватных Actions. Повторный `setup` без `--cache` отключает прогрев.

## 3. Выполнить одно задание

Из каталога движка, под учётной записью `gh` с правами администратора
целевого репозитория:

```bash
pnpm start OWNER/REPO
```

Скрипт проверяет приватность проекта и вход в ChatGPT. `gh` на хосте получает
одноразовую конфигурацию runner и передаёт её через stdin. Имя workflow
не требуется: runner может получить **любое** задание с подходящими метками.

После `Listening for Jobs` запустите свой workflow. Для примера откройте
**Actions → Codex repository review → Run workflow** и выберите основную ветку.
Оставьте `publish` выключенным для предпросмотра в сводке. Проверьте `agent` и
`conclusion`. После задания регистрация и контейнер удаляются; следующий
запуск требует нового `pnpm start`. При прерывании до получения задания
проверьте **Settings → Actions → Runners** на оставшуюся регистрацию
`codex-subscription-local`.

Не запускайте `docker compose up`: для runner требуется одноразовая
конфигурация. Образы AWF и MCP кэшируются между запусками в именованном томе
`dind-cache` (при старте runner очищает контейнеры, тома, сети и build-кэш
внутри вложенного Docker, сохраняя только скачанные образы). Для сброса кэша
образов без потери сессии ChatGPT выполните
`docker volume rm gh-aw-codex-subscription_dind-cache`.

Для автоматического запуска одноразового runner по мере появления заданий
(например, при добавлении лейбла на PR) используйте фоновый режим наблюдения:

```bash
pnpm watch OWNER/REPO --interval 20
```

`watch` проверяет очередь GitHub Actions для указанных приватных репозиториев и
поднимает свежий одноразовый контейнер `runner` только когда появляется задание
с метками `[self-hosted, linux, codex-subscription]`. В простое вложенный Docker
не запущен, а токен `gh` остаётся снаружи контейнера. На выделенной Linux VM
команду можно оформить как `systemd --user` сервис с `Restart=always`.

Для отдельной диагностики вложенного Docker есть
`docker compose run --rm -T runner check-docker` (привилегированный контейнер).
