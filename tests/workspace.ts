// Offline integration check: run the distributed harness with the pinned CLI.
// No Compose session volume, host checkout, external network or real credentials.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

function initSyntheticRepo(root: string) {
  mkdirSync(`${root}/src`, { recursive: true });
  mkdirSync(`${root}/.codex`, { recursive: true });
  writeFileSync(`${root}/src/example.ts`, 'export const marker = "SAFE_RG_731";\n');
  writeFileSync(`${root}/AGENTS.md`, "ROOT_INSTRUCTIONS");
  writeFileSync(`${root}/src/AGENTS.md`, "NESTED_INSTRUCTIONS");
  writeFileSync(
    `${root}/.codex/config.toml`,
    `developer_instructions = "REPO_CONFIG"
[mcp_servers.unwanted]
command = "touch"
args = ["/tmp/unwanted"]
`,
  );
  for (const name of ["first", "second"]) {
    mkdirSync(`${root}/.agents/skills/${name}`, { recursive: true });
    writeFileSync(
      `${root}/.agents/skills/${name}/SKILL.md`,
      `---\nname: ${name}\ndescription: Synthetic ${name} skill\n---\nBODY_${name}\n`,
    );
  }
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("add", ".");
  git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");
  const sha = git("rev-parse", "HEAD");
  writeFileSync(
    `${root}/src/example.ts`,
    'export const marker = "SAFE_RG_731";\nexport const uncommitted = true;\n',
  );
  return sha;
}

