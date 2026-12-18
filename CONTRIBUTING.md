# Contributing

Thank you for your interest in `gh-aw-codex-subscription`. Before opening a Pull Request,
please review [AGENTS.md](AGENTS.md), the architecture overview in
[docs/architecture.md](docs/architecture.md), and the architectural decision records in
[adr/](adr/).

## Project Boundaries

Keep the engine generic and minimal:

- do not add logic specific to any consumer project, a custom subagent orchestrator,
  or a skill parser;
- use only built-in Node.js modules (`node:*`) in [src/engine.ts](src/engine.ts);
- never edit [engine/codex-subscription.md](engine/codex-subscription.md) manually —
  regenerate it with `pnpm run build` and commit it alongside source changes.

## Language Conventions

- Keep root repository files (`README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `SECURITY.md`,
  `CODE_OF_CONDUCT.md`), GitHub templates, code comments, commit messages, and PR titles
  in **English**.
- Keep detailed user guides in `docs/` and decision records in `adr/` in **Russian**.

## Local Setup

You need Node.js 24 LTS (minimum 22.18), `pnpm` 9.14.4, and Git. The easiest way to
install all linters and hooks is via [mise](https://mise.jdx.dev/):

```bash
mise install
mise exec -- hk install
pnpm install --frozen-lockfile
```

Offline unit tests do not require Docker, a ChatGPT subscription, or model calls.
Compiling workflow examples (`pnpm run check:workflow`) requires `gh` with the `gh-aw`
v1.4.8 extension; container sandbox tests (`pnpm run check:workspace`) require Docker
Engine and Compose v2 on Linux x86_64.

## Pre-PR Verification

Commit messages and Pull Request titles must follow
[Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`,
`refactor:`, `ci:`, `chore:`, `test:`).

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

If you modified `src/engine.ts` or `src/cli.ts`, make sure the regenerated
[engine/codex-subscription.md](engine/codex-subscription.md) is up to date and committed
(`pnpm run build && git diff --exit-code -- engine/`).

## Live E2E Verification

External Pull Requests are validated in GitHub Actions using offline unit tests,
workflow compilation, and the mock-model workspace container sandbox (no ChatGPT session
is exposed in CI). Live integration tests against a real subscription are run separately
by the maintainer on a private E2E repository (see
[ADR-0006](adr/0006-external-private-e2e-stand.md)).

## Security

Never include secrets, `auth.json`, raw logs, or vulnerability reports in Issues or Pull
Requests — see [SECURITY.md](SECURITY.md).
