// Embedded in the shared Markdown as CommonJS. Only Node built-ins are available.
import { spawnSync } from "node:child_process";
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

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

function checkAgentDirectory(path: string) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory()) checkAgentDirectory(join(path, entry.name));
    else if (!entry.isFile()) throw new Error("Expected regular agent files without symlinks");
  }
}

function workflowWorkspace(vars: NodeJS.ProcessEnv, home: string) {
  const { CODEX_WORKSPACE, GITHUB_WORKSPACE: root, CODEX_SUBSCRIPTION_BRANCH: branch, GITHUB_SHA: sha } = vars;
  if (CODEX_WORKSPACE === undefined || CODEX_WORKSPACE === "false") return;
  if (CODEX_WORKSPACE !== "true") throw new Error("CODEX_WORKSPACE must be true or false");
  // gh-aw 1.4.8 restores .agents and AGENTS.md for this custom engine on PRs,
  // not AGENTS.override.md or .codex. Never use a PR checkout for discovery.
  if (!branch || vars.GITHUB_REF !== `refs/heads/${branch}` || !sha || !/^[a-f0-9]{40}$/.test(sha) ||
      !["workflow_dispatch", "push", "schedule"].includes(vars.GITHUB_EVENT_NAME ?? "")) {
    throw new Error("Native workspace requires a trusted private default-branch run");
  }
  const session = realpathSync(home);
  if (!root || root === sep || root !== realpathSync(root) ||
      !lstatSync(join(root, ".git"), { throwIfNoEntry: false })?.isDirectory() ||
      (session + sep).startsWith(root + sep) || (root + sep).startsWith(session + sep)) {
    throw new Error("Expected a separate Git checkout in GITHUB_WORKSPACE");
  }
  const git = (...args: string[]) => {
    const result = spawnSync("git", ["--no-optional-locks", "-c", `safe.directory=${root}`,
      "-c", "core.fsmonitor=false", ...args], {
      cwd: root, env: { PATH: vars.PATH, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8", timeout: 15000,
    });
    if (result.status !== 0) throw new Error("Cannot verify workspace checkout");
    return result.stdout;
  };
  if (git("rev-parse", "HEAD").trim() !== sha) throw new Error("Workspace HEAD differs from the trusted revision");
  const paths = ["AGENTS.md", "AGENTS.override.md", ".agents", ".codex"];
  if (git("status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...paths)) {
    throw new Error("Workspace agent files must match the trusted checkout");
  }
  // Codex follows skill symlinks, including when reading host-side skills.
  for (const name of paths) {
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) continue;
    if (name.startsWith("AGENTS.") ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error("Expected regular agent files without symlinks");
    }
    if (stat.isDirectory()) checkAgentDirectory(path);
  }
  return root;
}

function supportsProjectDiscovery(command: string, filesystem: string, temp: string, taskHome: string) {
  // Probe before linking auth.json. Do not pass gateway headers or workflow secrets.
  const probe = spawnSync(command, ["sandbox", "-P", "gateway", "-c", filesystem, "--", "/bin/true"], {
    cwd: temp, env: { HOME: temp, CODEX_HOME: taskHome, PATH: process.env.PATH }, timeout: 15000, encoding: "utf8",
  });
  if (probe.status === 0) return true;
  if (probe.status === 1 && probe.stderr.includes("bwrap: No permissions to create a new namespace")) return false;
  throw new Error("Cannot verify the Codex workspace sandbox");
}

function linkProjectInstructions(workspace: string, temp: string, taskHome: string) {
  // Docker can deny nested user namespaces. Keep the restricted profile;
  // use Codex's own home discovery instead of granting full disk reads.
  for (const name of ["AGENTS.md", "AGENTS.override.md"]) {
    symlinkSync(join(workspace, name), join(taskHome, name));
  }
  mkdirSync(join(temp, ".agents"));
  symlinkSync(join(workspace, ".agents/skills"), join(temp, ".agents/skills"));
}

export function execute(task: Task, home: string, gatewayPath?: string, command = "codex", workspace?: string): string {
  const env = codexEnv(home);
  const filesystem = `permissions.gateway.filesystem={":minimal"="read",":workspace_roots"="read",${JSON.stringify(home)}="deny"}`;
  const args = [
    ...fileAuth, "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
    "--disable", "shell_tool", "--disable", "shell_snapshot", "--disable", "view_image", "--disable", "hooks",
    "--disable", "plugins", "--disable", "apps", "--disable", "skill_mcp_dependency_install",
    "-c", 'approval_policy="never"', "-c", 'web_search="disabled"',
    "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"',
    "-c", 'default_permissions="gateway"', "-c", filesystem,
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

  const temp = mkdtempSync(join(tmpdir(), "codex-subscription-"));
  let taskHome: string | undefined;
  try {
    checkLogin(home, temp, command);
    if (workspace) {
      taskHome = mkdtempSync(join(home, "task-"));
      if (!supportsProjectDiscovery(command, filesystem, temp, taskHome)) {
        args.push("-c", "project_doc_max_bytes=0");
        linkProjectInstructions(workspace, temp, taskHome);
      }
      // Codex 0.177.4 resolves this link before atomically refreshing the file.
      symlinkSync(join(home, "auth.json"), join(taskHome, "auth.json"));
      env.CODEX_HOME = taskHome;
      env.HOME = temp;
    } else {
      args.push("-c", "project_doc_max_bytes=0");
    }
    const minutes = Number(process.env.GH_AW_TIMEOUT_MINUTES || 5);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 360) throw new Error("Invalid workflow timeout");
    const result = spawnSync(command, [...args, "-"], {
      cwd: workspace ?? temp, env, input: task.prompt, encoding: "utf8", timeout: minutes * 60000,
      stdio: ["pipe", "pipe", "ignore"],
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`Codex failed: ${result.signal || result.status}`);
    const answer = result.stdout.trim();
    if (!answer) throw new Error("Codex returned an empty response");
    return answer;
  } finally {
    if (taskHome) rmSync(taskHome, { recursive: true, force: true });
    rmSync(temp, { recursive: true, force: true });
  }
}

export function runWorkflow() {
  const { GH_AW_PROMPT, GH_AW_MCP_CONFIG, GH_AW_SAFE_OUTPUTS, CODEX_SUBSCRIPTION_HOME } = process.env;
  if (!GH_AW_PROMPT || !CODEX_SUBSCRIPTION_HOME) throw new Error("Missing gh-aw prompt or Codex home");
  if (GH_AW_SAFE_OUTPUTS && !GH_AW_MCP_CONFIG) throw new Error("Missing Safe Outputs gateway");
  const task = taskFromWorkflow(readFileSync(GH_AW_PROMPT, "utf8"), process.env);
  const workspace = workflowWorkspace(process.env, CODEX_SUBSCRIPTION_HOME);
  const answer = execute(task, CODEX_SUBSCRIPTION_HOME, GH_AW_MCP_CONFIG, process.argv[2], workspace);
  for (const line of answer.split(/[\r\n]+/)) console.log("Codex: " + line);
}
