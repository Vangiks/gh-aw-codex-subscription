import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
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
  const write = (name: string, text: string) =>
    writeFileSync(join(dir, name), text, { mode: 0o700 });
  write("engine.cjs", behaviors["harness-script"]);
  write("adapter.cjs", behaviors.mcp["config-adapter"]);
  write("shim.cjs", "");
  write(
    "convert_gateway_config_shared.cjs",
    `
    const fs = require("node:fs"), path = require("node:path");
    exports.runGatewayConversion = options => {
      const prefix = options.getUrlPrefix({domain: "awmg-mcpg", port: "8080"});
      const entry = {command:"ignored",url:"https://upstream.invalid",headers:{Authorization:"synthetic-header"}};
      const servers = Object.fromEntries(["custom", "safeoutputs"].map(name =>
        [name, options.transformServer(name, entry, prefix)]));
      fs.mkdirSync(path.dirname(options.outputPath), {recursive:true});
      fs.writeFileSync(options.outputPath, options.serialize(servers, {}, prefix));
    };`,
  );
  write("prompt", "Translate the following text.\n$HOME '$(false)'");
  write(
    "codex",
    `#!/usr/bin/env node
    const fs = require("node:fs");
    const assert = require("node:assert/strict");
    const home = __dirname;
    for (const key of ["OPENAI_API_KEY","CODEX_API_KEY","OPENAI_BASE_URL","GITHUB_TOKEN","GH_AW_SAFE_OUTPUTS"])
      assert.equal(process.env[key], undefined);
    if (process.argv.at(-1) === "status") {
      assert.equal(fs.readdirSync(process.cwd()).length, 0);
      console.error(fs.readFileSync(home + "/login","utf8"));
      process.exit(0);
    }
    const args = process.argv.slice(2);
    if (args[0] === "sandbox") {
      assert.equal(args.at(-1), "/bin/true");
      assert.ok(!fs.existsSync(process.env.CODEX_HOME + "/auth.json"));
      assert.ok(!process.env.CODEX_GATEWAY_HEADER_0);
      if (fs.existsSync(home + "/probe-error")) {
        console.error(fs.readFileSync(home + "/probe-error","utf8"));
        process.exit(1);
      }
      process.exit(0);
    }
    assert.equal(args.at(-1), "-");
    assert.notEqual(process.cwd(), home);
    assert.ok(args.includes('forced_login_method="chatgpt"'));
    assert.ok(args.includes("--ignore-user-config"));
    for (const feature of ["shell_snapshot", "view_image", "plugins", "hooks"])
      assert.equal(args[args.indexOf(feature)-1], "--disable");
    if (!process.env.CODEX_EXEC_SERVER_URL) {
      assert.equal(args[args.indexOf("shell_tool")-1], "--disable");
    }
    const task = process.env.CODEX_HOME;
    const link = path => fs.existsSync(path) ? fs.realpathSync(path) : undefined;
    const done = execEcho => {
      fs.writeFileSync(home + "/invoked", JSON.stringify({
        cwd:process.cwd(), task, login:link(task + "/auth.json"), doc:link(task + "/AGENTS.md"),
        docText: fs.existsSync(task + "/AGENTS.md") ? fs.readFileSync(task + "/AGENTS.md", "utf8") : undefined,
        skills:link(process.env.HOME + "/.agents/skills"),
        skillNames: fs.existsSync(process.env.HOME + "/.agents/skills") ? fs.readdirSync(process.env.HOME + "/.agents/skills").sort() : [],
        skillBody: fs.existsSync(process.env.HOME + "/.agents/skills/example/SKILL.md") ? fs.readFileSync(process.env.HOME + "/.agents/skills/example/SKILL.md", "utf8") : undefined,
        prompt:fs.readFileSync(0,"utf8"), args, header:process.env.CODEX_GATEWAY_HEADER_0,
        bypass:process.env.NO_PROXY, execUrl:process.env.CODEX_EXEC_SERVER_URL, execEcho
      }));
      console.log(fs.readFileSync(home + "/reply","utf8"));
      process.exitCode = Number(fs.existsSync(home + "/fail"));
    };
    if (process.env.CODEX_EXEC_SERVER_URL) {
      const net = require("node:net");
      const url = new URL(process.env.CODEX_EXEC_SERVER_URL);
      const sock = net.connect(Number(url.port), url.hostname, () => sock.write("PING_EXEC"));
      let buf = "";
      sock.on("data", d => { buf += d.toString("utf8"); });
      sock.on("end", () => done(buf));
    } else {
      done(undefined);
    }
  `,
  );
  write("login", "Logged in using ChatGPT");
  write("reply", "Arbitrary text, not an issue.");
  const config = join(dir, "gh-aw/mcp-config/mcp-servers.json");
  const env = {
    HOME: dir,
    TMPDIR: dir,
    PATH: `${dir}:${process.env.PATH}`,
    RUNNER_TEMP: dir,
    OPENAI_API_KEY: "unused",
    CODEX_API_KEY: "unused",
    OPENAI_BASE_URL: "unused",
    GITHUB_TOKEN: "unused",
    GH_AW_PROMPT: join(dir, "prompt"),
    CODEX_SUBSCRIPTION_HOME: dir,
  };
  const run = (vars: NodeJS.ProcessEnv = {}, script = "engine.cjs") =>
    spawnSync(process.execPath, [join(dir, script)], {
      env: { ...env, ...vars },
      encoding: "utf8",
      timeout: 10000,
    });
  return {
    dir,
    write,
    run,
    config,
    invoked: () => JSON.parse(readFileSync(join(dir, "invoked"), "utf8")),
  };
}