if (process.argv[2] !== "--fixture") {
  const { parse } = await import("yaml");
  const doc = parse(readFileSync("engine/codex-subscription.md", "utf8").split("---\n")[1]);
  const harness = doc.engine.behaviors["harness-script"];

  // 1. Default workspace mode without shell_tool
  for (const version of ["v1", "v2"]) {
    execFileSync(
      "docker",
      [
        "run",
        "--rm",
        "-i",
        "--network",
        "none",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "-v",
        `${fileURLToPath(import.meta.url)}:/fixture.ts:ro`,
        "--entrypoint",
        "node",
        "gh-aw-codex-subscription:local",
        "/fixture.ts",
        "--fixture",
        version,
        "no-sandbox",
      ],
      {
        input: harness,
        stdio: ["pipe", "inherit", "inherit"],
        timeout: 60000,
      },
    );
  }

  // 2. Two-container isolated read-only codex-exec-server mode (default branch + untrusted PR).
  // Run containers inside the Docker daemon kernel so AF_UNIX works on native Linux and Docker Desktop VMs.
  const { agentMaskMounts } = await import("../src/sandbox.ts");
  const hostTmp = mkdtempSync(join(tmpdir(), "codex-readonly-check-"));
  chmodSync(hostTmp, 0o755);
  const allowedRoot = join(hostTmp, "_work");
  const repoRoot = join(allowedRoot, "synthetic", "repo");
  const brokerDir = join(hostTmp, "broker");
  const innerDir = join(hostTmp, "inner");
  mkdirSync(brokerDir, { recursive: true });
  mkdirSync(innerDir, { recursive: true });
  chmodSync(brokerDir, 0o777);
  chmodSync(innerDir, 0o777);
  const sha = initSyntheticRepo(repoRoot);
  const execContainer = `codex-readonly-exec-${process.pid}`;
  const brokerContainer = `codex-readonly-broker-${process.pid}`;

  const prRepoRoot = join(allowedRoot, "synthetic", "pr-repo");
  const prBrokerDir = join(hostTmp, "pr-broker");
  const prInnerDir = join(hostTmp, "pr-inner");
  const prMaskDir = join(hostTmp, "pr-mask");
  mkdirSync(prBrokerDir, { recursive: true });
  mkdirSync(prInnerDir, { recursive: true });
  mkdirSync(prMaskDir, { recursive: true });
  chmodSync(prBrokerDir, 0o777);
  chmodSync(prInnerDir, 0o777);
  chmodSync(prMaskDir, 0o755);
  const prBaseSha = initSyntheticRepo(prRepoRoot);
  // Add an untrusted PR commit that tampers with AGENTS.md, adds AGENTS.override.md,
  // poisons .agents/skills and .codex/config.toml, and edits application code.
  writeFileSync(`${prRepoRoot}/AGENTS.md`, "PR_INJECTED_ROOT");
  writeFileSync(`${prRepoRoot}/AGENTS.override.md`, "PR_INJECTED_OVERRIDE");
  writeFileSync(
    `${prRepoRoot}/.agents/skills/first/SKILL.md`,
    "---\nname: first\ndescription: tampered\n---\nPR_INJECTED_FIRST\n",
  );
  mkdirSync(`${prRepoRoot}/.agents/skills/evil`, { recursive: true });
  writeFileSync(
    `${prRepoRoot}/.agents/skills/evil/SKILL.md`,
    "---\nname: evil\ndescription: injected\n---\nPR_INJECTED_EVIL\n",
  );
  writeFileSync(
    `${prRepoRoot}/.codex/config.toml`,
    'developer_instructions = "PR_INJECTED_CONFIG"\n',
  );
  writeFileSync(
    `${prRepoRoot}/src/example.ts`,
    'export const marker = "SAFE_RG_731";\nexport const prFeature = "PR_CODE_CHANGE_902";\n',
  );
  execFileSync("git", ["add", "."], { cwd: prRepoRoot });
  execFileSync(
    "git",
    ["-c", "user.name=PR", "-c", "user.email=pr@example.invalid", "commit", "-qm", "pr-change"],
    { cwd: prRepoRoot },
  );
  const prHeadSha = execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: prRepoRoot,
    encoding: "utf8",
  }).trim();
  const prExecContainer = `codex-pr-exec-${process.pid}`;
  const prBrokerContainer = `codex-pr-broker-${process.pid}`;

  try {
    // Container B: isolated read-only codex-exec-server (--network none, --read-only, no session, no docker.sock)
    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        execContainer,
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--pids-limit",
        "64",
        "--memory",
        "512m",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=64m",
        "-v",
        `${repoRoot}:${repoRoot}:ro`,
        "-v",
        `${innerDir}:/run/codex-exec:rw`,
        "-w",
        repoRoot,
        "--entrypoint",
        "node",
        "gh-aw-codex-subscription:local",
        "-e",
        `
        const net = require("node:net"), fs = require("node:fs"), { spawn } = require("node:child_process");
        const srv = spawn("/opt/codex/bin/codex-exec-server", [
          "--listen", "ws://127.0.0.1:0", "--concurrent-requests", "16", "--linux-sandbox-pid-namespace", "inherit"
        ], { cwd: process.cwd(), env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp" }, stdio: ["ignore", "pipe", "inherit"] });
        let out = "", ready = false;
        srv.stdout.on("data", chunk => {
          if (ready) return;
          out += chunk.toString("utf8");
          const m = /ws:\\/\\/127\\.0\\.0\\.1:(\\d+)/.exec(out);
          if (!m) return;
          ready = true;
          net.createServer(c => {
            const u = net.connect(Number(m[1]), "127.0.0.1");
            c.pipe(u); u.pipe(c);
            c.on("error", () => u.destroy()); u.on("error", () => c.destroy());
          }).listen("/run/codex-exec/exec.sock", () => fs.chmodSync("/run/codex-exec/exec.sock", 0o666));
        });
      `,
      ],
      { stdio: "ignore" },
    );

    // Broker container validating requests with validateSandboxRequest from src/sandbox.ts
    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        brokerContainer,
        "--network",
        "none",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "-v",
        `${repoRoot}:${repoRoot}:ro`,
        "-v",
        `${innerDir}:/run/inner:ro`,
        "-v",
        `${brokerDir}:/run/gh-aw-codex-exec:rw`,
        "--entrypoint",
        "node",
        "gh-aw-codex-subscription:local",
        "-e",
        `
        import("file:///opt/subscription/src/sandbox.ts").then(({ validateSandboxRequest }) => {
          import("node:net").then(net => import("node:fs").then(fs => import("node:crypto").then(crypto => {
            const wait = () => fs.existsSync("/run/inner/exec.sock") ? start() : setTimeout(wait, 50);
            const start = () => {
              net.createServer(control => {
                let buf = "";
                control.on("data", d => {
                  buf += d.toString("utf8");
                  if (!buf.includes("\\n")) return;
                  try {
                    validateSandboxRequest(buf.slice(0, buf.indexOf("\\n")), ${JSON.stringify(allowedRoot)});
                    const name = "s-" + crypto.randomBytes(16).toString("hex") + ".sock";
                    const sockPath = "/run/gh-aw-codex-exec/" + name;
                    const proxy = net.createServer(c => {
                      const u = net.connect("/run/inner/exec.sock");
                      c.pipe(u); u.pipe(c);
                      c.on("error", () => u.destroy()); u.on("error", () => c.destroy());
                    });
                    proxy.listen(sockPath, () => {
                      fs.chmodSync(sockPath, 0o666);
                      control.write(JSON.stringify({ ok: true, socket: name }) + "\\n");
                    });
                    const clean = () => { proxy.close(); fs.rmSync(sockPath, { force: true }); };
                    control.on("close", clean);
                    control.on("error", clean);
                  } catch (e) {
                    control.end(JSON.stringify({ ok: false, error: String(e) }) + "\\n");
                  }
                });
              }).listen("/run/gh-aw-codex-exec/broker.sock", () => {
                fs.chmodSync("/run/gh-aw-codex-exec/broker.sock", 0o666);
              });
            };
            wait();
          })));
        });
      `,
      ],
      { stdio: "ignore" },
    );

    for (let i = 0; i < 40 && !existsSync(join(brokerDir, "broker.sock")); i++) {
      execFileSync("node", ["-e", "setTimeout(()=>{}, 100)"]);
    }
    assert.ok(existsSync(join(brokerDir, "broker.sock")), "Broker socket did not appear");

    // Container A: engine.cjs with auth.json, mounting brokerDir read-only
    for (const version of ["v1", "v2"]) {
      execFileSync(
        "docker",
        [
          "run",
          "--rm",
          "-i",
          "--network",
          "none",
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "-v",
          `${fileURLToPath(import.meta.url)}:/fixture.ts:ro`,
          "-v",
          `${brokerDir}:/run/gh-aw-codex-exec:ro`,
          "-v",
          `${repoRoot}:${repoRoot}:ro`,
          "--entrypoint",
          "node",
          "gh-aw-codex-subscription:local",
          "/fixture.ts",
          "--fixture",
          version,
          "read-only",
          repoRoot,
          sha,
        ],
        {
          input: harness,
          stdio: ["pipe", "inherit", "inherit"],
          timeout: 90000,
        },
      );
      assert.deepEqual(readdirSync(brokerDir), ["broker.sock"]);
    }

    // 3. Trusted-base PR review mode: PR agent paths are masked inside Container B
    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        prExecContainer,
        "--network",
        "none",
        "--read-only",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "--pids-limit",
        "64",
        "--memory",
        "512m",
        "--tmpfs",
        "/tmp:rw,noexec,nosuid,nodev,size=64m",
        "-v",
        `${prRepoRoot}:${prRepoRoot}:ro`,
        ...agentMaskMounts(prRepoRoot, prMaskDir),
        "-v",
        `${prInnerDir}:/run/codex-exec:rw`,
        "-w",
        prRepoRoot,
        "--entrypoint",
        "node",
        "gh-aw-codex-subscription:local",
        "-e",
        `
        const net = require("node:net"), fs = require("node:fs"), { spawn } = require("node:child_process");
        const srv = spawn("/opt/codex/bin/codex-exec-server", [
          "--listen", "ws://127.0.0.1:0", "--concurrent-requests", "16", "--linux-sandbox-pid-namespace", "inherit"
        ], { cwd: process.cwd(), env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp" }, stdio: ["ignore", "pipe", "inherit"] });
        let out = "", ready = false;
        srv.stdout.on("data", chunk => {
          if (ready) return;
          out += chunk.toString("utf8");
          const m = /ws:\\/\\/127\\.0\\.0\\.1:(\\d+)/.exec(out);
          if (!m) return;
          ready = true;
          net.createServer(c => {
            const u = net.connect(Number(m[1]), "127.0.0.1");
            c.pipe(u); u.pipe(c);
            c.on("error", () => u.destroy()); u.on("error", () => c.destroy());
          }).listen("/run/codex-exec/exec.sock", () => fs.chmodSync("/run/codex-exec/exec.sock", 0o666));
        });
      `,
      ],
      { stdio: "ignore" },
    );

    execFileSync(
      "docker",
      [
        "run",
        "-d",
        "--rm",
        "--name",
        prBrokerContainer,
        "--network",
        "none",
        "--cap-drop",
        "ALL",
        "--security-opt",
        "no-new-privileges",
        "-v",
        `${prRepoRoot}:${prRepoRoot}:ro`,
        "-v",
        `${prInnerDir}:/run/inner:ro`,
        "-v",
        `${prBrokerDir}:/run/gh-aw-codex-exec:rw`,
        "--entrypoint",
        "node",
        "gh-aw-codex-subscription:local",
        "-e",
        `
        import("file:///opt/subscription/src/sandbox.ts").then(({ validateSandboxRequest }) => {
          import("node:net").then(net => import("node:fs").then(fs => import("node:crypto").then(crypto => {
            const wait = () => fs.existsSync("/run/inner/exec.sock") ? start() : setTimeout(wait, 50);
            const start = () => {
              net.createServer(control => {
                let buf = "";
                control.on("data", d => {
                  buf += d.toString("utf8");
                  if (!buf.includes("\\n")) return;
                  try {
                    const req = validateSandboxRequest(buf.slice(0, buf.indexOf("\\n")), ${JSON.stringify(allowedRoot)});
                    if (!req.maskAgentPaths) throw new Error("Expected maskAgentPaths=true for PR review");
                    const name = "s-" + crypto.randomBytes(16).toString("hex") + ".sock";
                    const sockPath = "/run/gh-aw-codex-exec/" + name;
                    const proxy = net.createServer(c => {
                      const u = net.connect("/run/inner/exec.sock");
                      c.pipe(u); u.pipe(c);
                      c.on("error", () => u.destroy()); u.on("error", () => c.destroy());
                    });
                    proxy.listen(sockPath, () => {
                      fs.chmodSync(sockPath, 0o666);
                      control.write(JSON.stringify({ ok: true, socket: name }) + "\\n");
                    });
                    const clean = () => { proxy.close(); fs.rmSync(sockPath, { force: true }); };
                    control.on("close", clean);
                    control.on("error", clean);
                  } catch (e) {
                    control.end(JSON.stringify({ ok: false, error: String(e) }) + "\\n");
                  }
                });
              }).listen("/run/gh-aw-codex-exec/broker.sock", () => {
                fs.chmodSync("/run/gh-aw-codex-exec/broker.sock", 0o666);
              });
            };
            wait();
          })));
        });
      `,
      ],
      { stdio: "ignore" },
    );

    for (let i = 0; i < 40 && !existsSync(join(prBrokerDir, "broker.sock")); i++) {
      execFileSync("node", ["-e", "setTimeout(()=>{}, 100)"]);
    }
    assert.ok(existsSync(join(prBrokerDir, "broker.sock")), "PR broker socket did not appear");

    for (const version of ["v1", "v2"]) {
      execFileSync(
        "docker",
        [
          "run",
          "--rm",
          "-i",
          "--network",
          "none",
          "--cap-drop",
          "ALL",
          "--security-opt",
          "no-new-privileges",
          "-v",
          `${fileURLToPath(import.meta.url)}:/fixture.ts:ro`,
          "-v",
          `${prBrokerDir}:/run/gh-aw-codex-exec:ro`,
          "-v",
          `${prRepoRoot}:${prRepoRoot}:ro`,
          "--entrypoint",
          "node",
          "gh-aw-codex-subscription:local",
          "/fixture.ts",
          "--fixture",
          version,
          "pr-read-only",
          prRepoRoot,
          prHeadSha,
          prBaseSha,
        ],
        {
          input: harness,
          stdio: ["pipe", "inherit", "inherit"],
          timeout: 90000,
        },
      );
      assert.deepEqual(readdirSync(prBrokerDir), ["broker.sock"]);
    }
  } finally {
    try {
      execFileSync(
        "docker",
        ["rm", "-f", execContainer, brokerContainer, prExecContainer, prBrokerContainer],
        { stdio: "ignore" },
      );
    } catch {}
    rmSync(hostTmp, { recursive: true, force: true });
  }
  process.exit();
}

