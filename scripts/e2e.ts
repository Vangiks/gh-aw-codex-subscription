import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parse } from "yaml";
import { renderEngine } from "../src/cli.ts";
import { start } from "../src/runner.ts";

const configPath = ".build/e2e.json";
const workflows = ".github/workflows";
const engine = `${workflows}/shared/codex-subscription.md`;
const actions = ".github/aw/actions-lock.json";
const expected = {
  session: "CODEX_SUBSCRIPTION_OK",
  workspace: "cedar-8417:cobalt-3926:birch-6503",
  sandbox: "cedar-8417:maple-5741:harbor-2638",
  "github-mcp": "maple-5741",
  delegation: "maple-5741:harbor-2638",
  issue: "Codex subscription via gh-aw Safe Outputs",
};
type Scenario = keyof typeof expected;
type Target = { repo: string; id: string };
type Files = Map<string, string>;

function gh(args: string[], input?: object) {
  return execFileSync("gh", args, {
    env: { ...process.env, GH_HOST: "github.com" },
    timeout: 90000,
    maxBuffer: 8 * 1024 * 1024,
    input: input && JSON.stringify(input),
    encoding: "utf8",
  }).trim();
}

function graphql(query: string, variables: object) {
  return JSON.parse(gh(["api", "graphql", "--input", "-"], { query, variables })).data;
}

function api(repo: string, path: string, ...args: string[]) {
  return JSON.parse(gh(["api", `repos/${repo}/${path}`, ...args]));
}

export function checkTarget(
  repo: string,
  viewer: string,
  remote: {
    id: string;
    nameWithOwner: string;
    visibility: string;
    viewerPermission: string;
    defaultBranchRef?: { name: string };
  },
  id?: string,
) {
  if (
    repo !== `${viewer}/gh-aw-codex-subscription-e2e` ||
    remote.nameWithOwner !== repo ||
    remote.visibility !== "PRIVATE" ||
    remote.viewerPermission !== "ADMIN" ||
    remote.defaultBranchRef?.name !== "main" ||
    (id !== undefined && id !== remote.id)
  ) {
    throw new Error(
      "Expected the configured private, owner-controlled gh-aw-codex-subscription-e2e repository on main",
    );
  }
}

// Read the consumer's sources and generated files from a single immutable commit.
// No clone, local branch switch or push from the engine's working tree.
function snapshot(repo: string, id?: string) {
  const [owner, name] = repo.split("/");
  const { viewer, repository } = graphql(
    `query($owner:String!, $name:String!) {
    viewer { login }
    repository(owner:$owner, name:$name) {
      id nameWithOwner visibility viewerPermission
      defaultBranchRef { name target { oid ... on Commit {
        actions:file(path:"${actions}") { object { ... on Blob { text } } }
        workflows:file(path:"${workflows}") { object { ... on Tree { entries {
          name object { ... on Blob { text } ... on Tree { entries { name object { ... on Blob { text } } } } }
        } } } }
      } } }
    }
  }`,
    { owner, name },
  );
  checkTarget(repo, viewer.login, repository, id);
  const head = repository.defaultBranchRef.target;
  const files: Files = new Map([[actions, head.actions.object.text]]);
  for (const { name, object } of head.workflows.object.entries) {
    if (name === "shared") {
      for (const entry of object.entries) {
        files.set(`${workflows}/shared/${entry.name}`, entry.object.text);
      }
    } else {
      files.set(`${workflows}/${name}`, object.text);
    }
  }
  return { repo, id: repository.id as string, sha: head.oid as string, files };
}

function compile(files: Files): Files {
  const cwd = mkdtempSync(join(tmpdir(), "codex-e2e-build-"));
  try {
    execFileSync("git", ["init", "-q"], { cwd });
    mkdirSync(join(cwd, workflows, "shared"), { recursive: true });
    mkdirSync(join(cwd, ".github/aw"), { recursive: true });
    const local = renderEngine();
    writeFileSync(join(cwd, engine), local);
    writeFileSync(join(cwd, actions), files.get(actions)!);
    // Never materialize arbitrary remote paths or copy the developer's checkout.
    for (const scenario of Object.keys(expected)) {
      const path = `${workflows}/verify-${scenario}.md`;
      const source = files.get(path);
      if (!source) {
        throw new Error(`Missing E2E scenario: ${path}`);
      }
      writeFileSync(join(cwd, path), source);
    }
    execFileSync("gh", ["aw", "compile", "--strict", "--no-check-update"], {
      cwd,
      stdio: "inherit",
    });
    const generated: Files = new Map([
      [engine, local],
      [actions, readFileSync(join(cwd, actions), "utf8")],
    ]);
    for (const scenario of Object.keys(expected)) {
      const path = `${workflows}/verify-${scenario}.lock.yml`;
      const lock = readFileSync(join(cwd, path), "utf8");
      const workflow = parse(lock);
      if (
        Object.keys(workflow.on).join() !== "workflow_dispatch" ||
        !workflow.jobs.agent["runs-on"].includes("codex-e2e-${{ github.run_id }}")
      ) {
        throw new Error(`Expected a manual workflow with a run-specific runner: ${path}`);
      }
      generated.set(path, lock);
    }
    return generated;
  } finally {
    rmSync(cwd, { force: true, recursive: true });
  }
}

