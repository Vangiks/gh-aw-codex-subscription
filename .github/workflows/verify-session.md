---
name: Verify Codex session
on:
  workflow_dispatch:
  report-blocked-version: false
if: github.event.repository.private == true && github.ref == 'refs/heads/main' && github.actor == 'Vangiks'
runs-on: [self-hosted, linux, codex-subscription]
permissions:
  contents: read
checkout: false
timeout-minutes: 10
imports:
  - shared/codex-subscription.md
engine: codex-subscription
tools:
  github: false
  cli-proxy: false
safe-outputs:
  threat-detection: false
  report-issues: false
  create-issue: false
  report-missing-tool: false
  report-missing-data: false
  report-incomplete: false
  noop:
    max: 1
    report-as-issue: false
sandbox:
  agent:
    mounts:
      - /opt/codex:/opt/codex:ro
      - /var/lib/gh-aw-codex:/var/lib/gh-aw-codex:rw
network:
  allowed: [chatgpt.com, auth.openai.com]
---

Call the native MCP tool safeoutputs.noop once with message
`CODEX_SUBSCRIPTION_OK`. After it succeeds, print exactly `CODEX_SUBSCRIPTION_OK`.
No shell, files, repository access or other actions are needed.
