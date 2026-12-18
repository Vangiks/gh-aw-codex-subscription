import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { parse } from "yaml";
import { readTask, renderEngine } from "../src/cli.ts";

const engine = readFileSync("engine/codex-subscription.md", "utf8");
const { behaviors } = parse(engine.split("---\n")[1]).engine;

// Run both scripts from the distributable engine without a network or a login.
function fixture(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), "engine-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const write = (name: string, text: string) => writeFileSync(join(dir, name), text, { mode: 0o700 });
  write("engine.cjs", behaviors["harness-script"]);
  write("adapter.cjs", behaviors.mcp["config-adapter"]);
  write("shim.cjs", "");
  write("convert_gateway_config_shared.cjs", `
    const fs = require("node:fs"), path = require("node:path");
    exports.runGatewayConversion = options => {
      const prefix = options.getUrlPrefix({domain: "awmg-mcpg", port: "8080"});
      const entry = {command:"ignored",url:"https://upstream.invalid",headers:{Authorization:"synthetic-header"}};
      const servers = Object.fromEntries(["custom", "safeoutputs"].map(name =>
        [name, options.transformServer(name, entry, prefix)]));
      fs.mkdirSync(path.dirname(options.outputPath), {recursive:true});
      fs.writeFileSync(options.outputPath, options.serialize(servers, {}, prefix));
    };`);
  write("prompt", "Translate the following text.\n$HOME '$(false)'");
  write("codex", `#!/usr/bin/env node
    const fs = require("node:fs");
    const assert = require("node:assert/strict");
    const home = process.env.CODEX_HOME;
    for (const key of ["OPENAI_API_KEY","CODEX_API_KEY","OPENAI_BASE_URL","GITHUB_TOKEN","GH_AW_SAFE_OUTPUTS"])
      assert.equal(process.env[key], undefined);
    if (process.argv.at(-1) === "status") {
      console.error(fs.readFileSync(home + "/login","utf8"));
      process.exit(0);
    }
    const args = process.argv.slice(2);
    assert.equal(args.at(-1), "-");
    assert.notEqual(process.cwd(), home);
    assert.ok(args.includes('forced_login_method="chatgpt"'));
    assert.ok(args.includes("--ignore-user-config"));
    for (const feature of ["shell_tool", "view_image", "plugins", "hooks"])
      assert.equal(args[args.indexOf(feature)-1], "--disable");
    fs.writeFileSync(home + "/invoked", JSON.stringify({
      prompt:fs.readFileSync(0,"utf8"), args, header:process.env.CODEX_GATEWAY_HEADER_0,
      bypass:process.env.NO_PROXY
    }));
    console.log(fs.readFileSync(home + "/reply","utf8"));
    process.exitCode = Number(fs.existsSync(home + "/fail"));
  `);
  write("login", "Logged in using ChatGPT");
  write("reply", "Arbitrary text, not an issue.");
  const config = join(dir, "gh-aw/mcp-config/mcp-servers.json");
  const env = {
    HOME: dir, TMPDIR: dir, PATH: `${dir}:${process.env.PATH}`, RUNNER_TEMP: dir,
    OPENAI_API_KEY: "unused", CODEX_API_KEY: "unused", OPENAI_BASE_URL: "unused", GITHUB_TOKEN: "unused",
    GH_AW_PROMPT: join(dir, "prompt"), CODEX_SUBSCRIPTION_HOME: dir,
  };
  const run = (vars: NodeJS.ProcessEnv = {}, script = "engine.cjs") =>
    spawnSync(process.execPath, [join(dir, script)], { env: { ...env, ...vars }, encoding: "utf8", timeout: 10000 });
  return { dir, write, run, config, invoked: () => JSON.parse(readFileSync(join(dir, "invoked"), "utf8")) };
}

