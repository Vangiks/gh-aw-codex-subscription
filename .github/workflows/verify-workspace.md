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
Spawn exactly two independent native subagents, one per skill: fixture-east
and fixture-west. In each child message explicitly invoke its skill by
prefixing the skill name with a dollar sign without a space. Ask the child
to return only its marker from the injected skill body, without using any
tools, including Safe Outputs. Wait for both results.

Only the parent calls safeoutputs noop exactly once with the three markers
joined by colons, in root:east:west order, with no spaces or other text.
Print the same result and both child names in the final answer.
If any marker or delegation is missing, report the failure instead of
guessing. Never run shell commands, read files manually or access other tools.
