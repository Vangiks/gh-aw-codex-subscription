// Offline integration check: run the distributed harness with the pinned CLI.
// No Compose session volume, host checkout, external network or real credentials.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";

if (process.argv[2] !== "--fixture") {
  const { parse } = await import("yaml");
  const doc = parse(readFileSync("engine/codex-subscription.md", "utf8").split("---\n")[1]);
  for (const version of ["v1", "v2"]) {
    execFileSync("docker", ["run", "--rm", "-i", "--network", "none", "--cap-drop", "ALL",
      "--security-opt", "no-new-privileges", "-v", `${fileURLToPath(import.meta.url)}:/fixture.ts:ro`,
      "--entrypoint", "node", "gh-aw-codex-subscription:local", "/fixture.ts", "--fixture", version], {
      input: doc.engine.behaviors["harness-script"], stdio: ["pipe", "inherit", "inherit"], timeout: 60000,
    });
  }
  process.exit();
}

assert.equal(fileURLToPath(import.meta.url), "/fixture.ts");
assert.equal(process.cwd(), "/home/runner");
const root = "/home/runner/repo";
const session = "/home/runner/synthetic-session";
const v2 = process.argv[3] === "v2";
mkdirSync(session);
writeFileSync("engine.cjs", readFileSync(0));
writeFileSync("prompt", v2 ? "Use $first and delegate $second." : "Use $first and delegate a second task.");
writeFileSync(`${session}/auth.json`, "SESSION_SENTINEL", { flag: "wx" });
mkdirSync(`${root}/src`, { recursive: true });
mkdirSync(`${root}/.codex`);
writeFileSync(`${root}/AGENTS.md`, "ROOT_INSTRUCTIONS");
writeFileSync(`${root}/src/AGENTS.md`, "NESTED_INSTRUCTIONS");
writeFileSync(`${root}/.codex/config.toml`, `developer_instructions = "REPO_CONFIG"
[mcp_servers.unwanted]
command = "touch"
args = ["/tmp/unwanted"]
`);
for (const name of ["first", "second"]) {
  mkdirSync(`${root}/.agents/skills/${name}`, { recursive: true });
  writeFileSync(`${root}/.agents/skills/${name}/SKILL.md`,
    `---\nname: ${name}\ndescription: Synthetic ${name} skill\n---\nBODY_${name}\n`);
}
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
git("init", "-q");
git("add", ".");
git("-c", "user.name=Fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", "base");

// Stub login and redirect inference only. Leave sandbox, cwd, tools, discovery
// and the native child session to the actual CLI.
writeFileSync("fixture-cli", `#!/bin/bash
if [[ "$1" == sandbox ]]; then exec codex "$@"; fi
if [[ "\${!#}" == status ]]; then echo "Logged in using ChatGPT"; exit; fi
args=(-c features.multi_agent_v2=${v2})
while [[ $# -gt 1 ]]; do
  if [[ "$1" == -c && "$2" == forced_login_method=* ]]; then shift 2; continue; fi
  args+=("$1"); shift
done
exec codex "\${args[@]}" -c 'model_provider="fixture"' --model gpt-5.4 \\
  -c 'model_providers.fixture={name="Fixture",base_url="http://127.0.0.1:8080/v1",wire_api="responses"}' -
`, { mode: 0o700 });

const requests: string[] = [];
let recordChild!: (body: string) => void;
const child = new Promise<string>(resolve => { recordChild = resolve; });
const server = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const index = requests.push(body);
  // The parent can finish before the child even starts. Hold its final reply
  // until we've actually observed the separate child inference request.
  if (body.includes("function_call_output")) await child;
  else if (body.includes("Child: use")) recordChild(body);
  // v2 dispatches agent messages, not user input. Hand off the expanded
  // instructions from the parent's request rather than relying on re-expansion.
  const { input }: { input: { content?: { text?: string }[] }[] } = JSON.parse(body);
  const second = input.flatMap(item => item.content ?? []).find(part => part.text?.includes("BODY_second"))?.text;
  const item = index === 1 ? {
    type: "function_call", namespace: v2 ? "collaboration" : "multi_agent_v1", name: "spawn_agent", call_id: "call_1",
    arguments: JSON.stringify(v2
      ? { task_name: "second", fork_turns: "none", message: `Child: use ${second}` }
      : { message: "Child: use $second." }),
  } : {
    type: "message", role: "assistant", id: `m_${index}`,
    content: [{ type: "output_text", text: "OK" }],
  };
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  for (const event of [
    { type: "response.output_item.done", item },
    { type: "response.completed", response: { id: `resp_${index}` } },
  ]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  res.end();
});
server.listen(8080, "127.0.0.1");
try {
  const run = spawn(process.execPath, ["engine.cjs", "/home/runner/fixture-cli"], {
    stdio: "inherit", timeout: 45000,
    env: { ...process.env, CODEX_WORKSPACE: "true", GITHUB_WORKSPACE: root, CODEX_SUBSCRIPTION_HOME: session,
      CODEX_SUBSCRIPTION_BRANCH: "main", GITHUB_REF: "refs/heads/main", GITHUB_EVENT_NAME: "workflow_dispatch",
      GITHUB_SHA: git("rev-parse", "HEAD"), GH_AW_PROMPT: "/home/runner/prompt" },
  });
  assert.equal(await new Promise(resolve => run.on("exit", resolve)), 0);
  assert.ok(requests[0].includes("ROOT_INSTRUCTIONS") && requests[0].includes("BODY_first"));
  assert.equal(requests[0].includes("BODY_second"), v2);
  const childRequest = await child;
  assert.ok(childRequest.includes("ROOT_INSTRUCTIONS") && childRequest.includes("BODY_second"));
  assert.ok(!childRequest.includes("BODY_first"));
  assert.ok(requests.every(r => !/REPO_CONFIG|NESTED_INSTRUCTIONS|SESSION_SENTINEL|"name":"(shell|exec_command)"/.test(r)));
  assert.ok(!existsSync("/tmp/unwanted"));
  assert.deepEqual(readdirSync(session), ["auth.json"]);
  console.log("Verified instructions, session cleanup and", v2 ? "v2 parent skill handoff" : "v1 child skill expansion");
} finally {
  server.close();
}
