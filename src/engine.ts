// Embedded in the shared Markdown as CommonJS. Only Node built-ins are available.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const sessionHome = "/var/lib/gh-aw-codex";
export const fileAuth = ["-c", 'cli_auth_credentials_store="file"'];

export interface Task {
  prompt: string;
  model?: string;
  effort?: string;
  verbosity?: string;
  agentsEnabled?: boolean;
  agentConcurrency?: number;
}

function positiveInteger(value: string | undefined, name: string) {
  if (value === undefined || value === "") return undefined;
  const number = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return number;
}

export function taskFromWorkflow(prompt: string, vars: NodeJS.ProcessEnv): Task {
  if (!prompt.trim()) throw new Error("Missing workflow instructions");
  const enabled = vars.CODEX_AGENTS_ENABLED;
  if (enabled !== undefined && enabled !== "true" && enabled !== "false") {
    throw new Error("CODEX_AGENTS_ENABLED must be true or false");
  }
  return {
    prompt,
    model: vars.CODEX_SUBSCRIPTION_MODEL,
    effort: vars.CODEX_REASONING_EFFORT,
    verbosity: vars.CODEX_VERBOSITY,
    agentsEnabled: enabled === undefined ? undefined : enabled === "true",
    agentConcurrency: positiveInteger(vars.CODEX_AGENT_CONCURRENCY, "CODEX_AGENT_CONCURRENCY"),
  };
}

