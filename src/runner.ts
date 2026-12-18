import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { gunzipSync } from "node:zlib";

export interface WorkflowJob {
  status?: string;
  labels?: string[];
}

export interface WatchOptions {
  intervalSeconds?: number;
  label?: string;
  once?: boolean;
}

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

function validateRepo(repo: string) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || ["..", "."].includes(repo.split("/")[1])) {
    throw new Error("Expected OWNER/REPO");
  }
}

function validateLabel(label: string) {
  if (!/^[\w.-]+$/.test(label)) {
    throw new Error("Invalid runner label");
  }
}

function repoApi(repo: string, path: string, ...args: string[]) {
  return execFileSync("gh", ["api", "--hostname", "github.com", `repos/${repo}${path}`, ...args], {
    encoding: "utf8",
    timeout: 30000,
  }).trim();
}

function assertPrivateRepo(repo: string) {
  validateRepo(repo);
  if (repoApi(repo, "", "--jq", ".visibility") !== "private") {
    throw new Error("Only trusted private repositories are supported");
  }
}

export function start(repo: string, runId?: number, customLabel?: string) {
  assertPrivateRepo(repo);
  const label = runId ? `codex-e2e-${runId}` : (customLabel ?? "codex-subscription");
  validateLabel(label);
  compose(["run", "--rm", "-T", "codex", "status"]);
  // Pass the one-job configuration via stdin, not an argument or a persistent file.
  const config = repoApi(
    repo,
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

export function matchesRunnerJob(job: WorkflowJob, label = "codex-subscription") {
  const labels = job.labels ?? [];
  return (
    job.status === "queued" &&
    labels.includes("self-hosted") &&
    labels.includes("linux") &&
    labels.includes(label)
  );
}

function findQueuedRun(repo: string, label: string): number | undefined {
  const runIds = new Set<number>();
  for (const status of ["in_progress", "queued"]) {
    const raw = repoApi(repo, `/actions/runs?status=${status}&per_page=10`);
    const { workflow_runs: runs = [] } = JSON.parse(raw) as { workflow_runs?: { id: number }[] };
    for (const run of runs) {
      if (Number.isSafeInteger(run.id) && run.id > 0) {
        runIds.add(run.id);
      }
    }
  }
  for (const id of runIds) {
    const raw = repoApi(repo, `/actions/runs/${id}/jobs?per_page=30`);
    const { jobs = [] } = JSON.parse(raw) as { jobs?: WorkflowJob[] };
    if (jobs.some(job => matchesRunnerJob(job, label))) {
      return id;
    }
  }
  return undefined;
}

export async function watch(repos: string[], options: WatchOptions = {}) {
  if (!repos.length) {
    throw new Error("Expected at least one OWNER/REPO");
  }
  const uniqueRepos = [...new Set(repos)];
  const intervalSeconds = options.intervalSeconds ?? 20;
  if (!Number.isInteger(intervalSeconds) || intervalSeconds < 5 || intervalSeconds > 3600) {
    throw new Error("Interval must be an integer between 5 and 3600 seconds");
  }
  const label = options.label ?? "codex-subscription";
  validateLabel(label);
  for (const repo of uniqueRepos) {
    assertPrivateRepo(repo);
  }
  compose(["run", "--rm", "-T", "codex", "status"]);

  const controller = new AbortController();
  const stop = () => controller.abort();
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  console.log(
    `Watching ${uniqueRepos.join(", ")} for [${label}] jobs every ${intervalSeconds}s...`,
  );
  try {
    while (!controller.signal.aborted) {
      let dispatched = false;
      for (const repo of uniqueRepos) {
        if (controller.signal.aborted) {
          break;
        }
        try {
          const runId = findQueuedRun(repo, label);
          if (runId !== undefined) {
            console.log(
              `Queued job detected in ${repo} (run ${runId}); starting ephemeral runner...`,
            );
            start(repo, undefined, label);
            dispatched = true;
          }
        } catch (error) {
          console.error(
            `Watch error for ${repo}:`,
            error instanceof Error ? error.message : String(error),
          );
        }
      }
      if (options.once || controller.signal.aborted) {
        break;
      }
      if (!dispatched) {
        try {
          await delay(intervalSeconds * 1000, undefined, { signal: controller.signal });
        } catch {
          break;
        }
      }
    }
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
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
