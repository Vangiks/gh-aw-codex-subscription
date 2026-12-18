---
name: Verify Codex Safe Outputs issue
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
  report-missing-tool: false
  report-missing-data: false
  report-incomplete: false
  create-issue:
    title-prefix: "[Integration test] "
    deduplicate-by-title: true
    expires: false
    max: 1
sandbox:
  agent:
    mounts:
      - /opt/codex:/opt/codex:ro
      - /var/lib/gh-aw-codex:/var/lib/gh-aw-codex:rw
network:
  allowed: [chatgpt.com, auth.openai.com]
---

Use the native safeoutputs MCP tool create_issue once for this repository.
Use exactly the title "Codex subscription via gh-aw Safe Outputs" without any prefix.
The exact body must be: "End-to-end integration test of Codex CLI with ChatGPT login,
the gh-aw MCP Gateway and Safe Outputs. No product defect or action required."
No other fields, mentions, attachments, links, or actions. Print the title after
the tool succeeds. Do not retry if the submission status is ambiguous.
