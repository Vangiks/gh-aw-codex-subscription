#!/usr/bin/env bash
set -euo pipefail

exec 9</var/lib/gh-aw-codex
flock -n 9 || { echo "Codex session is already in use" >&2; exit 1; }
case "${1:-}" in
  login|login-browser|status|preview)
    exec node /opt/subscription/src/auth.ts "$1"
    ;;
  check)
    unset ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT
    ./bin/Runner.Listener --version
    dockerd --version
    docker compose version
    gh --version
    codex --version
    rg --version
    test -x /opt/codex/bin/codex-code-mode-host
    test -x /opt/codex/bin/codex-exec-server
    node --version
    test -w /var/lib/gh-aw-codex
    exit
    ;;
  listen) node /opt/subscription/src/auth.ts status </dev/null ;;
  check-docker) ;;
  *) echo "Unknown container command" >&2; exit 2 ;;
esac

# As in Moby's hack/dind, delegate resource controllers to AWF containers.
# Never move processes in the host cgroup namespace.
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

# AWF needs a daemon sharing the runner filesystem. The classic store avoids
# containerd snapshot locks on concurrent, interrupted layer downloads.
sudo -n rm -f /var/run/docker.pid /var/run/docker/containerd/containerd.pid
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
# Keep pulled image layers in dind-cache across runs, but wipe all leftover
# runtime state (containers, volumes, networks, build cache) from prior runs.
mapfile -t stale_containers < <(docker ps -aq)
if (( ${#stale_containers[@]} > 0 )); then
  docker rm -f "${stale_containers[@]}" >/dev/null 2>&1 || true
fi
docker volume prune -f --all >/dev/null 2>&1 || true
docker network prune -f >/dev/null 2>&1 || true
docker builder prune -af >/dev/null 2>&1 || true
if [[ "$1" == check-docker ]]; then
  tar -C / -chf - bin/true lib/x86_64-linux-gnu/libc.so.6 lib64/ld-linux-x86-64.so.2 \
    | docker import - runner-check >/dev/null
  docker run --rm --network none --memory 128m --pids-limit 32 runner-check /bin/true
  exit
fi

sudo -n install -d -m 755 -o runner -g runner /run/gh-aw-codex-exec
mkdir -p /home/runner/_work
node /opt/subscription/src/sandbox.ts /home/runner/_work </dev/null &
broker=$!
for _ in {1..50}; do
  [[ -S /run/gh-aw-codex-exec/broker.sock ]] && break
  kill -0 "$broker"
  sleep 0.1
done
[[ -S /run/gh-aw-codex-exec/broker.sock ]]

IFS= read -r config
[[ -n "$config" ]] || exit 1
# gh-aw limits its parallel pulls to five minutes. Warm the largest image first.
if agent=$(jq -er '.agent // empty' /opt/cache.json); then
  echo "Preparing AWF agent before accepting a job..."
  timeout 20m docker pull --quiet "$agent"
fi
unset ACTIONS_RUNNER_PRINT_LOG_TO_STDOUT
export ACTIONS_RUNNER_INPUT_JITCONFIG="$config"
exec ./bin/Runner.Listener run </dev/null
