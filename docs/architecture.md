# Архитектура gh-aw-codex-subscription

Этот документ описывает внутреннее устройство движка, топологию контейнеров, потоки данных и границы безопасности при локальном запуске и в GitHub Actions.

## 1. Назначение и разделение ответственности

`gh-aw-codex-subscription` — это переносимый custom engine и окружение исполнения (self-hosted JIT runner) для [GitHub Agentic Workflows (`gh-aw`)](https://github.github.com/gh-aw/), позволяющие запускать Codex CLI через постоянную сессию ChatGPT (`codex login`) без ключей OpenAI API.

Архитектура строго разделяет зоны ответственности между этим проектом, инфраструктурой `gh-aw` и целевым репозиторием потребителя:

| Уровень | За что отвечает | Чего намеренно НЕ делает |
|---|---|---|
| **Workflow потребителя** (`.github/workflows/*.md`) | Промпт задачи, расписание/события, права `permissions`, список MCP-серверов, правила `safe-outputs`, выбор режима `CODEX_WORKSPACE` и `CODEX_SANDBOX` | Не управляет токенами сессии ChatGPT и не запускает Docker-демон |
| **Инфраструктура `gh-aw`** (`gh aw compile`, AWF, `gh-aw-mcpg`) | Компиляция Markdown в `.lock.yml`, фильтрация исходящего трафика (AWF), запуск MCP-шлюза с `GITHUB_TOKEN`, проверка allowlist инструментов и отдельный job `safe_outputs` для публикации | Не знает деталей авторизации ChatGPT и внутренней изоляции `codex-exec-server` |
| **Движок `gh-aw-codex-subscription`** (этот репозиторий) | Хранение и блокировка сессии ChatGPT, одноразовый JIT runner с вложенным Docker, адаптер `engine.ts` внутри AWF, проверка чистоты checkout и изолированный брокер чтения файлов/Git (`sandbox.ts`) | Не содержит бизнес-логики конкретных проектов, собственного оркестратора субагентов или парсера skills |

---

## 2. Карта кодовой базы

Весь проект написан на TypeScript (исполняется напрямую в Node.js 24) и состоит из двух контуров: **инструментов хоста/образа** и **встраиваемого скрипта движка**.

```mermaid
flowchart TB
  subgraph Repo["Репозиторий gh-aw-codex-subscription"]
    CLI["src/cli.ts — CLI хоста и генератор renderEngine"]
    ENGINE["src/engine.ts — ядро custom engine, только встроенные модули Node.js"]
    RUNNER["src/runner.ts — JIT-регистрация runner и кэш зависимостей"]
    AUTH["src/auth.ts — login, status и preview под блокировкой сессии"]
    SANDBOX["src/sandbox.ts — брокер одноразовых контейнеров codex-exec-server"]
    E2E["scripts/e2e.ts — синхронизация и проверка на приватном E2E-стенде"]
    DOCKER["Dockerfile + entrypoint.sh + docker-compose.yaml"]
    DIST["engine/codex-subscription.md — сгенерированный переносимый движок"]
  end

  ENGINE -->|"ts.transpileModule в CommonJS"| CLI
  CLI -->|"pnpm run build"| DIST
  CLI -->|"pnpm start"| RUNNER
  DOCKER -->|"собирает локальный образ"| IMG["Образ gh-aw-codex-subscription:local"]
  RUNNER -->|"кэш при docker build"| IMG
  AUTH -->|"команды контейнера codex"| IMG
  SANDBOX -->|"фоновый сервис в runner"| IMG
  ENGINE -->|"переиспользуется в preview/status"| AUTH
  CLI -->|"renderEngine для стенда"| E2E
```

### Роль каждого файла

- **[src/engine.ts](../src/engine.ts)** — адаптер выполнения задания. При сборке транспилируется в CommonJS и встраивается прямо в YAML-фронтматтер [engine/codex-subscription.md](../engine/codex-subscription.md) как `harness-script`. Поскольку этот код исполняется внутри чужого workflow в контейнере AWF, он использует **исключительно встроенные модули Node.js** (`node:fs`, `node:net`, `node:child_process` и др.). Отвечает за валидацию настроек, проверку статуса логина ChatGPT, конвертацию конфигурации MCP-шлюза, верификацию Git checkout, поднятие локального моста к песочнице и запуск `codex exec --ephemeral`.
- **[src/cli.ts](../src/cli.ts)** — интерфейс командной строки разработчика и администратора (`build`, `setup`, `login`, `doctor`, `preview`, `start`). Содержит `renderEngine()`, который формирует `engine/codex-subscription.md` из `src/engine.ts` и встраивает туда же `mcp.config-adapter` (скрипт преобразования конфигурации шлюза `gh-aw-mcpg`).
- **[src/runner.ts](../src/runner.ts)** — управление жизненным циклом runner. На хосте проверяет через `gh api`, что целевой репозиторий приватный, проверяет наличие сессии ChatGPT, запрашивает одноразовый JIT-конфиг (`generate-jitconfig`) и передаёт его в `stdin` контейнера `runner`. Во время `docker build` этот же модуль скачивает и проверяет по SHA архивы GitHub Actions из `.build/cache.json`.
- **[src/auth.ts](../src/auth.ts)** — операции внутри непривилегированного контейнера `codex`: интерактивный вход (`login` с `--device-auth` и `login-browser` с прозрачным TCP-пробросом `0.0.0.0:1456 -> 127.0.0.1:1455` для OAuth callback без чтения и логирования трафика), проверка статуса сессии (`status`) и локальный запуск промпта без Actions (`preview`).
- **[src/sandbox.ts](../src/sandbox.ts)** — брокер изолированного чтения файлов и Git. При старте контейнера `runner` создаёт минимальный rootfs-образ `codex-exec-sandbox:local` и открывает Unix-сокет `/run/gh-aw-codex-exec/broker.sock`. По запросу движка проверяет путь `GITHUB_WORKSPACE` и отсутствие активных токенов в `.git/config`, после чего запускает одноразовый контейнер с `codex-exec-server` без сети и без доступа к сессии.
- **[entrypoint.sh](../entrypoint.sh)** (`subscription-runner`), **[Dockerfile](../Dockerfile)** и **[docker-compose.yaml](../docker-compose.yaml)** — единый локальный образ на базе `ghcr.io/actions/actions-runner` с полным дистрибутивом Codex CLI (`codex`, `codex-code-mode-host`, `codex-exec-server`), статическим Docker Engine и плагином Compose. В `entrypoint.sh` любой запуск захватывает неблокирующий `flock` на `/var/lib/gh-aw-codex`, исключая параллельное использование одной сессии.
- **[scripts/e2e.ts](../scripts/e2e.ts)** — инструмент живого интеграционного тестирования локальных правок движка на отдельном приватном репозитории `OWNER/gh-aw-codex-subscription-e2e`.

---

## 3. Конвейер сборки и подключения к проекту потребителя

Скрипты движка не подгружаются по сети во время выполнения workflow — они статически компилируются в `.lock.yml` целевого репозитория с помощью `gh aw compile`.

```mermaid
flowchart LR
  subgraph EngineRepo["1. Репозиторий движка (тег релиза vX.Y.Z)"]
    Src["src/engine.ts + src/cli.ts"] -->|"pnpm run build"| Md["engine/codex-subscription.md"]
  end

  subgraph ConsumerRepo["2. Приватный репозиторий потребителя"]
    TaskMd[".github/workflows/review.md"]
    Cached[".github/aw/imports/.../engine_codex-subscription.md"]
    LockYml[".github/workflows/review.lock.yml"]
    ActionsLock[".github/aw/actions-lock.json"]

    TaskMd -->|"gh aw compile --strict"| Cached
    TaskMd -->|"gh aw compile --strict"| LockYml
    TaskMd -->|"фиксация SHA"| ActionsLock
  end

  subgraph HostVM["3. Выделенная VM с runner (тот же тег vX.Y.Z)"]
    CacheJson[".build/cache.json"]
    LocalImg["Образ gh-aw-codex-subscription:local"]
    CacheJson -->|"docker compose build"| LocalImg
  end

  Md -->|"imports: ...@vX.Y.Z (или shared/ до релиза)"| TaskMd
  LockYml -.->|"опционально: pnpm run setup --cache"| CacheJson
```

1. `pnpm run build` генерирует [engine/codex-subscription.md](../engine/codex-subscription.md) с двумя встроенными CommonJS-артефактами: `behaviors.mcp.config-adapter` и `behaviors.harness-script`. При выпуске релиза (через тег `vX.Y.Z`) этот файл фиксируется в Git-теге репозитория движка.
2. Потребитель указывает `imports: [Vangiks/gh-aw-codex-subscription/engine/codex-subscription.md@vX.Y.Z]` в своём Markdown-workflow и выполняет `gh aw compile --strict` (для невыпущенных локальных правок поддерживается локальный vendoring через `.github/workflows/shared/codex-subscription.md`).
3. Компилятор `gh-aw` резолвит тег в неизменяемый SHA коммита, сохраняет копию в `.github/aw/imports/` и встраивает оба скрипта внутрь сгенерированного `.lock.yml`. Поэтому при переходе на новый тег релиза в проекте потребителя всегда требуется повторная компиляция, а на VM — пересборка образа на том же теге.
4. При необходимости ускорить холодный старт администратор передаёт проверенный `.lock.yml` в `pnpm run setup --cache`: SHA публичных Actions сохраняются в `/opt/action-archives` внутри образа, а образ AWF по digest скачивается заранее перед стартом `Runner.Listener`.

---

## 4. Топология контейнеров во время выполнения (Runtime)

В `docker-compose.yaml` описаны два сервиса, использующих один и тот же образ `gh-aw-codex-subscription:local` и общий именованный том `session`, но с разным профилем привилегий:

- **`codex`** — непривилегированный контейнер (`cap_drop: [ALL]`, `no-new-privileges: true`, `logging.driver: none`) для локальных команд `login`, `doctor` и `preview`.
- **`runner`** (профиль `actions`) — одноразовый контейнер GitHub Actions runner с `privileged: true`, изолированным пространством `cgroup: private` и анонимным томом `/var/lib/docker` для вложенного Docker-демона (**сокет хоста `/var/run/docker.sock` никогда не монтируется**).

Ниже показана полная архитектура работающего задания GitHub Actions при использовании всех возможностей движка (MCP-шлюз, AWF и `CODEX_SANDBOX: "read-only"`):

```mermaid
flowchart TB
  subgraph Host["Выделенная Linux VM (Хост)"]
    HostCLI["Хост CLI: pnpm start OWNER/REPO"]
    SessionVol[("Docker Volume session: /var/lib/gh-aw-codex (auth.json)")]

    subgraph RunnerContainer["Контейнер runner (privileged, cgroup: private, flock на session)"]
      Listener["Runner.Listener (одно задание JIT)"]
      DinD["Вложенный dockerd (/var/run/docker.sock и анонимный /var/lib/docker)"]
      Broker["Брокер песочницы src/sandbox.ts (/run/gh-aw-codex-exec/broker.sock)"]
      WorkDir["Каталог checkout (/home/runner/_work/REPO/REPO)"]

      subgraph NestedContainers["Контейнеры внутри вложенного dockerd"]
        subgraph MCPZone["Контур MCP-шлюза gh-aw"]
          Gateway["Шлюз gh-aw-mcpg (awmg-mcpg) — держит GITHUB_TOKEN и allowlists"]
          MCPServers["Контейнеры MCP-серверов (github, safeoutputs, пользовательские)"]
          Gateway --> MCPServers
        end

        subgraph AWFZone["Контейнер AWF Agent (gh-aw-firewall/agent)"]
          Firewall["Сетевой фильтр AWF (только chatgpt.com, auth.openai.com и awmg-mcpg)"]
          Harness["harness-script (src/engine.ts) и локальный мост 127.0.0.1:PORT"]
          CodexProc["/opt/codex/bin/codex exec --ephemeral (родитель и субагенты)"]
          Harness -->|"stdin: промпт"| CodexProc
        end

        subgraph ExecZone["Одноразовый контейнер codex-exec-ID (при CODEX_SANDBOX=read-only)"]
          ExecSrv["codex-exec-server (--network none, --read-only, --cap-drop ALL, без auth.json)"]
        end
      end
    end
  end

  subgraph External["Внешние сервисы"]
    GHActions["GitHub Actions Control Plane и отдельный job safe_outputs"]
    OpenAI["ChatGPT Backend (chatgpt.com, auth.openai.com)"]
  end

  HostCLI -->|"1. generate-jitconfig через gh api"| GHActions
  HostCLI -->|"2. JIT-конфиг в stdin"| Listener
  SessionVol ---|"проверка сессии под flock"| Listener
  SessionVol <-->|"bind-mount :rw (обновление auth.json)"| Harness

  Listener -->|"выполняет шаги job agent"| DinD
  DinD -.->|"запускает"| Gateway
  DinD -.->|"запускает"| Harness
  Broker -->|"docker run и docker rm -f"| DinD
  DinD -.->|"запускает"| ExecSrv

  CodexProc -->|"HTTPS через прокси AWF"| Firewall
  Firewall -->|"HTTPS"| OpenAI
  CodexProc -->|"HTTP MCP: http://awmg-mcpg/mcp/*"| Gateway
  CodexProc -->|"WS: CODEX_EXEC_SERVER_URL"| Harness
  Harness -->|"Unix-сокеты в /run/gh-aw-codex-exec:ro"| Broker
  Broker -->|"Unix-сокет exec.sock"| ExecSrv
  WorkDir -.->|"bind-mount :ro"| ExecSrv
  Listener -->|"артефакт safeoutputs.jsonl"| GHActions
```

---

## 5. Жизненный цикл выполнения задания (Sequence Diagram)

Пошаговое взаимодействие компонентов от запуска `pnpm start OWNER/REPO` до публикации результата:

```mermaid
sequenceDiagram
  autonumber
  participant Admin as Хост (cli.ts / runner.ts)
  participant GH as GitHub API и Actions
  participant Runner as Контейнер runner (entrypoint.sh)
  participant Broker as Брокер (sandbox.ts)
  participant AWF as Контейнер AWF (engine.ts + codex)
  participant Exec as Контейнер codex-exec-ID
  participant MCP as Шлюз awmg-mcpg
  participant ChatGPT as ChatGPT (chatgpt.com)

  Admin->>GH: Проверка приватности репозитория (repos/OWNER/REPO)
  Admin->>Runner: Проверка сессии (compose run codex status)
  Admin->>GH: POST generate-jitconfig (метки self-hosted, linux, codex-subscription)
  Admin->>Runner: Старт compose run --rm -T runner (JIT-конфиг через stdin)

  Runner->>Runner: Захват flock на /var/lib/gh-aw-codex, приватная cgroup, старт dockerd
  Runner->>Broker: Импорт codex-exec-sandbox:local и открытие broker.sock
  Runner->>Runner: Опциональный прогрев образа AWF из /opt/cache.json
  Runner->>GH: Runner.Listener ожидает и принимает одно задание (job agent)

  GH->>Runner: Шаги job agent: checkout (если включён), старт MCP-шлюза
  Runner->>MCP: Запуск awmg-mcpg и вызов mcp.config-adapter -> mcp-servers.json
  Runner->>AWF: Запуск контейнера AWF с harness-script (runWorkflow)

  AWF->>AWF: Валидация параметров, проверка codex login status, проверка checkout и симлинков
  AWF->>AWF: Создание временного taskHome со ссылкой на auth.json

  opt Включён CODEX_SANDBOX=read-only
    AWF->>Broker: Запрос песочницы read-only для workspace в broker.sock
    Broker->>Broker: Проверка пути workspace и отсутствия кредов в .git/config
    Broker->>Exec: docker run --network none --read-only (GITHUB_WORKSPACE:ro)
    Broker-->>AWF: Ответ ok и имя сессионного сокета s-ID.sock
    AWF->>AWF: Старт локального моста ws://127.0.0.1:PORT -> s-ID.sock
  end

  AWF->>ChatGPT: Запуск codex exec --ephemeral (запросы модели по сессии ChatGPT)
  loop Работа агента и нативных субагентов
    AWF->>MCP: Вызовы разрешённых MCP-инструментов и safeoutputs по HTTP
    opt Включён CODEX_SANDBOX=read-only
      AWF->>Exec: Команды чтения (rg, cat, find, git diff/log/show) через мост
    end
  end
  ChatGPT-->>AWF: Финальный ответ модели

  AWF->>Broker: Закрытие управляющего сокета в блоке finally
  Broker->>Exec: Немедленный docker rm -f codex-exec-ID и очистка сокетов
  AWF->>AWF: Удаление taskHome и временных каталогов

  Runner->>GH: Выгрузка safeoutputs.jsonl и завершение job agent
  Runner->>Runner: Выход из Runner.Listener, удаление контейнера runner и снятие flock
  GH->>GH: Отдельный job safe_outputs проверяет артефакт и публикует результат (например Issue)
```

---

## 6. Режимы доступа к файлам и устройство песочницы чтения

Движок поддерживает три уровня изоляции файловой системы для процесса `codex`:

### Режим 1. Полная изоляция от checkout (по умолчанию)

- `CODEX_WORKSPACE` не задан или равен `"false"`.
- Даже если в workflow был выполнен `actions/checkout`, движок запускает `codex` в **пустом временном каталоге** с параметром `project_doc_max_bytes=0` и отключённым `--disable shell_tool`.
- Модель взаимодействует с внешним миром только через промпт и внутренние HTTP-эндпоинты шлюза `gh-aw-mcpg` (например, GitHub MCP или `mcp/filesystem` поверх подготовленной копии файлов, как в [примере ревью](workflows/repository-review.md)).

### Режим 2. Native Workspace (`CODEX_WORKSPACE: "true"`)

- Предназначен для автоматического чтения корневого `AGENTS.override.md` / `AGENTS.md` и обнаружения `.agents/skills/` в доверенном репозитории.
- **Строгие предусловия (`workflowWorkspace` в [src/engine.ts](../src/engine.ts))**: запуск возможен только в приватном репозитории в двух доверенных режимах:
  - **Основная ветка** (`workflow_dispatch`, `push`, `schedule`, `GITHUB_REF == refs/heads/<default_branch>`, точное совпадение `git rev-parse HEAD` с `GITHUB_SHA`): `AGENTS.md`, `AGENTS.override.md`, `.agents` и `.codex` не должны иметь локальных изменений, неотслеживаемых файлов или символических ссылок.
  - **Внутренний PR в основную ветку без форков** (`pull_request`, `pull_request_review`, `pull_request_review_comment`, обязателен `checkout: { fetch-depth: 0 }`): корневые инструкции и `.agents/skills` извлекаются напрямую из Git-объектов доверенного базового коммита `base.sha` во временный каталог запуска (`project_doc_max_bytes=0`), поэтому изменения этих путей внутри ветки PR не влияют на агента. `pull_request_target` и PR из форков всегда отклоняются.
  При любом отклонении запуск прерывается **до** обращения к модели.
- Флаг `--trust` не выдаётся; локальный shell остаётся отключённым (`--disable shell_tool`). Файловый профиль `permissions.gateway.filesystem` разрешает чтение workspace, но явно блокирует каталог сессии (`"/var/lib/gh-aw-codex"="deny"`).
- **Обход ограничений вложенного `bubblewrap`**: перед привязкой `auth.json` движок выполняет пробный запуск `codex sandbox -P gateway ... -- /bin/true`. Если контейнерное окружение запрещает создание вложенных user namespaces (`bwrap: No permissions to create a new namespace`), движок не расширяет права доступа к диску, а отключает прямое сканирование проекта (`project_doc_max_bytes=0`) и создаёт симлинки только на уже проверенные корневые инструкции и `.agents/skills` во временные домашние каталоги запуска.

### Режим 3. Изолированное чтение файлов и Git (`CODEX_SANDBOX: "read-only"`)

Если агенту и субагентам нужны быстрые локальные команды чтения (`rg`, `cat`, `find`, `git status`, `git diff`, `git log`, `git show`), включается `CODEX_SANDBOX: "read-only"` (поверх `CODEX_WORKSPACE: "true"`) и в контейнер AWF монтируется `/run/gh-aw-codex-exec:/run/gh-aw-codex-exec:ro`.

Поскольку контейнер AWF не имеет доступа к `docker.sock` и видит каталог брокера только на чтение (`:ro`), а контейнер исполнения работает полностью без сети (`--network none`), вызовы команд проксируются через цепочку локальных сокетов:

```mermaid
flowchart LR
  subgraph AWF["Контейнер AWF (есть сеть к ChatGPT и auth.json, нет docker.sock)"]
    Codex["codex и субагенты (CODEX_EXEC_SERVER_URL)"]
    Bridge["TCP-мост в engine.ts (ws://127.0.0.1:PORT)"]
    Codex -->|"WebSocket"| Bridge
  end

  subgraph SharedRun["Общий каталог /run/gh-aw-codex-exec (:ro в AWF)"]
    BrokerSock(["broker.sock"])
    SessSock(["s-ID.sock"])
  end

  subgraph RunnerHost["Контейнер runner (вложенный dockerd)"]
    BrokerProc["Брокер src/sandbox.ts"]
  end

  subgraph InnerTmp["Каталог /tmp/codex-exec-inner-ID"]
    InnerSock(["exec.sock"])
  end

  subgraph SandboxCont["Контейнер codex-exec-ID (--network none, --read-only)"]
    NodeWrap["Node-обёртка (Unix -> TCP прокси)"]
    ExecServer["codex-exec-server (ws://127.0.0.1:PORT, GITHUB_WORKSPACE:ro)"]
    NodeWrap -->|"loopback"| ExecServer
  end

  Bridge -.->|"1. управляющий запрос workspace + read-only"| BrokerSock
  BrokerSock -.-> BrokerProc
  Bridge -->|"2. поток команд"| SessSock
  SessSock --> BrokerProc
  BrokerProc -->|"прокси"| InnerSock
  InnerSock --> NodeWrap
```

Почему эта схема безопасна:

1. **Изоляция секретов**: процесс `codex-exec-server` выполняется в отдельном контейнере без `auth.json`, без переменных окружения runner и без заголовков MCP-шлюза (`shell_environment_policy.inherit="none"`, задаётся только чистый `PATH`, `HOME=/tmp` и безопасные флаги Git с `core.hooksPath=/dev/null`).
2. **Защита от утечки Git-токенов и подмены инструкций в PR**: перед стартом контейнера `validateSandboxRequest` в [src/sandbox.ts](../src/sandbox.ts) проверяет, что `workspace` находится строго внутри `/home/runner/_work`, не содержит симлинков, не пересекается с `/var/lib/gh-aw-codex`, а в `.git/config` отсутствуют заголовки `extraheader` или `Authorization:`. Для внутренних PR брокер дополнительно маскирует в контейнере `AGENTS.md`, `AGENTS.override.md`, `.agents` и `.codex` ветки PR пустыми read-only точками монтирования.
3. **Гарантированная очистка**: жизненный цикл контейнера `codex-exec-<id>` привязан к открытому управляющему соединению с `broker.sock`. Как только `engine.ts` завершается (штатно, по ошибке или по тайм-ауту) и сокет закрывается, брокер немедленно выполняет `docker rm -f codex-exec-<id>`.

---

## 7. Сводная матрица границ доверия

| Компонент | Файловая система и секреты | Сеть | Привилегии | Назначение границы |
|---|---|---|---|---|
| **Хост (выделенная VM)** | Исходники движка, учётная запись `gh` администратора | Полная сеть хоста | Обычный пользователь + доступ к Docker хоста | Выпуск одноразового JIT-конфига; Docker-сокет хоста внутрь контейнеров **не** передаётся |
| **Контейнер `codex`** (`login`, `doctor`, `preview`) | Том `session` (`rw` под `flock`), при `preview` — только `src:ro` без checkout | Исходящий HTTPS к ChatGPT (порт `127.0.0.1:1455` только во время `login`) | `cap_drop: ALL`, `no-new-privileges`, `logging: none` | Безопасный вход и локальная проверка промптов без вложенного Docker и без секретов GitHub |
| **Контейнер `runner`** | Том `session` (`rw` под `flock`), анонимный `/var/lib/docker`, checkout задания | GitHub Actions, реестры образов | `privileged: true`, `cgroup: private`, одноразовый (`--rm`) | Исполнение одного доверенного job и изоляция вложенного `dockerd` от хостового демона |
| **Шлюз `gh-aw-mcpg`** | `GITHUB_MCP_SERVER_TOKEN`, разрешённые тома MCP-серверов (без тома `session`) | Внутренняя сеть контейнеров и внешние API разрешённых MCP | Стандартный контейнер внутри `runner` | Модель не видит `GITHUB_TOKEN`; шлюз сам проверяет список разрешённых инструментов |
| **Контейнер AWF (`engine.ts` + `codex`)** | `/opt/codex:ro`, `session:rw` (ссылка на `auth.json`), заголовки шлюза в `CODEX_GATEWAY_HEADER_*` | Только `chatgpt.com`, `auth.openai.com` и внутренний `awmg-mcpg` | Сетевой файрвол AWF; отключены плагины, hooks, `web_search` и локальный shell | Защита от произвольного сетевого egress и скрытие заголовков шлюза из `argv`, `config.toml` и промпта |
| **Контейнер `codex-exec-<id>`** | Только `/usr:ro`, `/opt/codex:ro`, `node24:ro`, проверенный `GITHUB_WORKSPACE:ro` и `tmpfs /tmp` (`noexec`) | **`--network none`** (сети нет полностью) | `--read-only`, `--cap-drop ALL`, `no-new-privileges`, `pids-limit 64`, `512m` | Выполнение `rg`, `cat`, `find`, `git` без малейшего доступа к `auth.json`, сети и секретам runner |
| **Job `safe_outputs`** (в GitHub Actions) | Читает артефакт `safeoutputs.jsonl` после завершения агента | GitHub API | Отдельный job с точечными правами записи (например `issues: write`) | Разделение привилегий: у job `agent` права только `contents: read`, запись в GitHub проходит через валидатор политик `gh-aw` |

---

## 8. Архитектура E2E-стенда (`pnpm e2e`)

Чтобы проверять локальные (в том числе незакоммиченные) изменения движка в реальных GitHub Actions без публикации релизов и без загрязнения истории основного репозитория, используется модуль [scripts/e2e.ts](../scripts/e2e.ts) и отдельный приватный стенд `OWNER/gh-aw-codex-subscription-e2e`.

```mermaid
flowchart LR
  LocalSrc["Локальные исходники src/engine.ts и src/cli.ts"] -->|"renderEngine в памяти"| TempGit["Временный Git-каталог (gh aw compile --strict)"]
  StandRepo[("Приватный стенд OWNER/gh-aw-codex-subscription-e2e")] -->|"GraphQL snapshot одного коммита"| TempGit
  TempGit -->|"GraphQL createCommitOnBranch (CAS expectedHeadOid)"| StandRepo
  StandRepo -->|"workflow_dispatch (codex-e2e-RUN_ID)"| RunQueue["Очередь GitHub Actions"]
  RunQueue -->|"ожидание точного SHA и метки"| JitRunner["Одноразовый runner с меткой codex-e2e-RUN_ID"]
  JitRunner -->|"выполнение сценария"| Artifacts["Артефакт agent (safeoutputs.jsonl и rpc-messages.jsonl)"]
  Artifacts -->|"pnpm e2e verify"| Check["Строгая сверка вызовов MCP и ответа"]
```

Ключевые механизмы E2E-контура:

- **Атомарная синхронизация без `git clone`**: `snapshot()` за один GraphQL-запрос читает неизменяемый срез `verify-*.md` и `actions-lock.json` из `main` стенда, компилирует их локально с текущим `renderEngine()` и обновляет стенд мутацией `createCommitOnBranch` с проверкой `expectedHeadOid` (защита от перезаписи параллельных правок).
- **Персональная метка запуска**: каждый тестовый workflow требует метку `codex-e2e-${{ github.run_id }}`. Локальный JIT-runner регистрируется ровно под этот `run_id` только после того, как задание с ожидаемым `head_sha` встало в очередь, поэтому чужие задания перехватить невозможно.
- **Объективная верификация**: успех определяется не по коду возврата job `agent`, а путём скачивания артефакта `agent` и проверки фактических JSON-RPC вызовов в `mcp-logs/rpc-messages.jsonl` и записи в `safeoutputs.jsonl` (а для сценария `issue` — созданной Issue в репозитории стенда).

---

## Связанные документы

- [Принятые архитектурные решения (ADR)](../adr/)
- [Установка, сборка образа и регистрация одноразового runner](installation.md)
- [Настройка workflow, Native Workspace, песочницы чтения и локальные проверки](configuration.md)
- [Пример workflow ревью репозитория с Safe Outputs](workflows/repository-review.md)