function sync(state: ReturnType<typeof snapshot>) {
  const additions = [];
  for (const [path, text] of compile(state.files)) {
    if (state.files.get(path) !== text) {
      additions.push({ path, contents: Buffer.from(text).toString("base64") });
    }
  }
  if (!additions.length) {
    console.log("Already in sync:", state.sha);
    return state.sha;
  }
  // Compare-and-swap: simultaneous edits to the test project must not be overwritten.
  const { createCommitOnBranch } = graphql(
    `
      mutation ($input: CreateCommitOnBranchInput!) {
        createCommitOnBranch(input: $input) {
          commit {
            oid
            url
          }
        }
      }
    `,
    {
      input: {
        branch: { repositoryNameWithOwner: state.repo, branchName: "main" },
        expectedHeadOid: state.sha,
        message: { headline: "Sync local Codex engine and compiled E2E workflows" },
        fileChanges: { additions },
      },
    },
  );
  console.log("Synced:", createCommitOnBranch.commit.url);
  return createCommitOnBranch.commit.oid as string;
}

export function scenarios(arg: string): Scenario[] {
  if (arg === "--all") {
    return ["session", "workspace", "sandbox", "github-mcp", "delegation"];
  }
  if (!Object.hasOwn(expected, arg)) {
    throw new Error(`Expected ${Object.keys(expected).join(", ")} or --all`);
  }
  return [arg as Scenario];
}

function jsonLines(text: string) {
  return text
    .split(/\r?\n/)
    .filter(Boolean)
    .map(line => JSON.parse(line));
}

export function verify(scenario: Scenario, outputs: string, rpc: string, runId: number) {
  const items = jsonLines(outputs);
  const issue = scenario === "issue";
  const kind = issue ? "create_issue" : "noop";
  const value = issue ? `${expected.issue} (run ${runId})` : expected[scenario];
  if (
    items.length !== 1 ||
    items[0].type !== kind ||
    items[0][issue ? "title" : "message"] !== value
  ) {
    throw new Error(`Expected exactly one matching ${kind} in safeoutputs.jsonl`);
  }
  const calls = jsonLines(rpc).filter(event => event.method === "tools/call");
  const writes = calls.filter(event => event.server_id === "safeoutputs");
  if (writes.length !== 1 || writes[0].payload.params.name !== kind) {
    throw new Error(`Missing or duplicate ${kind} call`);
  }
  if (scenario === "sandbox" && calls.length !== 1) {
    throw new Error("Expected local read-only sandbox execution without MCP reader calls");
  }
  const required = scenario === "delegation" ? 2 : scenario === "github-mcp" ? 1 : 0;
  const reads = calls.filter(
    event =>
      event.server_id === "github" &&
      event.payload.params.name === "get_file_contents" &&
      event.payload.params.arguments.path === "tests/delegation-fixture.txt",
  );
  if (reads.length < required) {
    throw new Error(`Expected at least ${required} GitHub MCP fixture reads`);
  }
  return value;
}