function workspaceFixture(t: TestContext) {
  const f = fixture(t);
  const root = mkdtempSync(join(tmpdir(), "checkout-"));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: { PATH: process.env.PATH, HOME: f.dir, GIT_CONFIG_NOSYSTEM: "1" },
    }).trim();
  const commit = () => {
    git("add", ".");
    git(
      "-c",
      "user.name=Fixture",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "test",
    );
    return git("rev-parse", "HEAD");
  };
  git("init", "-q");
  mkdirSync(join(root, ".agents/skills/example"), { recursive: true });
  writeFileSync(join(root, ".agents/skills/example/SKILL.md"), "example");
  writeFileSync(join(root, "AGENTS.md"), "instructions");
  f.write("auth.json", "synthetic");
  const env = {
    CODEX_WORKSPACE: "true",
    GITHUB_WORKSPACE: root,
    CODEX_SUBSCRIPTION_BRANCH: "main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_REF: "refs/heads/main",
    GITHUB_SHA: commit(),
  };
  return { ...f, root, env, commit };
}

test("native workspace is opt-in and keeps the login and checkout separate", t => {
  const { dir, run, env, root, invoked } = workspaceFixture(t);
  const isolated = run({ GITHUB_WORKSPACE: root });
  assert.equal(isolated.status, 0, isolated.stderr);
  assert.notEqual(invoked().cwd, root);
  assert.ok(invoked().args.includes("project_doc_max_bytes=0"));
  const native = run(env);
  assert.equal(native.status, 0, native.stderr);
  const { cwd, task, args, login, doc } = invoked();
  assert.equal(cwd, root);
  assert.ok(!args.includes("project_doc_max_bytes=0") && !args.includes("--trust"));
  assert.ok(args.some((s: string) => s.includes(`"${dir}"="deny"`)));
  assert.equal(login, join(dir, "auth.json"));
  assert.equal(doc, undefined);
  assert.ok(!existsSync(task));
  assert.equal(readFileSync(join(root, "AGENTS.md"), "utf8"), "instructions");
});

test("only blocked Docker namespaces select temporary home discovery, even on failure", t => {
  const { write, run, env, root, invoked, dir } = workspaceFixture(t);
  write("probe-error", "unexpected error");
  assert.match(run(env).stderr, /Cannot verify the Codex workspace sandbox/);
  assert.ok(!existsSync(join(dir, "invoked")));
  write("probe-error", "bwrap: No permissions to create a new namespace");
  write("fail", "1");
  assert.match(run(env).stderr, /Codex failed/);
  const { cwd, doc, skills, task, args } = invoked();
  assert.equal(cwd, root);
  assert.equal(doc, join(root, "AGENTS.md"));
  assert.equal(skills, join(root, ".agents/skills"));
  assert.ok(args.includes("project_doc_max_bytes=0"));
  assert.ok(!existsSync(task));
  assert.ok(!readdirSync(dir).some(name => name.startsWith("codex-subscription-")));
  assert.equal(readFileSync(join(dir, "auth.json"), "utf8"), "synthetic");
});