test("the distributed harness passes arbitrary prompts as data and forwards model settings", t => {
  assert.equal(engine, renderEngine());
  const { run, invoked } = fixture(t);
  const r = run({ CODEX_SUBSCRIPTION_MODEL: "test-model", CODEX_REASONING_EFFORT: "high", CODEX_VERBOSITY: "low" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "Codex: Arbitrary text, not an issue.");
  const { prompt, args } = invoked();
  assert.equal(prompt, "Translate the following text.\n$HOME '$(false)'");
  assert.equal(args[args.indexOf("--model") + 1], "test-model");
  assert.ok(args.includes('model_reasoning_effort="high"'));
  assert.ok(args.includes('model_verbosity="low"'));
  assert.ok(!args.includes("--output-schema"));
  assert.ok(!args.some((arg: string) => arg.startsWith("agents.")));
});

test("the workflow can opt out of delegation or limit native Codex concurrency", t => {
  const { run, invoked } = fixture(t);
  const disabled = run({ CODEX_AGENTS_ENABLED: "false" });
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.ok(invoked().args.includes("agents.enabled=false"));
  const limited = run({ CODEX_AGENTS_ENABLED: "true", CODEX_AGENT_CONCURRENCY: "2" });
  assert.equal(limited.status, 0, limited.stderr);
  assert.ok(invoked().args.includes("agents.enabled=true"));
  assert.ok(invoked().args.includes("agents.max_concurrent_threads_per_session=2"));
});

test("gateway servers use native MCP without exposing headers in arguments or output", t => {
  const { run, config, invoked } = fixture(t);
  const adapter = run({}, "adapter.cjs");
  assert.equal(adapter.status, 0, adapter.stderr);
  const r = run({
    GH_AW_MCP_CONFIG: config, GH_AW_SAFE_OUTPUTS: "mock",
    GH_AW_STARTUP_TIMEOUT: "35", GH_AW_TOOL_TIMEOUT: "80",
  });
  assert.equal(r.status, 0, r.stderr);
  const { prompt, args, header, bypass } = invoked();
  assert.equal(header, "synthetic-header");
  assert.match(bypass, /awmg-mcpg/);
  const mcp = args.find((s: string) => s.startsWith("mcp_servers="));
  assert.match(mcp, /http:\/\/awmg-mcpg:8080\/mcp\/custom/);
  assert.match(mcp, /http:\/\/awmg-mcpg:8080\/mcp\/safeoutputs/);
  assert.match(mcp, /env_http_headers=.*CODEX_GATEWAY_HEADER_0/);
  assert.match(mcp, /default_tools_approval_mode="approve"/);
  assert.equal(mcp.match(/startup_timeout_sec=35/g)?.length, 2);
  assert.equal(mcp.match(/tool_timeout_sec=80/g)?.length, 2);
  assert.doesNotMatch([prompt, ...args, r.stdout, r.stderr].join(" "), /synthetic-header|upstream.invalid|command=/);
});

test("invalid settings or a missing or misdirected gateway fail before inference", t => {
  const { dir, run, write, config } = fixture(t);
  assert.equal(run({}, "adapter.cjs").status, 0);
  write("external.json", JSON.stringify({ custom: { url: "http://example.org/mcp/custom", headers: {} } }));
  for (const vars of [
    { CODEX_SUBSCRIPTION_MODEL: "--oss" }, { CODEX_REASONING_EFFORT: 'high" --remote' },
    { CODEX_AGENTS_ENABLED: "yes" }, { CODEX_AGENT_CONCURRENCY: "1.5" },
    { GH_AW_MCP_CONFIG: config, GH_AW_TOOL_TIMEOUT: "0" },
    { GH_AW_MCP_CONFIG: config, GH_AW_STARTUP_TIMEOUT: "1,command='foo'" },
    { GH_AW_SAFE_OUTPUTS: "required" }, { GH_AW_MCP_CONFIG: join(dir, "external.json") },
  ]) {
    assert.equal(run(vars).status, 1);
    assert.equal(existsSync(join(dir, "invoked")), false);
  }
});

test("API login, empty replies and nonzero exits never count as success", t => {
  const { run, write, dir } = fixture(t);
  write("login", "Logged in using an API key");
  assert.match(run().stderr, /ChatGPT login required/);
  assert.equal(existsSync(join(dir, "invoked")), false);
  write("login", "Logged in using ChatGPT");
  write("reply", "");
  assert.match(run().stderr, /empty response/);
  write("fail", "1");
  assert.match(run().stderr, /Codex failed/);
});

test("local preview reads a standalone workflow without checkout, file list or output schema", t => {
  const { dir, write } = fixture(t);
  write("custom.md", "---\nengine: codex-subscription\nmodel: my-model\n---\nSummarize.\n---\nKeep this.");
  const task = readTask(join(dir, "custom.md"));
  assert.equal(task.model, "my-model");
  assert.equal(task.prompt, "Summarize.\n---\nKeep this.");
});

test("review example grants read-only access to the staged inputs and stages any issue by default", t => {
  const doc = parse(readFileSync("docs/workflows/repository-review.md", "utf8").split("---\n")[1]);
  assert.equal(doc.on.workflow_dispatch.inputs.publish.default, false);
  assert.match(doc.if, /github\.event\.repository\.private == true/);
  assert.deepEqual(doc.permissions, { contents: "read" });
  assert.deepEqual(doc["mcp-servers"].workspace.mounts, ["${{ runner.temp }}/review-input:/workspace:ro"]);
  assert.equal(doc.tools["cli-proxy"], false);
  assert.equal(doc["safe-outputs"]["create-issue"].max, 1);
  assert.equal(doc["safe-outputs"]["create-issue"].staged, "${{ inputs.publish != true }}");

  const dir = mkdtempSync(join(tmpdir(), "review-inputs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stage = (root: string) => {
    const temp = join(dir, root);
    mkdirSync(temp);
    return spawnSync("bash", ["-c", doc.steps[0].run], {
      cwd: dir, env: { PATH: process.env.PATH, RUNNER_TEMP: temp }, encoding: "utf8",
    });
  };
  const files = ["Dockerfile", "README.md", "docker-compose.yaml", "entrypoint.sh"];
  for (const name of [...files, ".env"]) writeFileSync(join(dir, name), "fixture");
  const result = stage("good");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(join(dir, "good/review-input")).sort(), files);
  rmSync(join(dir, "README.md"));
  symlinkSync(".env", join(dir, "README.md"));
  assert.equal(stage("symlink").status, 1);
  assert.ok(!existsSync(join(dir, "symlink/review-input/README.md")));
});
