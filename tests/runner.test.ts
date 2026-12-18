import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { parse } from "yaml";
import { cachePlan, matchesRunnerJob } from "../src/runner.ts";

test("only the runner gets privileges; neither service mounts the host socket", () => {
  const { codex, runner } = parse(readFileSync("docker-compose.yaml", "utf8")).services;
  assert.ok(!codex.privileged);
  assert.deepEqual(runner.profiles, ["actions"]);
  assert.equal(runner.cgroup, "private");
  assert.deepEqual(codex.volumes, ["session:/var/lib/gh-aw-codex"]);
  assert.deepEqual(runner.volumes, ["session:/var/lib/gh-aw-codex", "dind-cache:/var/lib/docker"]);
  for (const service of [codex, runner]) {
    assert.ok(!service.ports);
    assert.ok(service.volumes.every((v: string) => !v.includes("docker.sock")));
  }
});

test("cache accepts only pinned actions and a pinned AWF image", () => {
  const ref = `github/gh-aw-actions@${"a".repeat(40)}`;
  const agent = `ghcr.io/github/gh-aw-firewall/agent:0.29.23@sha256:${"b".repeat(64)}`;
  assert.deepEqual(cachePlan([ref.replace("@", "/setup@"), ref], [agent]), {
    actions: [ref],
    agent,
  });
  assert.throws(() => cachePlan(["actions/checkout@main"], [agent]), /pinned/);
  assert.throws(() => cachePlan([ref], ["agent:latest"]), /pinned/);
});

function cli(args: string[], overrides: NodeJS.ProcessEnv = {}) {
  const dir = mkdtempSync(join(tmpdir(), "launcher-test-"));
  try {
    const fake = (name: string, script: string) =>
      writeFileSync(join(dir, name), `#!/bin/sh\n${script}`, { mode: 0o700 });
    fake(
      "gh",
      `
      case "$4" in
        repos/test/target) echo "$VISIBILITY" ;;
        repos/test/target/actions/runs\\?status=in_progress*)
          if [ -n "$RUNS_JSON" ]; then printf '%s\\n' "$RUNS_JSON"; else echo '{"workflow_runs":[]}'; fi ;;
        repos/test/target/actions/runs\\?status=queued*) echo '{"workflow_runs":[]}' ;;
        repos/test/target/actions/runs/42/jobs*)
          if [ -n "$JOBS_JSON" ]; then printf '%s\\n' "$JOBS_JSON"; else echo '{"jobs":[]}'; fi ;;
        */actions/runners/generate-jitconfig) echo registration >&2; echo mock-configuration ;;
        *) exit 2 ;;
      esac`,
    );
    fake(
      "docker",
      `
      case "$*" in
        'compose run --rm -p 127.0.0.1:1455:1456 codex login-browser') echo browser ;;
        'compose run --rm codex login') echo device ;;
        'compose run --rm -T codex status') exit "$LOGIN" ;;
        'compose run --rm -T runner')
          read -r configuration
          test "$configuration" = mock-configuration || exit 3
          echo listening ;;
        *) exit 2 ;;
      esac`,
    );
    return spawnSync(process.execPath, ["src/cli.ts", ...args], {
      encoding: "utf8",
      timeout: 10000,
      env: { PATH: dir, HOME: dir, TMPDIR: dir, VISIBILITY: "private", LOGIN: "0", ...overrides },
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("browser and device login use different container commands", () => {
  assert.equal(cli(["login"]).stdout.trim(), "browser");
  assert.equal(cli(["login", "--device-auth"]).stdout.trim(), "device");
  assert.equal(cli(["login", "--unknown"]).status, 1);
});

test("JIT registration needs only a private repo and a valid login, not a workflow name", () => {
  const args = ["start", "test/target"];
  for (const options of [{ VISIBILITY: "public" }, { LOGIN: "1" }]) {
    const result = cli(args, options);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /registration/);
  }
  const result = cli(args);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), "listening");
  assert.doesNotMatch(result.stdout + result.stderr, /mock-configuration/);
  assert.equal(cli([...args, "unused"]).status, 1);
});

test("matchesRunnerJob matches only queued jobs carrying all required labels", () => {
  assert.equal(
    matchesRunnerJob({ status: "queued", labels: ["self-hosted", "linux", "codex-subscription"] }),
    true,
  );
  assert.equal(
    matchesRunnerJob(
      { status: "queued", labels: ["self-hosted", "linux", "custom-label"] },
      "custom-label",
    ),
    true,
  );
  for (const job of [
    { status: "in_progress", labels: ["self-hosted", "linux", "codex-subscription"] },
    { status: "queued", labels: ["ubuntu-latest"] },
    { status: "queued", labels: ["self-hosted", "codex-subscription"] },
    { status: "queued", labels: ["self-hosted", "linux", "other"] },
  ]) {
    assert.equal(matchesRunnerJob(job), false);
  }
});

test("watch starts an ephemeral runner only when a matching queued job is found", () => {
  const idle = cli(["watch", "test/target", "--once"]);
  assert.equal(idle.status, 0, idle.stderr);
  assert.doesNotMatch(idle.stderr, /registration/);
  assert.doesNotMatch(idle.stdout, /listening/);

  const active = cli(["watch", "test/target", "--once"], {
    RUNS_JSON: JSON.stringify({ workflow_runs: [{ id: 42 }] }),
    JOBS_JSON: JSON.stringify({
      jobs: [{ status: "queued", labels: ["self-hosted", "linux", "codex-subscription"] }],
    }),
  });
  assert.equal(active.status, 0, active.stderr);
  assert.match(active.stderr, /registration/);
  assert.match(active.stdout, /listening/);
  assert.doesNotMatch(active.stdout + active.stderr, /mock-configuration/);

  assert.equal(cli(["watch", "test/target", "--once"], { VISIBILITY: "public" }).status, 1);
  assert.equal(cli(["watch", "test/target", "--interval", "1", "--once"]).status, 1);
  assert.equal(cli(["watch"]).status, 1);
});