test("untrusted events, wrong checkouts, local instructions and tracked links fail before inference", t => {
  const { dir, root, env, run, commit } = workspaceFixture(t);
  for (const override of [
    { CODEX_WORKSPACE: "yes" },
    { CODEX_SUBSCRIPTION_BRANCH: "" },
    { GITHUB_REF: "refs/heads/Main" },
    { GITHUB_EVENT_NAME: "pull_request" },
    { GITHUB_EVENT_NAME: "pull_request_target" },
    { GITHUB_SHA: "0".repeat(40) },
    { GITHUB_WORKSPACE: "" },
    { GITHUB_WORKSPACE: dir },
  ]) {
    assert.equal(run({ ...env, ...override }).status, 1);
  }
  writeFileSync(join(root, "AGENTS.override.md"), "injected");
  assert.match(run(env).stderr, /must match/);
  symlinkSync(join(dir, "auth.json"), join(root, ".agents/skills/example/link"));
  assert.match(run({ ...env, GITHUB_SHA: commit() }).stderr, /without symlinks/);
  assert.ok(!existsSync(join(dir, "invoked")));
});

test("the distributed harness passes arbitrary prompts as data and forwards model settings", t => {
  assert.equal(engine, renderEngine());
  const { run, invoked } = fixture(t);
  const r = run({
    CODEX_SUBSCRIPTION_MODEL: "test-model",
    CODEX_REASONING_EFFORT: "high",
    CODEX_VERBOSITY: "low",
  });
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
    GH_AW_MCP_CONFIG: config,
    GH_AW_SAFE_OUTPUTS: "mock",
    GH_AW_STARTUP_TIMEOUT: "35",
    GH_AW_TOOL_TIMEOUT: "80",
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
  assert.doesNotMatch(
    [prompt, ...args, r.stdout, r.stderr].join(" "),
    /synthetic-header|upstream.invalid|command=/,
  );
});

