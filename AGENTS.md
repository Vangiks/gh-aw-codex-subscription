# Developing gh-aw-codex-subscription

## Project Overview

`gh-aw-codex-subscription` is a generic custom engine and ephemeral self-hosted JIT
runner for GitHub Agentic Workflows (`gh-aw`) that runs Codex CLI using a persistent
ChatGPT session without OpenAI API keys.

These instructions apply to developing **the engine repository itself**, not consumer
workflows. Keep detailed documentation in `docs/` and `adr/` in Russian; keep root
repository files (`README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`,
`CODE_OF_CONDUCT.md`), GitHub templates, code comments, commit messages, and PR titles
in English. Format commit messages and PR titles using Conventional Commits
(`pnpm run lint:commits`). Run commands from the repository root. Check `git status -sb`
before making changes, and check `git remote -v` and staged diffs before publishing. Do
not push directly to `main` without explicit approval.

## Where to Look Before Making Changes

Architecture, security rationale, and operational guides live outside this file. Read
the relevant ADRs and docs before editing:

| Area | Document |
|---|---|
| File map, container topology, sockets, and data flows | [docs/architecture.md](docs/architecture.md) |
| Single-file CommonJS engine without a custom orchestrator | [ADR-0001](adr/0001-single-file-engine-without-orchestrator.md) |
| Ephemeral DinD JIT runner and ChatGPT session volume lock | [ADR-0002](adr/0002-ephemeral-dind-runner-and-session-lock.md) |
| Gateway-only MCP tools and Safe Outputs publication | [ADR-0003](adr/0003-gateway-only-mcp-and-safe-outputs.md) |
| `CODEX_WORKSPACE` verification, PR `base.sha`, and `bubblewrap` fallback | [ADR-0004](adr/0004-trusted-workspace-and-pr-base-instructions.md) |
| Isolated read-only file/Git execution broker (`CODEX_SANDBOX: "read-only"`) | [ADR-0005](adr/0005-isolated-readonly-exec-sandbox-broker.md) |
| External private E2E stand and artifact-based verification | [ADR-0006](adr/0006-external-private-e2e-stand.md) |
| Installation, image build, login, and consumer onboarding | [docs/installation.md](docs/installation.md) |
| `engine.env` options, modes, and compilable examples | [docs/configuration.md](docs/configuration.md) |

## Development and Security Invariants

- Do not add logic specific to any consumer project, a custom subagent orchestrator,
  or a skill parser.
- Use only built-in `node:*` modules in `src/engine.ts`. Never edit
  `engine/codex-subscription.md` by hand: after editing the engine or `src/cli.ts`,
  run `pnpm run build` **before tests** and commit the regenerated file together.
- Keep only engine CI and release workflows in `.github/workflows/`; test skills and
  live integration workflows belong in `Vangiks/gh-aw-codex-subscription-e2e`.
- Keep workflow examples in `docs/configuration.md` compilable: `tests/workflow.ts`
  extracts and validates them with `gh aw compile --strict`.
- Never read or log `auth.json`, JIT configs, MCP gateway headers, or tokens; never
  ask the user for a one-time login code or session file; never commit `.build`,
  `.env`, or `~/.codex`.
- Never run `docker compose down -v` or `docker compose up`; never bypass workspace
  or sandbox checks via `--trust`, a local shell inside the session container, hooks,
  or plugins.
- When upgrading Codex CLI, update versions and SHA-256 checksums consistently and
  re-verify browser login, the `bubblewrap` fallback, and `$skill` propagation in
  `multi_agent_v1` / `multi_agent_v2`.

## First-Time Setup

Node.js 24 LTS (minimum 22.18), pnpm 9.14.4, and Git. Integration checks additionally
require `gh`, `gh-aw` v1.4.8, and Docker Engine with Compose v2 on Linux x86_64.

```bash
mise install               # or install Node.js 24 + corepack enable pnpm manually
mise exec -- hk install    # install local pre-commit, commit-msg, and pre-push hooks
pnpm install --frozen-lockfile
gh auth status --active --hostname github.com
gh aw version              # if missing: gh extension install github/gh-aw --pin v1.4.8
pnpm run setup             # build the engine and local Docker image
pnpm run doctor            # check Docker, gh, and ChatGPT login without model calls
```

Local unit tests do not require authentication. If no session exists, the user runs
`pnpm run login` (or `pnpm run login --device-auth` on a VPS) themselves and re-runs
`pnpm run doctor`.

## Development and Verification Commands