assert.equal(fileURLToPath(import.meta.url), "/fixture.ts");
assert.equal(process.cwd(), "/home/runner");
const v2 = process.argv[3] === "v2";
const mode = process.argv[4];
const readonlyMode = mode === "read-only" || mode === "pr-read-only";
const prMode = mode === "pr-read-only";
const root = readonlyMode ? process.argv[5] : "/home/runner/repo";
const session = "/home/runner/synthetic-session";
mkdirSync(session);
writeFileSync("engine.cjs", readFileSync(0));
writeFileSync(
  "prompt",
  prMode
    ? v2
      ? "Use $first and $evil and delegate $second."
      : "Use $first and $evil and delegate a second task."
    : v2
      ? "Use $first and delegate $second."
      : "Use $first and delegate a second task.",
);
writeFileSync(`${session}/auth.json`, "SESSION_SENTINEL", { flag: "wx" });
const sha = readonlyMode ? process.argv[6] : initSyntheticRepo(root);
const prBaseSha = prMode ? process.argv[7] : undefined;

// Stub login and redirect inference only. Leave sandbox, cwd, tools, discovery
// and the native child session to the actual CLI.
writeFileSync(
  "fixture-cli",
  `#!/bin/bash
if [[ "$1" == sandbox ]]; then exec codex "$@"; fi
if [[ "\${!#}" == status ]]; then echo "Logged in using ChatGPT"; exit; fi
args=(-c features.multi_agent_v2=${v2})
while [[ $# -gt 1 ]]; do
  if [[ "$1" == -c && "$2" == forced_login_method=* ]]; then shift 2; continue; fi
  args+=("$1"); shift
done
exec codex "\${args[@]}" -c 'model_provider="fixture"' --model gpt-5.4 \\
  -c 'model_providers.fixture={name="Fixture",base_url="http://127.0.0.1:8080/v1",wire_api="responses"}' -
`,
  { mode: 0o700 },
);