test("invalid settings or a missing or misdirected gateway fail before inference", t => {
  const { dir, run, write, config } = fixture(t);
  assert.equal(run({}, "adapter.cjs").status, 0);
  write(
    "external.json",
    JSON.stringify({ custom: { url: "http://example.org/mcp/custom", headers: {} } }),
  );
  for (const vars of [
    { CODEX_SUBSCRIPTION_MODEL: "--oss" },
    { CODEX_REASONING_EFFORT: 'high" --remote' },
    { CODEX_AGENTS_ENABLED: "yes" },
    { CODEX_AGENT_CONCURRENCY: "1.5" },
    { CODEX_SANDBOX: "danger-full-access" },
    { CODEX_SANDBOX: "read-only" },
    { GH_AW_MCP_CONFIG: config, GH_AW_TOOL_TIMEOUT: "0" },
    { GH_AW_MCP_CONFIG: config, GH_AW_STARTUP_TIMEOUT: "1,command='foo'" },
    { GH_AW_SAFE_OUTPUTS: "required" },
    { GH_AW_MCP_CONFIG: join(dir, "external.json") },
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

test("read-only sandbox bridges CODEX_EXEC_SERVER_URL through the broker and fails closed if missing", async t => {
  const { dir, root, env, run, invoked } = workspaceFixture(t);
  const execDir = join(dir, "exec-broker");
  mkdirSync(execDir);

  // Missing broker socket fails closed before invoking Codex
  const missing = run({ ...env, CODEX_SANDBOX: "read-only", CODEX_SUBSCRIPTION_EXEC: execDir });
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /Missing sandbox broker socket/);
  assert.ok(!existsSync(join(dir, "invoked")));

  // Mock broker + session socket inside a child process so spawnSync can drive it
  const sessionName = `s-${"a".repeat(32)}.sock`;
  const sessionServer = createServer(conn => {
    conn.on("data", data => conn.end(`ECHO:${data.toString("utf8")}`));
  });
  await new Promise<void>(r => sessionServer.listen(join(execDir, sessionName), r));
  t.after(() => sessionServer.close());

  let observedRequest = "";
  let controlClosed = false;
  const brokerServer = createServer(control => {
    control.on("data", chunk => {
      observedRequest += chunk.toString("utf8");
      if (observedRequest.includes("\n")) {
        const parsed = JSON.parse(observedRequest.trim());
        if (parsed.mode === "read-only" && parsed.workspace === root) {
          control.write(JSON.stringify({ ok: true, socket: sessionName }) + "\n");
        } else {
          control.end(JSON.stringify({ ok: false, error: "denied" }) + "\n");
        }
      }
    });
    control.on("close", () => {
      controlClosed = true;
    });
  });
  await new Promise<void>(r => brokerServer.listen(join(execDir, "broker.sock"), r));
  t.after(() => brokerServer.close());

  const child = new Promise<{ status: number | null; stderr: string; stdout: string }>(
    (resolve, reject) => {
      const proc = spawn(process.execPath, [join(dir, "engine.cjs")], {
        env: {
          HOME: dir,
          TMPDIR: dir,
          PATH: `${dir}:${process.env.PATH}`,
          RUNNER_TEMP: dir,
          GH_AW_PROMPT: join(dir, "prompt"),
          CODEX_SUBSCRIPTION_HOME: dir,
          ...env,
          CODEX_SANDBOX: "read-only",
          CODEX_SUBSCRIPTION_EXEC: execDir,
        },
      });
      let stdout = "",
        stderr = "";
      proc.stdout.on("data", (d: Buffer) => {
        stdout += d.toString("utf8");
      });
      proc.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
      proc.on("error", reject);
      proc.on("close", (status: number | null) => resolve({ status, stderr, stdout }));
    },
  );
  const res = await child;
  assert.equal(res.status, 0, res.stderr);
  const call = invoked();
  assert.match(call.execUrl, /^ws:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(call.execEcho, "ECHO:PING_EXEC");
  assert.ok(!call.args.includes("shell_tool"));
  assert.equal(call.args[call.args.indexOf("-s") + 1], "danger-full-access");
  assert.equal(call.args[call.args.indexOf("-C") + 1], root);
  assert.ok(call.args.some((a: string) => a.includes("GIT_OPTIONAL_LOCKS")));
  assert.match(call.bypass, /127\.0\.0\.1/);
  assert.equal(controlClosed, true);
});

test("internal PR review stages instructions strictly from the trusted base commit and masks PR agent paths", async t => {
  const { dir, root, env, run, commit, invoked } = workspaceFixture(t);
  const baseSha = env.GITHUB_SHA;
  // Simulate an untrusted PR commit that modifies AGENTS.md, adds AGENTS.override.md,
  // tampers with an existing skill, adds a new evil skill, and changes application code.
  writeFileSync(join(root, "AGENTS.md"), "PR_AGENTS_INJECTION");
  writeFileSync(join(root, "AGENTS.override.md"), "PR_OVERRIDE_INJECTION");
  writeFileSync(join(root, ".agents/skills/example/SKILL.md"), "PR_SKILL_INJECTION");
  mkdirSync(join(root, ".agents/skills/evil"), { recursive: true });
  writeFileSync(join(root, ".agents/skills/evil/SKILL.md"), "PR_EVIL_SKILL");
  writeFileSync(join(root, "app.ts"), "export const changed = true;\n");
  const headSha = commit();

  const prEnv = {
    ...env,
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_REF: "refs/pull/7/merge",
    GITHUB_SHA: headSha,
    CODEX_SUBSCRIPTION_PR_BASE_SHA: baseSha,
    CODEX_SUBSCRIPTION_PR_HEAD_SHA: headSha,
  };

  // 1. Without sandbox: cwd stays isolated (not root), instructions come strictly from baseSha
  const withoutSandbox = run(prEnv);
  assert.equal(withoutSandbox.status, 0, withoutSandbox.stderr);
  const firstCall = invoked();
  assert.notEqual(firstCall.cwd, root);
  assert.ok(firstCall.args.includes("project_doc_max_bytes=0"));
  assert.equal(firstCall.docText, "instructions");
  assert.deepEqual(firstCall.skillNames, ["example"]);
  assert.equal(firstCall.skillBody, "example");

  // 2. With read-only sandbox: broker receives maskAgentPaths=true, base instructions still used
  const execDir = join(dir, "pr-exec-broker");
  mkdirSync(execDir);
  const sessionName = `s-${"b".repeat(32)}.sock`;
  const sessionServer = createServer(conn =>
    conn.on("data", data => conn.end(`ECHO:${data.toString("utf8")}`)),
  );
  await new Promise<void>(r => sessionServer.listen(join(execDir, sessionName), r));
  t.after(() => sessionServer.close());

  let brokerPayload: { workspace?: string; mode?: string; maskAgentPaths?: boolean } | undefined;
  const brokerServer = createServer(control => {
    let buf = "";
    control.on("data", chunk => {
      buf += chunk.toString("utf8");
      if (!buf.includes("\n")) {
        return;
      }
      brokerPayload = JSON.parse(buf.trim());
      control.write(JSON.stringify({ ok: true, socket: sessionName }) + "\n");
    });
  });
  await new Promise<void>(r => brokerServer.listen(join(execDir, "broker.sock"), r));
  t.after(() => brokerServer.close());

  const sandboxRes = await new Promise<{ status: number | null; stderr: string }>(
    (resolve, reject) => {
      const proc = spawn(process.execPath, [join(dir, "engine.cjs")], {
        env: {
          HOME: dir,
          TMPDIR: dir,
          PATH: `${dir}:${process.env.PATH}`,
          RUNNER_TEMP: dir,
          GH_AW_PROMPT: join(dir, "prompt"),
          CODEX_SUBSCRIPTION_HOME: dir,
          ...prEnv,
          CODEX_SANDBOX: "read-only",
          CODEX_SUBSCRIPTION_EXEC: execDir,
        },
      });
      let stderr = "";
      proc.stderr.on("data", (d: Buffer) => {
        stderr += d.toString("utf8");
      });
      proc.on("error", reject);
      proc.on("close", (status: number | null) => resolve({ status, stderr }));
    },
  );
  assert.equal(sandboxRes.status, 0, sandboxRes.stderr);
  assert.deepEqual(brokerPayload, { workspace: root, mode: "read-only", maskAgentPaths: true });
  const secondCall = invoked();
  assert.equal(secondCall.cwd, root);
  assert.ok(secondCall.args.includes("project_doc_max_bytes=0"));
  assert.equal(secondCall.docText, "instructions");
  assert.deepEqual(secondCall.skillNames, ["example"]);
  assert.equal(secondCall.skillBody, "example");

  // 3. Reject fork PR (missing PR SHAs), pull_request_target, missing base commit, wrong HEAD, or symlinked PR agent path
  for (const override of [
    { CODEX_SUBSCRIPTION_PR_BASE_SHA: "" },
    { GITHUB_EVENT_NAME: "pull_request_target" },
    { CODEX_SUBSCRIPTION_PR_BASE_SHA: "0".repeat(40) },
    { CODEX_SUBSCRIPTION_PR_HEAD_SHA: "1".repeat(40) },
  ]) {
    assert.equal(run({ ...prEnv, ...override }).status, 1);
  }
  symlinkSync("/etc/passwd", join(root, ".codex"));
  assert.match(run(prEnv).stderr, /without symlinks/);
});

test("local preview reads a standalone workflow without checkout, file list or output schema", t => {
  const { dir, write } = fixture(t);
  write(
    "custom.md",
    "---\nengine: codex-subscription\nmodel: my-model\n---\nSummarize.\n---\nKeep this.",
  );
  const task = readTask(join(dir, "custom.md"));
  assert.equal(task.model, "my-model");
  assert.equal(task.prompt, "Summarize.\n---\nKeep this.");
});

test("review example grants read-only access to the staged inputs and stages any issue by default", t => {
  const doc = parse(readFileSync("docs/workflows/repository-review.md", "utf8").split("---\n")[1]);
  assert.equal(doc.on.workflow_dispatch.inputs.publish.default, false);
  assert.match(doc.if, /github\.event\.repository\.private == true/);
  assert.deepEqual(doc.permissions, { contents: "read" });
  assert.deepEqual(doc["mcp-servers"].workspace.mounts, [
    "${{ runner.temp }}/review-input:/workspace:ro",
  ]);
  assert.equal(doc.tools["cli-proxy"], false);
  assert.equal(doc["safe-outputs"]["create-issue"].max, 1);
  assert.equal(doc["safe-outputs"]["create-issue"].staged, "${{ inputs.publish != true }}");

  const dir = mkdtempSync(join(tmpdir(), "review-inputs-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stage = (root: string) => {
    const temp = join(dir, root);
    mkdirSync(temp);
    return spawnSync("bash", ["-c", doc.steps[0].run], {
      cwd: dir,
      env: { PATH: process.env.PATH, RUNNER_TEMP: temp },
      encoding: "utf8",
    });
  };
  const files = ["Dockerfile", "README.md", "docker-compose.yaml", "entrypoint.sh"];
  for (const name of [...files, ".env"]) {
    writeFileSync(join(dir, name), "fixture");
  }
  const result = stage("good");
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readdirSync(join(dir, "good/review-input")).sort(), files);
  rmSync(join(dir, "README.md"));
  symlinkSync(".env", join(dir, "README.md"));
  assert.equal(stage("symlink").status, 1);
  assert.ok(!existsSync(join(dir, "symlink/review-input/README.md")));
});
