#!/usr/bin/env bash
# Only this host-side script has access to the user's GitHub CLI credentials.
set -euo pipefail
cd "$(dirname "$0")"

case "${1:-}" in
  build)
    docker compose build codex
    docker compose run --rm codex check
    ;;
  login)
    case "${2:-}" in
      --browser)
        docker compose run --rm -p 127.0.0.1:1455:1456 codex login-browser
        ;;
      ""|--device-auth)
        docker compose run --rm codex login
        ;;
      *)
        echo "Usage: bash local.sh login [--browser|--device-auth]" >&2
        exit 2
        ;;
    esac
    ;;
  status|smoke)
    docker compose run --rm codex "$1"
    ;;
  start)
    repo="${2:-Vangiks/gh-aw-codex-subscription}"
    [[ "$repo" =~ ^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$ ]] || {
      echo "Expected OWNER/REPO" >&2
      exit 2
    }
    api() { gh api --hostname github.com "repos/$repo$1" "${@:2}"; }
    [[ "$(api '' --jq .visibility)" == private ]] || {
      echo "Refusing to register outside a private repository" >&2
      exit 1
    }
    [[ "$(api /actions/workflows/subscription-smoke.lock.yml --jq .state)" == active ]] || {
      echo "Publish and enable the smoke workflow first" >&2
      exit 1
    }
    docker compose run --rm -T codex status
    # GitHub assigns this runner a single job. Never pass a PAT or the JIT
    # configuration via Compose environment, command arguments or a file.
    config=$(api /actions/runners/generate-jitconfig -X POST \
      -f name=codex-subscription-local -F runner_group_id=1 \
      -f 'labels[]=self-hosted' -f 'labels[]=linux' -f 'labels[]=codex-subscription' \
      --jq '.encoded_jit_config // empty')
    [[ -n "$config" ]] || { echo "Missing runner configuration" >&2; exit 1; }
    printf '%s\n' "$config" | docker compose run --rm -T runner
    ;;
  *)
    echo "Usage: bash local.sh {build|login [--browser|--device-auth]|status|smoke|start [OWNER/REPO]}" >&2
    exit 2
    ;;
esac
