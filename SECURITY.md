# Security Policy

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub Issues or Pull Requests.

Use **GitHub Private Vulnerability Reporting** via the
**Security → Advisories → Report a vulnerability** tab in this repository.

When reporting an issue, please include:

- a clear description of the vulnerability and reproduction steps;
- the engine version (release tag or commit SHA) and active modes (`CODEX_WORKSPACE`,
  `CODEX_SANDBOX`, workflow configuration);
- the expected impact on the project's trust boundaries.

## Supported Versions

Security fixes are released for the latest release and the `main` branch.

## Threat Model and Scope

This project is designed **exclusively for trusted private repositories** running on a
dedicated Linux VM. See [docs/architecture.md](docs/architecture.md) and
[docs/configuration.md](docs/configuration.md#граница-доверия) for the full trust-boundary
matrix (in Russian).

**In scope:**

- isolating ChatGPT session credentials (`auth.json`), MCP gateway headers, and Git
  credentials from the model and from the `codex-exec-server` container;
- workspace checkout integrity checks, symlink rejection, and trusted `base.sha`
  instruction loading for internal private PRs;
- failing closed on public repositories, fork pull requests, and `pull_request_target`.

**Out of scope:**

- attaching a self-hosted runner to public repositories or running on untrusted fork PRs;
- arbitrary GitHub Actions steps or third-party MCP servers added by the workflow author;
- sharing the runner host or `session` volume with untrusted users or projects (the
  ephemeral `runner` container uses `privileged: true` for nested Docker).
