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
  listen)
    check_login </dev/null
    # One filesystem for the runner and daemon: AWF bind mounts must resolve
    # to the same /tmp, tools, workspace and Codex session paths.
    sudo -n dockerd --host=unix:///var/run/docker.sock </dev/null &
    daemon=$!
    for _ in {1..60}; do
      docker info >/dev/null 2>&1 && break
      kill -0 "$daemon"
      sleep 1
    done
    docker info >/dev/null
    IFS= read -r config
    [[ -n "$config" ]] || exit 1
    unset ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT
    export ACTIONS_RUNNER_INPUT_JITCONFIG="$config"
    exec ./bin/Runner.Listener run </dev/null
    ;;
  *)
    echo "Expected login, login-browser, status, smoke, check or listen" >&2
    exit 2
    ;;
esac
