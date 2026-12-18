# gh-aw-codex-subscription

[![Release](https://img.shields.io/github/v/release/Vangiks/gh-aw-codex-subscription)](https://github.com/Vangiks/gh-aw-codex-subscription/releases)
[![License: MIT](https://img.shields.io/github/license/Vangiks/gh-aw-codex-subscription)](LICENSE)
[![Build](https://github.com/Vangiks/gh-aw-codex-subscription/actions/workflows/build.yml/badge.svg)](https://github.com/Vangiks/gh-aw-codex-subscription/actions/workflows/build.yml)
[![Tests](https://github.com/Vangiks/gh-aw-codex-subscription/actions/workflows/tests.yml/badge.svg)](https://github.com/Vangiks/gh-aw-codex-subscription/actions/workflows/tests.yml)
[![Security](https://github.com/Vangiks/gh-aw-codex-subscription/actions/workflows/security.yml/badge.svg)](https://github.com/Vangiks/gh-aw-codex-subscription/actions/workflows/security.yml)

Unofficial, independent custom engine and ephemeral self-hosted JIT runner for
[GitHub Agentic Workflows (`gh-aw`)](https://github.github.com/gh-aw/).
Runs Codex CLI using a dedicated ChatGPT session, without OpenAI API keys.

> **Disclaimer:** This project is not affiliated with or endorsed by OpenAI or GitHub.
> Users are responsible for complying with their ChatGPT subscription terms and
> OpenAI's [CI/CD authentication guidance](https://learn.chatgpt.com/docs/auth/ci-cd-auth).
> Designed strictly for **trusted private repositories** — never for public runners or fork PRs.

The task prompt, tools, and Safe Outputs are defined in the consumer's Markdown workflow.
The engine passes the prompt to `codex exec --ephemeral` and connects allowed MCP servers
exclusively through the `gh-aw` HTTP gateway. On trusted default-branch runs (or internal
private PRs targeting the default branch), you can opt in to
[native `AGENTS.md` and project skills discovery](docs/configuration.md#native-workspace)
and isolated read-only file/Git execution via `codex-exec-server`. Subagent delegation is
handled natively by Codex.

## Usage in GitHub Actions

Import the distributable engine file pinned to a release tag
(`Vangiks/gh-aw-codex-subscription/engine/codex-subscription.md@v0.1.0`) <!-- x-release-please-version -->
and configure `engine: { id: codex-subscription }` along with the
[runner and sandbox settings](docs/configuration.md):

```yaml
imports:
  - Vangiks/gh-aw-codex-subscription/engine/codex-subscription.md@v0.1.0 # x-release-please-version
engine:
  id: codex-subscription
```

Then compile the workflow in your private consumer repository with `gh aw compile --strict`.

## Local Setup and Preview

Requires Docker Engine with Compose v2 on Linux x86_64. Compiling workflows also requires
Git and `gh` with the `gh-aw` v1.4.8 extension.

```bash
pnpm install --frozen-lockfile
pnpm run setup
pnpm run login            # skip if a session already exists
pnpm run doctor           # verify Docker, gh, and login without calling a model
pnpm run doctor --live    # run one minimal live prompt check
```

`pnpm preview path/to/workflow.md` sends only the workflow prompt (use `--stdin` to append
extra input). Preview mode does not attach MCP servers, mount a checkout, or publish outputs.
To run one job for a private repository, execute `pnpm start OWNER/REPO`, or keep an
on-demand watcher running with `pnpm watch OWNER/REPO`.

## Development

Requires Node.js 24 LTS (minimum 22.18) and pnpm 9.14.4. Offline unit tests do not require
Docker, authentication, or model calls.

```bash
pnpm install --frozen-lockfile
pnpm run build
pnpm run check:project
```

The engine source is [src/engine.ts](src/engine.ts). `pnpm run build` generates the single
portable [engine/codex-subscription.md](engine/codex-subscription.md) file. Do not edit the
generated Markdown manually — always run `pnpm run build` before tests and commit both files
together.

Live integration checks for uncommitted changes use a separate private test repository via
`pnpm e2e test workspace`. That command updates **only the private E2E stand** and consumes
subscription quota. See [AGENTS.md](AGENTS.md#live-checks-on-request-only) for details.

## Documentation

Detailed guides and ADRs are maintained in Russian:

- [Engine, container runtime, and sandbox architecture (Russian)](docs/architecture.md)
- [Installation, image build, and ephemeral runner setup (Russian)](docs/installation.md)
- [Configuration, Native Workspace, read-only sandbox, and trust boundaries (Russian)](docs/configuration.md)
- [Example repository review workflow with Safe Outputs](docs/workflows/repository-review.md)
- [Architectural Decision Records (Russian)](adr/)

## Community and Governance

- [Contributing Guide](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [MIT License](LICENSE)
