# ADR-0005: Вынести чтение файлов и Git в одноразовый контейнер без сети и сессии

Status: accepted
Date: 2026-12-18

Контейнер AWF имеет доступ на запись к сессии ChatGPT (`auth.json`), заголовкам
шлюза MCP и исходящему HTTPS к OpenAI, поэтому включение локального
`shell_tool` внутри него позволяло бы командам читать секреты сессии. Для
режима `CODEX_SANDBOX: "read-only"` в контейнере `runner` работает брокер
`src/sandbox.ts` (`/run/gh-aw-codex-exec/broker.sock`). По запросу движка он
проверяет путь `GITHUB_WORKSPACE` и отсутствие учётных данных в `.git/config`,
запускает одноразовый контейнер `codex-exec-server` (`--network none`,
`--read-only`, `--cap-drop ALL`, `GITHUB_WORKSPACE:ro`) без `auth.json`,
`docker.sock` и окружения runner и проксирует вызовы через цепочку локальных
сокетов.

## Considered Options

Передача `docker.sock` в контейнер AWF или выполнение команд чтения в самом
контейнере сессии нарушили бы изоляцию токенов авторизации от исполняемых
процессов.

## Consequences

В контейнере сессии `shell_tool`, плагины и hooks остаются отключёнными, а
`tools.bash` и `tools.edit` не активируют локальные инструменты Codex. Для
чтения файлов (`rg`, `cat`, `find`) и истории Git workflow монтирует
`/run/gh-aw-codex-exec:/run/gh-aw-codex-exec:ro` поверх `CODEX_WORKSPACE: "true"`.
При закрытии управляющего сокета брокер немедленно удаляет контейнер
исполнения (`docker rm -f`).