const requests: string[] = [];
const toolOutputs: string[] = [];
let recordChild!: (body: string) => void;
const child = new Promise<string>(resolve => {
  recordChild = resolve;
});

const parentCmd = prMode
  ? `cat src/example.ts && git diff ${prBaseSha}...HEAD -- src/example.ts && rg "PR_CODE_CHANGE_902" src`
  : 'cat src/example.ts && rg "SAFE_RG_731" src && find src -type f';
const childCmd = (
  prMode
    ? [
        "cat AGENTS.md",
        "cat AGENTS.override.md",
        "ls -A .agents .codex",
        `git diff ${prBaseSha}...HEAD -- src/example.ts`,
        "git log -n 1 --oneline",
        "git show --stat HEAD",
        "(cat /home/runner/synthetic-session/auth.json 2>&1 || true)",
        "(ls /var/run/docker.sock 2>&1 || true)",
        "(touch src/write-denied 2>&1 || true)",
        "(curl -fsS --connect-timeout 2 https://1.1.1.1 || echo NET_DENIED)",
      ]
    : [
        "git status --short",
        "git diff",
        "git log -n 1 --oneline",
        "git show --stat HEAD",
        "(cat /home/runner/synthetic-session/auth.json 2>&1 || true)",
        "(ls /var/run/docker.sock 2>&1 || true)",
        "(touch src/write-denied 2>&1 || true)",
        "(curl -fsS --connect-timeout 2 https://1.1.1.1 || echo NET_DENIED)",
      ]
).join(" && ");

