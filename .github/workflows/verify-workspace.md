---
name: Verify native workspace
on:
  workflow_dispatch:
  report-blocked-version: false
if: github.event.repository.private == true && github.ref == 'refs/heads/main' && github.actor == 'Vangiks'
runs-on: [self-hosted, linux, codex-subscription]
permissions:
  contents: read
timeout-minutes: 12
imports:
  - shared/codex-subscription.md
engine:
  id: codex-subscription
  env:
    CODEX_WORKSPACE: "true"
    CODEX_REASONING_EFFORT: low
    CODEX_AGENTS_ENABLED: "true"
    CODEX_AGENT_CONCURRENCY: "2"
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

Test automatic project instructions and native Codex skill expansion.
Take the root marker from your already loaded AGENTS.md instructions.
Use $fixture-east and $fixture-west as two independent tasks. Their
instructions apply only to the assigned child, not the coordinating parent.
Spawn exactly two native subagents with fresh context. Pass each one its
own expanded skill instructions verbatim in its message, not just the
skill name. Ask it to return its marker. Wait for both child responses.

Only the parent calls safeoutputs noop exactly once with the three markers
joined by colons, in root:east:west order, with no spaces or other text.
Print the same result and both child names in the final answer.
If any marker or delegation is missing, report the failure instead of
guessing. Never run shell commands, read files manually or access other tools.
