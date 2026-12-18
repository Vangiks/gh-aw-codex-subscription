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

В доверенном проекте нужен только общий движок. Второй файл — необязательный пример:

| Из этого репозитория | В целевом проекте |
|---|---|
| `engine/codex-subscription.md` | `.github/workflows/shared/codex-subscription.md` |
| `docs/workflows/repository-review.md` | `.github/workflows/repository-review.md` |

Создайте [свой workflow](configuration.md) в `.github/workflows/` или
адаптируйте пример. В целевом проекте выполните `gh aw compile --strict`,
проверьте и опубликуйте оба Markdown, соответствующий `.lock.yml` и
`.github/aw/actions-lock.json` в основной ветке. При обновлении движка
повторите копирование и компиляцию: скрипты встраиваются в `.lock.yml`.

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
конфигурация. Для отдельной диагностики вложенного Docker есть
`docker compose run --rm -T runner check-docker` (привилегированный контейнер).
