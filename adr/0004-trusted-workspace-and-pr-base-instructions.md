# ADR-0004: Проверять checkout и загружать инструкции PR только из базового коммита

Status: accepted
Date: 2026-12-18

Чтение `AGENTS.md`, `.agents` и `.codex` из непроверенного рабочего дерева
позволяет подменить инструкции или skills через ветку PR, символические ссылки
или предыдущие шаги workflow. Поэтому `CODEX_WORKSPACE` по умолчанию выключен и
запускает `codex` в пустом временном каталоге (`project_doc_max_bytes=0`). При
`CODEX_WORKSPACE: "true"` разрешён только приватный репозиторий в двух режимах:
чистый checkout основной ветки на точном `GITHUB_SHA` без симлинков и локальных
правок агентных путей либо внутренний PR в основную ветку без форков, где
инструкции и `.agents/skills` извлекаются напрямую из Git-объектов доверенного
коммита `base.sha` во временный `CODEX_HOME`. Если среда контейнера запрещает
user namespaces для `bubblewrap`, уже проверенные инструкции подключаются через
временный `CODEX_HOME` без расширения прав.

## Considered Options

Событие `pull_request_target`, PR из форков, флаг `--trust` для проектной
конфигурации или ослабление файлового sandbox при отказе `bubblewrap` позволяли
бы недоверенному содержимому менять конфигурацию и привилегии запуска.

## Consequences

Для ревью внутренних PR требуется `checkout: { fetch-depth: 0 }`, а в
[песочнице чтения](0005-isolated-readonly-exec-sandbox-broker.md) пути
`AGENTS.md`, `AGENTS.override.md`, `.agents` и `.codex` ветки PR маскируются
пустыми read-only точками монтирования. При обновлении Codex CLI нужно
перепроверять fallback `bubblewrap` и передачу `$skill` в `multi_agent_v1` и
`multi_agent_v2`.