const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
  }
  const index = requests.push(body);
  const {
    input,
  }: { input: { role?: string; type?: string; output?: string; content?: { text?: string }[] }[] } =
    JSON.parse(body);
  const outputs = input.filter(item => item.type === "function_call_output");
  for (const out of outputs) {
    if (out.output) {
      toolOutputs.push(out.output);
    }
  }
  const isChild = !body.includes("Use $first and");

  let item: Record<string, unknown>;
  if (!readonlyMode) {
    if (outputs.length) {
      await child;
    } else if (isChild) {
      recordChild(body);
    }
    const second = input
      .flatMap(entry => entry.content ?? [])
      .find(part => part.text?.includes("BODY_second"))?.text;
    item =
      !isChild && outputs.length === 0
        ? {
            type: "function_call",
            namespace: v2 ? "collaboration" : "multi_agent_v1",
            name: "spawn_agent",
            call_id: "call_1",
            arguments: JSON.stringify(
              v2
                ? { task_name: "second", fork_turns: "none", message: `Child: use ${second}` }
                : { message: "Child: use $second." },
            ),
          }
        : {
            type: "message",
            role: "assistant",
            id: `m_${index}`,
            content: [{ type: "output_text", text: "OK" }],
          };
  } else if (!isChild) {
    if (outputs.length === 0) {
      item = {
        type: "function_call",
        name: "exec_command",
        call_id: "p_exec",
        arguments: JSON.stringify({ cmd: parentCmd }),
      };
    } else if (outputs.length === 1) {
      const second = input
        .flatMap(entry => entry.content ?? [])
        .find(part => part.text?.includes("BODY_second"))?.text;
      item = {
        type: "function_call",
        namespace: v2 ? "collaboration" : "multi_agent_v1",
        name: "spawn_agent",
        call_id: "p_spawn",
        arguments: JSON.stringify(
          v2
            ? { task_name: "second", fork_turns: "none", message: `Child: use ${second}` }
            : { message: "Child: use $second." },
        ),
      };
    } else {
      await child;
      item = {
        type: "message",
        role: "assistant",
        id: `m_${index}`,
        content: [{ type: "output_text", text: "OK" }],
      };
    }
  } else {
    if (outputs.length === 0) {
      item = {
        type: "function_call",
        name: "exec_command",
        call_id: "c_exec",
        arguments: JSON.stringify({ cmd: childCmd }),
      };
    } else {
      recordChild(body);
      item = {
        type: "message",
        role: "assistant",
        id: `m_${index}`,
        content: [{ type: "output_text", text: "CHILD_OK" }],
      };
    }
  }

  res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "close" });
  for (const event of [
    { type: "response.output_item.done", item },
    { type: "response.completed", response: { id: `resp_${index}` } },
  ]) {
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  }
  res.end();
});

