// Compile as a consumer, never writing Actions or lock files into this repository.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse, stringify } from "yaml";

const remoteImportPattern =
  /^Vangiks\/gh-aw-codex-subscription\/engine\/codex-subscription\.md@v\d+\.\d+\.\d+$/;

function localizeEngineImport(markdown: string) {
  const frontmatter = parse(markdown.split("---\n")[1]);
  assert.ok(Array.isArray(frontmatter.imports));
  const remoteImport = frontmatter.imports.find(
    (item: unknown): item is string => typeof item === "string" && remoteImportPattern.test(item),
  );
  assert.ok(
    remoteImport,
    "Expected workflow example to import engine/codex-subscription.md pinned to @vX.Y.Z",
  );
  return markdown.replace(remoteImport, "shared/codex-subscription.md");
}

const cwd = mkdtempSync(join(tmpdir(), "gh-aw-example-"));
try {
  execFileSync("git", ["init", "-q"], { cwd });
  const workflows = join(cwd, ".github/workflows");
  mkdirSync(join(workflows, "shared"), { recursive: true });
  copyFileSync("engine/codex-subscription.md", join(workflows, "shared/codex-subscription.md"));
  writeFileSync(
    join(workflows, "repository-review.md"),
    localizeEngineImport(readFileSync("docs/workflows/repository-review.md", "utf8")),
  );
  const docs = readFileSync("docs/configuration.md", "utf8");
  const translationMatch = /```markdown\n([\s\S]*?)```/.exec(docs);
  assert.ok(translationMatch);
  const translation = localizeEngineImport(translationMatch[1]);
  writeFileSync(join(workflows, "translate.md"), translation);
  // Compile the optional settings together as a separate read-only consumer.
  const github = parse(translation.split("---\n")[1]);
  for (const [, block] of docs.matchAll(/```yaml\n((?:on|engine|tools):\n[\s\S]*?)```/g)) {
    const config = parse(block);
    if (config.on?.pull_request) {
      const pr = parse(translation.split("---\n")[1]);
      Object.assign(pr, config);
      writeFileSync(
        join(workflows, "pr-review.md"),
        `---\n${stringify(pr)}---\nReview the pull request diff with git diff and call noop.\n`,
      );
    } else if (config.engine?.env?.CODEX_SANDBOX) {
      const readonly = parse(translation.split("---\n")[1]);
      delete readonly.checkout;
      readonly.engine = config.engine;
      readonly.sandbox = config.sandbox;
      writeFileSync(
        join(workflows, "readonly-sandbox.md"),
        `---\n${stringify(readonly)}---\nInspect files with rg and git diff, then call noop.\n`,
      );
    } else if (config.engine?.env?.CODEX_WORKSPACE) {
      const workspace = parse(translation.split("---\n")[1]);
      delete workspace.checkout;
      workspace.engine = config.engine;
      writeFileSync(
        join(workflows, "native-workspace.md"),
        `---\n${stringify(workspace)}---\nUse $review and call noop with the result.\n`,
      );
    } else {
      Object.assign(github, config);
    }
  }
  writeFileSync(
    join(workflows, "github-read.md"),
    `---\n${stringify(github)}---\nRead README.md via GitHub MCP and call noop with the title.\n`,
  );
  execFileSync("gh", ["aw", "compile", "--strict", "--no-check-update"], { cwd, stdio: "inherit" });
  const native = parse(readFileSync(join(workflows, "native-workspace.lock.yml"), "utf8")).jobs
    .agent;
  const nativeExec = native.steps.find((step: { id: string }) => step.id === "agentic_execution");
  assert.ok(
    native.steps.some((step: { uses?: string }) => step.uses?.startsWith("actions/checkout@")),
  );
  assert.equal(String(nativeExec.env.CODEX_WORKSPACE), "true");
  assert.equal(nativeExec.env.GITHUB_WORKSPACE, "${{ github.workspace }}");
  assert.match(
    nativeExec.env.CODEX_SUBSCRIPTION_BRANCH,
    /repository\.private == true && github\.event\.repository\.default_branch/,
  );
  const readonly = parse(readFileSync(join(workflows, "readonly-sandbox.lock.yml"), "utf8")).jobs
    .agent;
  const readonlyExec = readonly.steps.find(
    (step: { id: string }) => step.id === "agentic_execution",
  );
  assert.equal(String(readonlyExec.env.CODEX_WORKSPACE), "true");
  assert.equal(String(readonlyExec.env.CODEX_SANDBOX), "read-only");
  assert.equal(readonlyExec.env.CODEX_SUBSCRIPTION_EXEC, "/run/gh-aw-codex-exec");
  assert.match(readonlyExec.run, /--mount \/run\/gh-aw-codex-exec:\/run\/gh-aw-codex-exec:ro/);
  const pr = parse(readFileSync(join(workflows, "pr-review.lock.yml"), "utf8")).jobs.agent;
  const prCheckout = pr.steps.find((step: { uses?: string }) =>
    step.uses?.startsWith("actions/checkout@"),
  );
  const prExec = pr.steps.find((step: { id: string }) => step.id === "agentic_execution");
  assert.equal(prCheckout.with["fetch-depth"], 0);
  assert.equal(String(prExec.env.CODEX_WORKSPACE), "true");
  assert.equal(String(prExec.env.CODEX_SANDBOX), "read-only");
  assert.match(prExec.env.CODEX_SUBSCRIPTION_PR_BASE_SHA, /pull_request\.base\.sha/);
  assert.match(prExec.env.CODEX_SUBSCRIPTION_PR_HEAD_SHA, /pull_request\.head\.sha/);
  assert.match(prExec.run, /--mount \/run\/gh-aw-codex-exec:\/run\/gh-aw-codex-exec:ro/);
  const read = parse(readFileSync(join(workflows, "github-read.lock.yml"), "utf8")).jobs.agent;
  const githubGateway = read.steps.find((step: { id: string }) => step.id === "start-mcp-gateway");
  const githubExec = read.steps.find((step: { id: string }) => step.id === "agentic_execution");
  assert.match(githubGateway.run, /"GITHUB_READ_ONLY": "1"/);
  assert.match(githubGateway.run, /"GITHUB_TOOLSETS": "repos"/);
  assert.ok(githubGateway.env.GITHUB_MCP_SERVER_TOKEN);
  assert.ok(!githubExec.env.GITHUB_MCP_SERVER_TOKEN);
  assert.equal(String(githubExec.env.CODEX_AGENTS_ENABLED), "true");
  assert.equal(String(githubExec.env.CODEX_AGENT_CONCURRENCY), "2");
  assert.equal(Number(githubExec.env.GH_AW_STARTUP_TIMEOUT), 35);
  assert.equal(Number(githubExec.env.GH_AW_TOOL_TIMEOUT), 80);
  const translate = parse(readFileSync(join(workflows, "translate.lock.yml"), "utf8"));
  const step = translate.jobs.agent.steps.find(
    (step: { id: string }) => step.id === "agentic_execution",
  );
  assert.equal(step.env.CODEX_REASONING_EFFORT, "low");
  assert.ok(step.env.GH_AW_MCP_CONFIG);
  for (const job of Object.values(translate.jobs) as { permissions?: Record<string, string> }[]) {
    assert.notEqual(job.permissions?.issues, "write");
  }
  const { jobs } = parse(readFileSync(join(workflows, "repository-review.lock.yml"), "utf8"));
  const agent = jobs.agent;
  const execution = agent.steps.find((step: { id: string }) => step.id === "agentic_execution");
  const gateway = agent.steps.find((step: { id: string }) => step.id === "start-mcp-gateway");
  assert.match(
    gateway.run,
    /export GH_AW_MCP_CONFIG_ADAPTER="codex-subscription_mcp_config_adapter.cjs"/,
  );
  // The gateway rejects Safe Outputs' rw mount if the same root is also declared ro.
  assert.match(gateway.run, /\/review-input:\/workspace:ro/);
  assert.match(
    gateway.run,
    /MCP_GATEWAY_ALLOWED_MOUNT_ROOTS=.*\/review-input:ro,.*\$\{GITHUB_WORKSPACE\}:rw/,
  );
  assert.match(execution.env.GH_AW_MCP_CONFIG, /\/gh-aw\/mcp-config\/mcp-servers\.json$/);
  assert.match(execution.run, /--mount \/opt\/codex:\/opt\/codex:ro/);
  assert.match(execution.run, /codex-subscription_harness\.cjs \/opt\/codex\/bin\/codex/);
  assert.equal(agent.permissions.contents, "read");
  assert.ok(!Object.values(agent.permissions).includes("write"));
  const handler = jobs.safe_outputs.steps.find(
    (step: { env?: Record<string, string> }) => step.env?.GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG,
  );
  const issue = JSON.parse(handler.env.GH_AW_SAFE_OUTPUTS_HANDLER_CONFIG).create_issue;
  assert.equal(jobs.safe_outputs.permissions.issues, "write");
  assert.equal(issue.max, 1);
  assert.equal(issue.staged, "${{ inputs.publish != true }}");
} finally {
  rmSync(cwd, { force: true, recursive: true });
}
