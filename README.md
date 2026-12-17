# gh-aw-codex-subscription

Экспериментальный [Custom Engine для `gh-aw`](.github/workflows/shared/codex-subscription.md).
Запускает установленный `codex exec` с авторизацией ChatGPT. Не требует
`OPENAI_API_KEY`, `CODEX_API_KEY`, туннеля или отдельного сервера. Это не
встроенный `engine: codex` и не API-прокси.

Первая проверка — один фиксированный запрос из [subscription-smoke.md](.github/workflows/subscription-smoke.md).
Движок принимает текст через `GH_AW_PROMPT`, проверяет `codex login status`,
передаёт промпт через stdin и требует успешного завершения CLI. В примере
дополнительно проверяется точный ответ `CODEX_SUBSCRIPTION_OK`. Ключи API,
переменные провайдеров и GitHub-токены не передаются дочернему процессу.
При ошибке входа или исчерпании лимита переключения на другой способ оплаты нет.
Остаток лимитов и списания проверяйте в своём аккаунте, не по ответу модели.

## 1. Проверить локально без регистрации runner

Проверено с Linux x86_64, Node.js 22, Codex CLI 0.177.4, Python 3 с PyYAML
(`python3-yaml` на Ubuntu), GitHub CLI и `gh aw` v1.4.8.

```bash
# Только если gh aw ещё не установлен:
gh extension install github/gh-aw --pin v1.4.8

gh aw compile --strict
python3 -m unittest -v
```

Тесты используют подставной CLI и не расходуют лимит. Для **одного настоящего
запроса** через существующий локальный вход ChatGPT с файловым хранилищем:

```bash
codex login status
python3 smoke.py --home "${CODEX_HOME:-$HOME/.codex}"
```

Ожидаемый вывод: `Codex: CODEX_SUBSCRIPTION_OK`. Скрипт запускает тот же
`harness-script`, что и скомпилированный workflow, но без GitHub Actions,
дополнительных системных инструкций `gh-aw` и сетевого экрана AWF.
Не используйте личный каталог Codex для runner.

## 2. Первый запуск GitHub Actions на локальной машине

Используйте **отдельную Linux VM и доверенный приватный репозиторий**.
Не регистрируйте runner под основным пользователем рабочей станции или в
окружении OpenHands. Любой, кто может менять workflow на этом runner,
потенциально имеет доступ к сессии и Docker. Метка runner — не граница
безопасности. Не запускайте на нём задания из форков или непроверенных веток.

1. В VM подготовьте непривилегированного пользователя, Docker Engine с
   Compose, Node.js, Python с PyYAML и Codex CLI, доступный по системному
   `PATH` внутри AWF (например, `/usr/local/bin/codex`, не ссылка в домашний
   каталог). Проверьте `docker info`, `docker compose version`, `codex --version`.
   Нужен запас места для загрузки образов. Входящие порты не нужны.
2. От имени пользователя runner выполните в VM, в каталоге проекта:

   ```bash
   sudo install -d -m 700 -o "$(id -u)" -g "$(id -g)" /var/lib/gh-aw-codex
   CODEX_HOME=/var/lib/gh-aw-codex codex -c 'cli_auth_credentials_store="file"' login --device-auth
   python3 smoke.py
   ```

   Войдите в ChatGPT в своём браузере. Не передавайте код входа и `auth.json`
   в чат, GitHub Secrets, артефакты или Git. Каталог остаётся на диске:
   Codex сам обновляет сессию. Используйте один runner на каталог, не копируйте
   сессию между машинами.
3. Опубликуйте проверенные `.md`, `.lock.yml` и `.github/aw/actions-lock.json`
   в основной ветке приватного репозитория. При изменении движка или примера
   заново выполните `gh aw compile --strict` и проверьте изменения lock-файла.
4. Откройте **Settings → Actions → Runners → New self-hosted runner**.
   Скачайте Linux runner в отдельный каталог VM вне репозитория, проверьте
   SHA-256 по инструкции GitHub и распакуйте. В каталоге runner запустите:

   ```bash
   ./config.sh --url https://github.com/Vangiks/gh-aw-codex-subscription \
     --name codex-local --labels codex-subscription --ephemeral
   ./run.sh
   ```

   Токен регистрации из Settings введите в интерактивный запрос `config.sh`.
   Для другого репозитория замените URL. После одного задания GitHub снимет
   регистрацию runner; саму VM и каталог Codex это не удаляет.
5. **Actions → Codex subscription smoke test → Run workflow**, основная ветка.
   Проверьте шаг `agent → Run Codex with ChatGPT login`: он должен вывести
   `Codex: CODEX_SUBSCRIPTION_OK`. Пропущенный шаг не считается успехом.
   Только `agent` использует локальный runner, служебные задания — `ubuntu-slim`.

## Границы прототипа

- Вход через аккаунт ChatGPT — [вариант для доверенной приватной автоматизации](https://learn.chatgpt.com/docs/auth/ci-cd-auth).
  Не используйте его для публичных репозиториев.
- Включены строгий режим `gh-aw` и AWF. `/var/lib/gh-aw-codex` смонтирован
  в sandbox на запись для обновления токенов. Это **не изоляция токенов от
  процесса агента**. CLI работает в пустом временном каталоге с `read-only`,
  без shell, плагинов и веб-поиска. Это проверка промпта, не ревью кода.
- `gh-aw` поднимает стандартный GitHub MCP gateway, но движок пока не
  подключает его к CLI. Safe Outputs для записи и отдельный AI-анализ угроз
  выключены: в этом тесте нет публикации результатов, а анализ по умолчанию
  потребовал бы отдельную авторизацию Copilot. Не расширяйте этот пример
  на недоверенные промпты без пересмотра изоляции и прав.