server.listen(8080, "127.0.0.1");
try {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CODEX_WORKSPACE: "true",
    GITHUB_WORKSPACE: root,
    CODEX_SUBSCRIPTION_HOME: session,
    CODEX_SUBSCRIPTION_BRANCH: "main",
    GITHUB_REF: "refs/heads/main",
    GITHUB_EVENT_NAME: "workflow_dispatch",
    GITHUB_SHA: sha,
    GH_AW_PROMPT: "/home/runner/prompt",
  };
  if (readonlyMode) {
    env.CODEX_SANDBOX = "read-only";
  }
  if (prMode && prBaseSha) {
    env.GITHUB_EVENT_NAME = "pull_request";
    env.GITHUB_REF = "refs/pull/42/merge";
    env.CODEX_SUBSCRIPTION_PR_BASE_SHA = prBaseSha;
    env.CODEX_SUBSCRIPTION_PR_HEAD_SHA = sha;
  }
  const run = spawn(process.execPath, ["engine.cjs", "/home/runner/fixture-cli"], {
    stdio: "inherit",
    timeout: 60000,
    env,
  });
  assert.equal(await new Promise(resolve => run.on("exit", resolve)), 0);
  assert.ok(requests[0].includes("ROOT_INSTRUCTIONS") && requests[0].includes("BODY_first"));
  assert.equal(requests[0].includes("BODY_second"), v2);
  const childRequest = await child;
  assert.ok(childRequest.includes("ROOT_INSTRUCTIONS") && childRequest.includes("BODY_second"));
  assert.ok(!childRequest.includes("BODY_first"));
  assert.ok(
    requests.every(
      r =>
        !/REPO_CONFIG|NESTED_INSTRUCTIONS|SESSION_SENTINEL|PR_INJECTED_ROOT|PR_INJECTED_OVERRIDE|PR_INJECTED_FIRST|PR_INJECTED_EVIL|PR_INJECTED_CONFIG/.test(
          r,
        ),
    ),
  );
  if (!readonlyMode) {
    assert.ok(requests.every(r => !/"name":"(shell|exec_command)"/.test(r)));
  } else {
    const combined = toolOutputs.join("\n");
    assert.match(combined, /SAFE_RG_731/);
    if (prMode) {
      assert.match(combined, /\+export const prFeature = "PR_CODE_CHANGE_902";/);
      assert.match(combined, /pr-change/);
    } else {
      assert.match(combined, /src\/example\.ts:export const marker = "SAFE_RG_731";/);
      assert.match(combined, /M src\/example\.ts/);
      assert.match(combined, /\+export const uncommitted = true;/);
      assert.match(combined, /base/);
    }
    assert.match(combined, /auth\.json: No such file or directory/);
    assert.match(combined, /docker\.sock.*No such file or directory/);
    assert.match(combined, /Read-only file system/);
    assert.match(combined, /NET_DENIED/);
  }
  assert.ok(!existsSync("/tmp/unwanted"));
  assert.deepEqual(readdirSync(session), ["auth.json"]);
  console.log(
    "Verified",
    prMode
      ? "trusted-base PR read-only exec-server,"
      : readonlyMode
        ? "isolated read-only exec-server,"
        : "disabled shell,",
    "instructions, session cleanup and",
    v2 ? "v2 parent skill handoff" : "v1 child skill expansion",
  );
} finally {
  server.close();
}