| Command | Purpose |
|---|---|
| `pnpm run build` | Generate `engine/codex-subscription.md` from source |
| `pnpm run format` | Format files with `oxfmt` |
| `pnpm run check:project` | Run `format:check`, `lint`, `typecheck`, `build`, and unit tests (`pnpm test`) |
| `pnpm run check` | Run `check:project` plus `lint:commits` on the latest commit |
| `pnpm run check:workflow` | Compile examples from `docs/configuration.md` with `gh aw compile --strict` |
| `pnpm run check:workspace` | Run real Codex CLI in Docker against a local mock model (requires `setup`) |
| `pnpm run setup` | Rebuild the Docker image after `Dockerfile`, `entrypoint.sh`, container, or CLI edits |
| `mise run agents` | Validate agent instruction files (`agnix --strict`) |
| `mise run markdown` | Lint Markdown files (`rumdl`) |
| `mise run shell` | Lint `entrypoint.sh` (`shellcheck`) |
| `mise run docker` | Lint `Dockerfile` (`hadolint`) and validate `docker-compose.yaml` |
| `mise run actions-security` | Lint `.github/workflows/*.yml` (`gh aw lint --shellcheck`) |
| `mise run secrets` | Scan the working tree for secrets (`betterleaks`) |
| `mise run vulnerabilities` | Audit dependencies in `pnpm-lock.yaml` (`osv-scanner`) |

Standard pre-commit verification set:

```bash
pnpm run check:project
pnpm run check:workflow
mise run agents && mise run markdown && mise run shell && mise run docker
mise run actions-security && mise run secrets && mise run vulnerabilities
git diff --check
git status -sb
```

- For changes affecting workspace discovery, authentication, skills, or delegation,
  also run `pnpm run check:workspace` (offline, without mounting the session volume).
- After staging a commit, verify `git diff --cached --check`, `git diff --cached --stat`,
  and in a clean checkout after building, `git diff --exit-code -- engine/`.
- To diagnose nested Docker on a dedicated VM only:
  `docker compose run --rm -T runner check-docker`.

## Live Checks: On Request Only

Live model calls consume subscription quota. For a minimal login check, use
`pnpm run doctor --live`. `pnpm preview docs/workflows/repository-review.md` (with
`--stdin` for input data) sends only the prompt without checkout, AWF, MCP, or Safe
Outputs; never pass secrets to it.

### Private E2E Stand for Local Changes

```bash
pnpm e2e init Vangiks/gh-aw-codex-subscription-e2e  # once; writes .build/e2e.json
pnpm e2e test workspace                             # build local changes, sync stand, and run
```

`sync` and `test` build from **current local sources (including uncommitted changes)**
and may commit to `main` of the E2E stand — never run them on unverified code and never
edit `.lock.yml` files by hand.

| Command | When to use |
|---|---|
| `pnpm e2e sync` | Build and update the stand without invoking a model |
| `pnpm e2e run workspace` | Re-run an already synced scenario without syncing |
| `pnpm e2e verify RUN_ID` | Verify artifacts from a completed run without calling a model |
| `pnpm e2e test session` | Verify subscription login and a single `noop` |
| `pnpm e2e test workspace` | Verify root instructions, two skills, and subagent delegation |
| `pnpm e2e test sandbox` | Verify read-only file (`rg`, `cat`, `find`) and Git commands in `codex-exec-server` |
| `pnpm e2e test github-mcp` | Verify reading the fixture file via GitHub MCP |
| `pnpm e2e test delegation` | Verify two fixture reads and merged output |
| `pnpm e2e test --all` | Run all five non-issue scenarios sequentially |
| `pnpm e2e test issue` | Create a real Issue on the stand (requires explicit permission) |

`run` and `test` launch an ephemeral runner automatically. Never run `pnpm start` or a
second E2E test concurrently against the same `session` volume. On failure, do not retry
blindly — collect diagnostics first:

```bash
repo=Vangiks/gh-aw-codex-subscription-e2e
gh run list -R "$repo" -L 5
gh run view RUN_ID -R "$repo" --json status,conclusion,headSha,jobs
pnpm e2e verify RUN_ID
gh api "repos/$repo/actions/runners" --jq '.runners[] | [.name,.status,.busy]'
```

Always verify the exact commit SHA, workflow conclusion, `safeoutputs.jsonl`, and actual
tool calls in `rpc-messages.jsonl` (under `mcp-logs` in the `agent` artifact): a green
`agent` job or model text alone does not prove success. Never publish raw logs or
artifacts; keep offline checks, live runs, and unverified assumptions clearly separated
in reports.

Connecting and running against a regular consumer repository (only when explicitly
agreed) is documented in [docs/installation.md](docs/installation.md).