function codexEnv(home: string): NodeJS.ProcessEnv {
  // Preserve AWF egress settings, not GitHub tokens, provider overrides or API keys.
  const env: NodeJS.ProcessEnv = { CODEX_HOME: home, PATH: process.env.PATH };
  for (const key of ["HOME", "HTTPS_PROXY", "https_proxy", "SSL_CERT_FILE", "CODEX_CA_CERTIFICATE"]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

export function checkLogin(home: string, cwd: string, command = "codex") {
  const status = spawnSync(command, [...fileAuth, "login", "status"], {
    env: codexEnv(home), cwd, encoding: "utf8", timeout: 15000,
  });
  if (status.error) throw status.error;
  if (status.status !== 0 || !/^Logged in using ChatGPT$/m.test(status.stdout + status.stderr)) {
    throw new Error("ChatGPT login required. Run pnpm run login.");
  }
}

function mcpConfig(path: string, env: NodeJS.ProcessEnv) {
  const servers = JSON.parse(readFileSync(path, "utf8"));
  if (!servers || typeof servers !== "object" || Array.isArray(servers) || !Object.keys(servers).length) {
    throw new Error("Missing native MCP servers. Use tools.cli-proxy: false.");
  }
  const bypass = new Set(["127.0.0.1", "localhost"]);
  const entries = [];
  const startup = positiveInteger(process.env.GH_AW_STARTUP_TIMEOUT, "tools.startup-timeout");
  const timeout = positiveInteger(process.env.GH_AW_TOOL_TIMEOUT, "tools.timeout");
  let index = 0;
  for (const [name, server] of Object.entries(servers) as [string, { url: string; headers: Record<string, string> }][]) {
    if (!/^[\w-]+$/.test(name)) throw new Error("Invalid gateway server name");
    const url = new URL(server.url);
    if (url.protocol !== "http:" || !["awmg-mcpg", "172.30.0.1"].includes(url.hostname) ||
        url.username || url.password || url.search || url.hash || url.pathname !== `/mcp/${name}`) {
      throw new Error("Expected an internal gh-aw gateway endpoint");
    }
    bypass.add(url.hostname);
    const headers = [];
    for (const [key, value] of Object.entries(server.headers)) {
      if (!/^[\w-]+$/.test(key) || typeof value !== "string" || /[\r\n]/.test(value)) {
        throw new Error("Invalid gateway header");
      }
      // Only references go into argv. Values never enter the prompt or config.toml.
      const variable = `CODEX_GATEWAY_HEADER_${index++}`;
      env[variable] = value;
      headers.push(`${JSON.stringify(key)}=${JSON.stringify(variable)}`);
    }
    // Non-interactive Codex cannot prompt. Only the gateway can expose tools;
    // gh-aw enforces the workflow's allowlists and Safe Outputs policies.
    const options = [
      `url=${JSON.stringify(url.href)}`, "required=true", 'default_tools_approval_mode="approve"',
      `env_http_headers={${headers.join(",")}}`,
    ];
    if (startup) options.push(`startup_timeout_sec=${startup}`);
    if (timeout) options.push(`tool_timeout_sec=${timeout}`);
    entries.push(`${JSON.stringify(name)}={${options.join(",")}}`);
  }
  env.NO_PROXY = env.no_proxy = [...bypass].join(",");
  return `mcp_servers={${entries.join(",")}}`;
}

export function execute(task: Task, home: string, gatewayPath?: string, command = "codex"): string {
  const env = codexEnv(home);
  const args = [
    ...fileAuth, "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
    "--disable", "shell_tool", "--disable", "view_image", "--disable", "hooks",
    "--disable", "plugins", "--disable", "apps", "--disable", "skill_mcp_dependency_install",
    "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0",
    "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"',
    "-c", 'default_permissions="gateway"',
    "-c", `permissions.gateway.filesystem={":minimal"="read",":workspace_roots"="read",${JSON.stringify(home)}="deny"}`,
    "-c", 'shell_environment_policy.inherit="none"',
  ];
  if (task.model) {
    if (typeof task.model !== "string" || !/^\w[\w.-]*$/.test(task.model)) throw new Error("Expected a native Codex model ID");
    args.push("--model", task.model);
  }
  if (task.effort) {
    if (!["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(task.effort)) {
      throw new Error("Invalid CODEX_REASONING_EFFORT");
    }
    args.push("-c", `model_reasoning_effort="${task.effort}"`);
  }
  if (task.verbosity) {
    if (!["low", "medium", "high"].includes(task.verbosity)) throw new Error("Invalid CODEX_VERBOSITY");
    args.push("-c", `model_verbosity="${task.verbosity}"`);
  }
  if (task.agentsEnabled !== undefined) args.push("-c", `agents.enabled=${task.agentsEnabled}`);
  if (task.agentConcurrency) args.push("-c", `agents.max_concurrent_threads_per_session=${task.agentConcurrency}`);
  if (gatewayPath) args.push("-c", mcpConfig(gatewayPath, env));

  // Workspace access is delegated to the workflow's external MCP servers.
  // The CLI cannot load repository config, shell commands or hooks from a checkout.
  const cwd = mkdtempSync(join(tmpdir(), "codex-subscription-"));
  try {
    checkLogin(home, cwd, command);
    const minutes = Number(process.env.GH_AW_TIMEOUT_MINUTES || 5);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 360) throw new Error("Invalid workflow timeout");
    const result = spawnSync(command, [...args, "-"], {
      cwd, env, input: task.prompt, encoding: "utf8", timeout: minutes * 60000,
      stdio: ["pipe", "pipe", "ignore"],
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Codex failed: ${result.signal || result.status}`);
    const answer = result.stdout.trim();
    if (!answer) throw new Error("Codex returned an empty response");
    return answer;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

export function runWorkflow() {
  const { GH_AW_PROMPT, GH_AW_MCP_CONFIG, GH_AW_SAFE_OUTPUTS, CODEX_SUBSCRIPTION_HOME } = process.env;
  if (!GH_AW_PROMPT || !CODEX_SUBSCRIPTION_HOME) throw new Error("Missing gh-aw prompt or Codex home");
  if (GH_AW_SAFE_OUTPUTS && !GH_AW_MCP_CONFIG) throw new Error("Missing Safe Outputs gateway");
  const task = taskFromWorkflow(readFileSync(GH_AW_PROMPT, "utf8"), process.env);
  const answer = execute(task, CODEX_SUBSCRIPTION_HOME, GH_AW_MCP_CONFIG, process.argv[2]);
  for (const line of answer.split(/[\r\n]+/)) console.log("Codex: " + line);
}
