#!/usr/bin/env bash
set -euo pipefail

home=/var/lib/gh-aw-codex
exec 9<"$home"
flock -n 9 || { echo "Codex session is already in use" >&2; exit 1; }

check_login() {
  local status
  if ! status=$(CODEX_HOME="$home" codex -c 'cli_auth_credentials_store="file"' login status 2>&1) ||
     [[ "$status" != "Logged in using ChatGPT" ]]; then
    echo "ChatGPT login required: bash local.sh login" >&2
    exit 1
  fi
  echo "$status"
}

case "${1:-}" in
  login)
    CODEX_HOME="$home" codex -c 'cli_auth_credentials_store="file"' login --device-auth
    ;;
  login-browser)
    # Docker forwards to the container interface, but Codex listens only on
    # container loopback. Relay the callback without parsing or logging it.
    CODEX_HOME="$home" node -e '
      const net = require("node:net");
      const { spawn } = require("node:child_process");
      net.createServer(browser => {
        const codex = net.connect(1455, "127.0.0.1");
        browser.on("error", () => codex.destroy());
        codex.on("error", () => browser.destroy());
        browser.pipe(codex).pipe(browser);
      }).listen(1456, "0.0.0.0", () => {
        const login = spawn("codex", ["-c", "cli_auth_credentials_store=\"file\"", "login"],
                            { stdio: "inherit" });
        login.on("exit", code => process.exit(code ?? 1));
      });
    '
    ;;
  status)
    check_login
    ;;
  smoke)
    python3 /opt/probe/smoke.py
    ;;
  check)
    ./bin/Runner.Listener --version
    dockerd --version
    docker compose version
    gh --version
    codex --version
    node --version
    python3 -c 'import yaml'
    test -w "$home"
    ;;
  listen|check-docker)
    if [[ "$1" == listen ]]; then check_login </dev/null; fi
    # As in Moby's hack/dind, keep the cgroup v2 parent free of processes
    # before delegating resource controllers to AWF's nested containers.
    # Compose gives this runner its own private cgroup namespace.
    if [[ -f /sys/fs/cgroup/cgroup.controllers ]]; then
      sudo -n bash -eu -c '
        grep -qx "0::/" /proc/self/cgroup || { echo "Private cgroup namespace required" >&2; exit 1; }
        cd /sys/fs/cgroup
        mkdir -p init
        mapfile -t pids < cgroup.procs
        for pid in "${pids[@]}"; do
          echo "$pid" > init/cgroup.procs || ! kill -0 "$pid" 2>/dev/null
        done
        read -ra controllers < cgroup.controllers
        printf "+%s " "${controllers[@]}" > cgroup.subtree_control
      ' </dev/null
    fi
    # One filesystem for the runner and daemon: AWF bind mounts must resolve
    # to the same /tmp, tools, workspace and Codex session paths.
    # Concurrent AWF pulls share layers. The classic image store retries
    # interrupted layer downloads instead of locking containerd snapshots.
    sudo -n dockerd --host=unix:///var/run/docker.sock \
      --feature containerd-snapshotter=false --max-download-attempts=8 \
      --log-level=warn </dev/null &
    daemon=$!
    for _ in {1..60}; do
      docker info >/dev/null 2>&1 && break
      kill -0 "$daemon"
      sleep 1
    done
    docker info >/dev/null
    if [[ "$1" == check-docker ]]; then
      # Use only the runner's own binaries, without pulling a test image.
      tar -C / -chf - bin/true lib/x86_64-linux-gnu/libc.so.6 lib64/ld-linux-x86-64.so.2 \
        | docker import - runner-check >/dev/null
      docker run --rm --network none --memory 128m --pids-limit 32 runner-check /bin/true
      exit
    fi
    IFS= read -r config
    [[ -n "$config" ]] || exit 1
    # gh-aw caps each parallel pull at five minutes. Warm the largest image
    # separately on slow links; the job still verifies its own pinned digest.
    agent=$(sed -n 's/^# gh-aw-manifest: //p' /opt/cache/subscription-smoke.lock.yml |
      jq -er '.containers[].pinned_image | select(startswith("ghcr.io/github/gh-aw-firewall/agent:"))')
    echo "Preparing AWF agent before accepting a job..."
    timeout 20m docker pull --quiet "$agent"
    unset ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT
    export ACTIONS_RUNNER_INPUT_JITCONFIG="$config"
    exec ./bin/Runner.Listener run </dev/null
    ;;
  *)
    echo "Expected login, login-browser, status, smoke, check, check-docker or listen" >&2
    exit 2
    ;;
esac
