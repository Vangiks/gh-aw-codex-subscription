import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";

export function compose(args: string[], input?: string) {
  const result = spawnSync("docker", ["compose", ...args], {
    input,
    stdio: [input === undefined ? "inherit" : "pipe", "inherit", "inherit"],
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw new Error(`Docker Compose failed: ${result.signal || result.status}`);
  }
}

export function start(repo: string, runId?: number) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || ["..", "."].includes(repo.split("/")[1])) {
    throw new Error("Expected OWNER/REPO");
  }
  const api = (path: string, ...args: string[]) =>
    execFileSync("gh", ["api", "--hostname", "github.com", `repos/${repo}${path}`, ...args], {
      encoding: "utf8",
    }).trim();
  if (api("", "--jq", ".visibility") !== "private") {
    throw new Error("Only trusted private repositories are supported");
  }
  compose(["run", "--rm", "-T", "codex", "status"]);
  const label = runId ? `codex-e2e-${runId}` : "codex-subscription";
  // Pass the one-job configuration via stdin, not an argument or a persistent file.
  const config = api(
    "/actions/runners/generate-jitconfig",
    "-X",
    "POST",
    "-f",
    `name=${runId ? label : "codex-subscription-local"}`,
    "-F",
    "runner_group_id=1",
    "-f",
    "labels[]=self-hosted",
    "-f",
    "labels[]=linux",
    "-f",
    `labels[]=${label}`,
    "--jq",
    ".encoded_jit_config // empty",
  );
  if (!config) {
    throw new Error("Missing runner configuration");
  }
  // A cancelled dispatch must not leave a listener holding the session indefinitely.
  const runner = runId
    ? ["--entrypoint", "timeout", "runner", "40m", "subscription-runner", "listen"]
    : ["runner"];
  compose(["run", "--rm", "-T", ...runner], config + "\n");
}

// Optional optimization: prefetch pinned dependencies from a consumer's lock.
export function cachePlan(uses: string[], images: string[]) {
  const actions = new Set<string>();
  for (const ref of uses) {
    const match = /^([\w.-]+\/[\w.-]+)(?:\/[\w./-]+)?@([0-9a-f]{40})$/.exec(ref);
    if (!match) {
      throw new Error(`Expected a pinned GitHub action: ${ref}`);
    }
    actions.add(`${match[1]}@${match[2]}`);
  }
  const agent = images.find(image =>
    /^ghcr\.io\/github\/gh-aw-firewall\/agent:[\w.-]+@sha256:[a-f0-9]{64}$/.test(image),
  );
  if (!agent) {
    throw new Error("Missing pinned AWF agent");
  }
  return { actions: [...actions].sort(), agent };
}

// Invoked during docker build. No GitHub token or Codex session is mounted.
if (import.meta.main) {
  const plan = JSON.parse(readFileSync("/opt/cache.json", "utf8"));
  if (!plan.agent && !plan.actions.length) {
    process.exit(0);
  }
  cachePlan(plan.actions, [plan.agent]);
  for (const ref of plan.actions) {
    const [repo, sha] = ref.split("@");
    const directory = join(
      process.env.ACTIONS_RUNNER_ACTION_ARCHIVE_CACHE!,
      repo.replace("/", "_"),
    );
    mkdirSync(directory, { recursive: true });
    const archive = join(directory, `${sha}.tar.gz`);
    console.log("Caching", ref);
    execFileSync("curl", [
      "-fsSL",
      "--retry",
      "3",
      "--retry-all-errors",
      "--max-time",
      "60",
      "-o",
      archive,
      `https://codeload.github.com/${repo}/tar.gz/${sha}?download=1`,
    ]);
    const tar = gunzipSync(readFileSync(archive), { maxOutputLength: 128 * 1024 * 1024 });
    const commit = execFileSync("git", ["get-tar-commit-id"], {
      input: tar.subarray(0, 1024),
      encoding: "utf8",
    });
    if (commit.trim() !== sha) {
      throw new Error(`Unexpected commit for ${repo}`);
    }
  }
}
