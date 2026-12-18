---
name: Codex subscription smoke test
on:
  workflow_dispatch:
  report-blocked-version: false
if: github.event.repository.private == true && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
runs-on: [self-hosted, linux, codex-subscription]
permissions:
  contents: read
concurrency:
  group: codex-subscription
  cancel-in-progress: false
timeout-minutes: 5
checkout: false
safe-outputs:
  report-issues: false
  threat-detection: false
  create-issue: false
  report-missing-tool: false
  report-missing-data: false
  report-incomplete: false
  noop:
    max: 1
    report-as-issue: false
imports:
  - shared/codex-subscription.md
engine:
  id: codex-subscription
  env:
    CODEX_SUBSCRIPTION_EXPECT: CODEX_SUBSCRIPTION_OK
sandbox:
  agent:
    mounts:
      - /var/lib/gh-aw-codex:/var/lib/gh-aw-codex:rw
network:
  allowed:
    - chatgpt.com
    - auth.openai.com
---

Reply with exactly CODEX_SUBSCRIPTION_OK and nothing else. Do not use any tools.