function verifyRun(repo: string, id: number, requested?: Scenario) {
  const run = api(repo, `actions/runs/${id}`);
  const scenario = (Object.keys(expected) as Scenario[]).find(
    name => run.path === `${workflows}/verify-${name}.lock.yml`,
  );
  if (
    !scenario ||
    (requested && requested !== scenario) ||
    run.event !== "workflow_dispatch" ||
    run.head_branch !== "main" ||
    run.conclusion !== "success"
  ) {
    throw new Error(
      `Not a successful E2E dispatch on main: https://github.com/${repo}/actions/runs/${id}`,
    );
  }
  const cwd = mkdtempSync(join(tmpdir(), "codex-e2e-output-"));
  try {
    // Retry an interrupted ZIP transfer only, never dispatch or publish twice.
    const download = (dir: string) =>
      gh(["run", "download", String(id), "-R", repo, "-n", "agent", "-D", dir]);
    let dir = join(cwd, "agent");
    try {
      download(dir);
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("unexpected EOF")) {
        throw error;
      }
      dir = join(cwd, "retry");
      download(dir);
    }
    const value = verify(
      scenario,
      readFileSync(join(dir, "safeoutputs.jsonl"), "utf8"),
      readFileSync(join(dir, "mcp-logs/rpc-messages.jsonl"), "utf8"),
      id,
    );
    if (scenario === "issue") {
      const issues = api(repo, "issues?state=all&sort=created&per_page=30");
      const matching = issues.filter(
        (item: { title: string; body: string; user: { login: string } }) =>
          item.user.login === "github-actions[bot]" &&
          item.title === `[Integration test] ${value}` &&
          item.body?.includes(`/actions/runs/${id}`),
      );
      if (matching.length !== 1) {
        throw new Error("Expected one new issue linked to this run");
      }
    }
    console.log(`PASS ${scenario}: ${value}`);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

async function run(repo: string, sha: string, scenario: Scenario) {
  const workflow = `verify-${scenario}.lock.yml`;
  const { workflow_run_id: id } = api(
    repo,
    `actions/workflows/${workflow}/dispatches`,
    "-X",
    "POST",
    "-f",
    "ref=main",
    "-F",
    "return_run_details=true",
  );
  if (!Number.isSafeInteger(id) || id < 1) {
    throw new Error("Dispatch returned no run ID. Check Actions before retrying.");
  }
  console.log(`${scenario}: https://github.com/${repo}/actions/runs/${id}`);
  // Only release the JIT runner once this exact revision has passed activation.
  const deadline = Date.now() + 5 * 60000;
  while (true) {
    const { jobs } = api(repo, `actions/runs/${id}/jobs`);
    const agent = jobs.find((job: { name: string }) => job.name === "agent");
    if (agent?.status === "queued") {
      if (agent.head_sha !== sha || !agent.labels.includes(`codex-e2e-${id}`)) {
        throw new Error("Unexpected agent SHA or label");
      }
      break;
    }
    if (
      Date.now() >= deadline ||
      jobs.some((job: { conclusion: string }) => job.conclusion && job.conclusion !== "success")
    ) {
      throw new Error("Agent job did not reach the queue; check the linked run");
    }
    await delay(5000);
  }
  start(repo, id);
  execFileSync(
    "gh",
    [
      "run",
      "watch",
      String(id),
      "--exit-status",
      "--compact",
      "-i",
      "10",
      "-R",
      `github.com/${repo}`,
    ],
    { timeout: 10 * 60000, stdio: "ignore" },
  );
  verifyRun(repo, id, scenario);
}

async function main([command, arg, ...rest]: string[]) {
  const init = "pnpm e2e init OWNER/gh-aw-codex-subscription-e2e";
  if (command === "init" && arg && !rest.length) {
    const { repo, id } = snapshot(arg);
    mkdirSync(".build", { recursive: true });
    writeFileSync(configPath, JSON.stringify({ repo, id }) + "\n");
    console.log("E2E target:", repo);
    return;
  }
  if (
    rest.length ||
    !(
      (command === "sync" && !arg) ||
      (["run", "test"].includes(command) && arg) ||
      (command === "verify" && /^[1-9]\d*$/.test(arg) && Number.isSafeInteger(Number(arg)))
    )
  ) {
    throw new Error(`Usage: ${init} | sync | run SCENARIO | test SCENARIO | verify RUN_ID`);
  }
  const selected = command === "test" || command === "run" ? scenarios(arg) : [];
  if (!existsSync(configPath)) {
    throw new Error(`Configure the test repository first: ${init}`);
  }
  const { repo, id }: Target = JSON.parse(readFileSync(configPath, "utf8"));
  if (!repo || !id) {
    throw new Error(`Invalid E2E configuration. Run ${init}`);
  }
  const state = snapshot(repo, id);
  console.log("E2E target:", repo);
  if (command === "verify") {
    return verifyRun(repo, Number(arg));
  }
  const sha = command === "run" ? state.sha : sync(state);
  for (const scenario of selected) {
    await run(repo, sha, scenario);
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
