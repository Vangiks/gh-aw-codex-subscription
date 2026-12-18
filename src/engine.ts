// Embedded in the shared Markdown as CommonJS. Only Node built-ins are available.
import { spawn, spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, sep } from "node:path";

export const sessionHome = "/var/lib/gh-aw-codex";
export const execBrokerDir = "/run/gh-aw-codex-exec";
export const fileAuth = ["-c", 'cli_auth_credentials_store="file"'];

const agentPaths = ["AGENTS.md", "AGENTS.override.md", ".agents", ".codex"] as const;
const shaPattern = /^[a-f0-9]{40}$/;

export interface Task {
  prompt: string;
  model?: string;
  effort?: string;
  verbosity?: string;
  agentsEnabled?: boolean;
  agentConcurrency?: number;
  sandbox?: "read-only";
}

export interface WorkspaceContext {
  root: string;
  trustedBaseSha?: string;
}

function positiveInteger(value: string | undefined, name: string) {
  if (value === undefined || value === "") {
    return undefined;
  }
  const number = Number(value);
  if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return number;
}

export function taskFromWorkflow(prompt: string, vars: NodeJS.ProcessEnv): Task {
  if (!prompt.trim()) {
    throw new Error("Missing workflow instructions");
  }
  const enabled = vars.CODEX_AGENTS_ENABLED;
  if (enabled !== undefined && enabled !== "true" && enabled !== "false") {
    throw new Error("CODEX_AGENTS_ENABLED must be true or false");
  }
  const sandbox = vars.CODEX_SANDBOX;
  if (
    sandbox !== undefined &&
    sandbox !== "" &&
    sandbox !== "disabled" &&
    sandbox !== "read-only"
  ) {
    throw new Error("CODEX_SANDBOX must be read-only or disabled");
  }
  return {
    prompt,
    model: vars.CODEX_SUBSCRIPTION_MODEL,
    effort: vars.CODEX_REASONING_EFFORT,
    verbosity: vars.CODEX_VERBOSITY,
    agentsEnabled: enabled === undefined ? undefined : enabled === "true",
    agentConcurrency: positiveInteger(vars.CODEX_AGENT_CONCURRENCY, "CODEX_AGENT_CONCURRENCY"),
    sandbox: sandbox === "read-only" ? "read-only" : undefined,
  };
}

function codexEnv(home: string): NodeJS.ProcessEnv {
  // Preserve AWF egress settings, not GitHub tokens, provider overrides or API keys.
  const env: NodeJS.ProcessEnv = { CODEX_HOME: home, PATH: process.env.PATH };
  for (const key of [
    "HOME",
    "HTTPS_PROXY",
    "https_proxy",
    "SSL_CERT_FILE",
    "CODEX_CA_CERTIFICATE",
  ]) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  return env;
}

export function checkLogin(home: string, cwd: string, command = "codex") {
  const status = spawnSync(command, [...fileAuth, "login", "status"], {
    env: codexEnv(home),
    cwd,
    encoding: "utf8",
    timeout: 15000,
  });
  if (status.error) {
    throw status.error;
  }
  if (status.status !== 0 || !/^Logged in using ChatGPT$/m.test(status.stdout + status.stderr)) {
    throw new Error("ChatGPT login required. Run pnpm run login.");
  }
}

function mcpConfig(path: string, env: NodeJS.ProcessEnv) {
  const servers = JSON.parse(readFileSync(path, "utf8"));
  if (
    !servers ||
    typeof servers !== "object" ||
    Array.isArray(servers) ||
    !Object.keys(servers).length
  ) {
    throw new Error("Missing native MCP servers. Use tools.cli-proxy: false.");
  }
  const bypass = new Set(["127.0.0.1", "localhost"]);
  const entries = [];
  const startup = positiveInteger(process.env.GH_AW_STARTUP_TIMEOUT, "tools.startup-timeout");
  const timeout = positiveInteger(process.env.GH_AW_TOOL_TIMEOUT, "tools.timeout");
  let index = 0;
  for (const [name, server] of Object.entries(servers) as [
    string,
    { url: string; headers: Record<string, string> },
  ][]) {
    if (!/^[\w-]+$/.test(name)) {
      throw new Error("Invalid gateway server name");
    }
    const url = new URL(server.url);
    if (
      url.protocol !== "http:" ||
      !["awmg-mcpg", "172.30.0.1"].includes(url.hostname) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== `/mcp/${name}`
    ) {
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
      `url=${JSON.stringify(url.href)}`,
      "required=true",
      'default_tools_approval_mode="approve"',
      `env_http_headers={${headers.join(",")}}`,
    ];
    if (startup) {
      options.push(`startup_timeout_sec=${startup}`);
    }
    if (timeout) {
      options.push(`tool_timeout_sec=${timeout}`);
    }
    entries.push(`${JSON.stringify(name)}={${options.join(",")}}`);
  }
  env.NO_PROXY = env.no_proxy = [...bypass].join(",");
  return `mcp_servers={${entries.join(",")}}`;
}

function checkAgentDirectory(path: string) {
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      checkAgentDirectory(join(path, entry.name));
    } else if (!entry.isFile()) {
      throw new Error("Expected regular agent files without symlinks");
    }
  }
}

function gitCommand(root: string, pathEnv: string | undefined, args: string[], binary = false) {
  return spawnSync(
    "git",
    [
      "--no-optional-locks",
      "-c",
      `safe.directory=${root}`,
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      ...args,
    ],
    {
      cwd: root,
      env: { PATH: pathEnv, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
      encoding: binary ? undefined : "utf8",
      maxBuffer: 16 * 1024 * 1024,
      timeout: 15000,
    },
  );
}

function listTrustedAgentEntries(root: string, pathEnv: string | undefined, baseSha: string) {
  const result = gitCommand(root, pathEnv, ["ls-tree", "-r", "-z", baseSha, "--", ...agentPaths]);
  if (result.status !== 0) {
    throw new Error("Cannot inspect trusted base agent files");
  }
  const entries: { oid: string; path: string }[] = [];
  for (const record of (result.stdout as string).split("\0")) {
    if (!record) {
      continue;
    }
    const tab = record.indexOf("\t");
    if (tab === -1) {
      throw new Error("Unexpected Git tree output");
    }
    const [mode, type, oid] = record.slice(0, tab).split(" ");
    const filePath = record.slice(tab + 1);
    if (!["100644", "100755"].includes(mode) || type !== "blob" || !shaPattern.test(oid)) {
      throw new Error("Expected regular agent files without symlinks");
    }
    const segments = filePath.split("/");
    if (
      !filePath ||
      filePath.startsWith("/") ||
      segments.some(seg => !seg || seg === "." || seg === "..")
    ) {
      throw new Error("Invalid agent file path in trusted base");
    }
    entries.push({ oid, path: filePath });
  }
  return entries;
}

function stageTrustedBaseInstructions(
  root: string,
  pathEnv: string | undefined,
  baseSha: string,
  temp: string,
  taskHome: string,
) {
  const entries = listTrustedAgentEntries(root, pathEnv, baseSha);
  const readBlob = (oid: string) => {
    const blob = gitCommand(root, pathEnv, ["cat-file", "blob", oid], true);
    if (blob.status !== 0 || !Buffer.isBuffer(blob.stdout)) {
      throw new Error("Cannot read trusted base agent file");
    }
    return blob.stdout;
  };
  const rootDoc =
    entries.find(e => e.path === "AGENTS.override.md") ?? entries.find(e => e.path === "AGENTS.md");
  if (rootDoc) {
    writeFileSync(join(taskHome, "AGENTS.md"), readBlob(rootDoc.oid));
  }
  for (const entry of entries) {
    if (!entry.path.startsWith(".agents/skills/")) {
      continue;
    }
    const dest = join(temp, entry.path);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, readBlob(entry.oid));
  }
}

function workflowWorkspace(vars: NodeJS.ProcessEnv, home: string): WorkspaceContext | undefined {
  const {
    CODEX_WORKSPACE,
    GITHUB_WORKSPACE: root,
    CODEX_SUBSCRIPTION_BRANCH: branch,
    GITHUB_SHA: sha,
    GITHUB_EVENT_NAME: event,
    CODEX_SUBSCRIPTION_PR_BASE_SHA: prBaseSha,
    CODEX_SUBSCRIPTION_PR_HEAD_SHA: prHeadSha,
  } = vars;
  if (CODEX_WORKSPACE === undefined || CODEX_WORKSPACE === "false") {
    return;
  }
  if (CODEX_WORKSPACE !== "true") {
    throw new Error("CODEX_WORKSPACE must be true or false");
  }
  const isDefaultBranchEvent = ["workflow_dispatch", "push", "schedule"].includes(event ?? "");
  const isPullRequestEvent = [
    "pull_request",
    "pull_request_review",
    "pull_request_review_comment",
  ].includes(event ?? "");
  if (!branch || (!isDefaultBranchEvent && !isPullRequestEvent)) {
    throw new Error(
      "Native workspace requires a trusted private default-branch or internal pull request run",
    );
  }
  const session = realpathSync(home);
  if (
    !root ||
    root === sep ||
    root !== realpathSync(root) ||
    !lstatSync(join(root, ".git"), { throwIfNoEntry: false })?.isDirectory() ||
    (session + sep).startsWith(root + sep) ||
    (root + sep).startsWith(session + sep)
  ) {
    throw new Error("Expected a separate Git checkout in GITHUB_WORKSPACE");
  }
  const git = (...args: string[]) => {
    const result = gitCommand(root, vars.PATH, args);
    if (result.status !== 0) {
      throw new Error("Cannot verify workspace checkout");
    }
    return result.stdout as string;
  };

  if (isPullRequestEvent) {
    if (!prBaseSha || !shaPattern.test(prBaseSha) || !prHeadSha || !shaPattern.test(prHeadSha)) {
      throw new Error(
        "PR workspace requires an internal private pull request targeting the default branch",
      );
    }
    const baseType = gitCommand(root, vars.PATH, ["cat-file", "-t", prBaseSha]);
    if (baseType.status !== 0 || (baseType.stdout as string).trim() !== "commit") {
      throw new Error(
        `PR workspace requires base commit ${prBaseSha} in local Git history (set checkout: fetch-depth: 0)`,
      );
    }
    const currentHead = git("rev-parse", "HEAD").trim();
    const matchesMergeHead = Boolean(
      sha &&
      shaPattern.test(sha) &&
      currentHead === sha &&
      gitCommand(root, vars.PATH, ["merge-base", "--is-ancestor", prHeadSha, currentHead])
        .status === 0 &&
      gitCommand(root, vars.PATH, ["merge-base", "--is-ancestor", prBaseSha, currentHead])
        .status === 0,
    );
    if (currentHead !== prHeadSha && !matchesMergeHead) {
      throw new Error("Workspace HEAD differs from the trusted pull request revision");
    }
    // Validate trusted base tree has no symlinks and PR root agent paths are not symlinks.
    listTrustedAgentEntries(root, vars.PATH, prBaseSha);
    for (const name of agentPaths) {
      const stat = lstatSync(join(root, name), { throwIfNoEntry: false });
      if (stat?.isSymbolicLink()) {
        throw new Error("Expected regular agent files without symlinks");
      }
    }
    return { root, trustedBaseSha: prBaseSha };
  }

  if (vars.GITHUB_REF !== `refs/heads/${branch}` || !sha || !shaPattern.test(sha)) {
    throw new Error("Native workspace requires a trusted private default-branch run");
  }
  if (git("rev-parse", "HEAD").trim() !== sha) {
    throw new Error("Workspace HEAD differs from the trusted revision");
  }
  if (git("status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...agentPaths)) {
    throw new Error("Workspace agent files must match the trusted checkout");
  }
  // Codex follows skill symlinks, including when reading host-side skills.
  for (const name of agentPaths) {
    const path = join(root, name);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat) {
      continue;
    }
    if (name.startsWith("AGENTS.") ? !stat.isFile() : !stat.isDirectory()) {
      throw new Error("Expected regular agent files without symlinks");
    }
    if (stat.isDirectory()) {
      checkAgentDirectory(path);
    }
  }
  return { root };
}

function supportsProjectDiscovery(
  command: string,
  filesystem: string,
  temp: string,
  taskHome: string,
) {
  // Probe before linking auth.json. Do not pass gateway headers or workflow secrets.
  const probe = spawnSync(
    command,
    ["sandbox", "-P", "gateway", "-c", filesystem, "--", "/bin/true"],
    {
      cwd: temp,
      env: { HOME: temp, CODEX_HOME: taskHome, PATH: process.env.PATH },
      timeout: 15000,
      encoding: "utf8",
    },
  );
  if (probe.status === 0) {
    return true;
  }
  if (
    probe.status === 1 &&
    probe.stderr.includes("bwrap: No permissions to create a new namespace")
  ) {
    return false;
  }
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

function shellEnvConfig(workspace: string) {
  const entries = Object.entries({
    PATH: "/usr/local/bin:/usr/bin:/bin",
    HOME: "/tmp",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: "3",
    GIT_CONFIG_KEY_0: "safe.directory",
    GIT_CONFIG_VALUE_0: workspace,
    GIT_CONFIG_KEY_1: "core.fsmonitor",
    GIT_CONFIG_VALUE_1: "false",
    GIT_CONFIG_KEY_2: "core.hooksPath",
    GIT_CONFIG_VALUE_2: "/dev/null",
  }).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return `shell_environment_policy.set={${entries.join(",")}}`;
}

async function openExecBridge(
  execDir: string,
  workspace: string,
  mode: "read-only",
  maskAgentPaths = false,
) {
  const brokerSocket = join(execDir, "broker.sock");
  if (!execDir.startsWith("/") || !lstatSync(brokerSocket, { throwIfNoEntry: false })?.isSocket()) {
    throw new Error(
      `Missing sandbox broker socket at ${brokerSocket}. Mount ${execDir}:${execDir}:ro in sandbox.agent.mounts.`,
    );
  }
  const control = connect(brokerSocket);
  const sessionName = await new Promise<string>((resolve, reject) => {
    let buffer = "";
    const timer = setTimeout(() => {
      control.destroy();
      reject(new Error("Timed out connecting to sandbox broker"));
    }, 15000);
    const fail = (error: Error) => {
      clearTimeout(timer);
      control.destroy();
      reject(error);
    };
    control.once("error", err =>
      fail(new Error(`Sandbox broker connection failed: ${err.message}`)),
    );
    control.once("close", () => fail(new Error("Sandbox broker closed before provisioning")));
    control.once("connect", () => {
      const payload = maskAgentPaths
        ? { workspace, mode, maskAgentPaths: true }
        : { workspace, mode };
      control.write(JSON.stringify(payload) + "\n");
    });
    control.on("data", chunk => {
      buffer += chunk.toString("utf8");
      const newline = buffer.indexOf("\n");
      if (newline === -1) {
        return;
      }
      clearTimeout(timer);
      control.removeAllListeners("data");
      control.removeAllListeners("close");
      control.removeAllListeners("error");
      try {
        const reply = JSON.parse(buffer.slice(0, newline));
        if (
          !reply?.ok ||
          typeof reply.socket !== "string" ||
          !/^s-[a-f0-9]{32}\.sock$/.test(reply.socket)
        ) {
          return fail(new Error(reply?.error || "Sandbox broker rejected the request"));
        }
        resolve(reply.socket);
      } catch {
        fail(new Error("Invalid response from sandbox broker"));
      }
    });
  });

  const sessionSocket = join(execDir, sessionName);
  const sockets = new Set<ReturnType<typeof connect>>();
  const bridge = createServer(client => {
    const upstream = connect(sessionSocket);
    sockets.add(client);
    sockets.add(upstream);
    const drop = () => {
      sockets.delete(client);
      sockets.delete(upstream);
      client.destroy();
      upstream.destroy();
    };
    client.pipe(upstream);
    upstream.pipe(client);
    client.on("error", drop);
    upstream.on("error", drop);
    client.on("close", drop);
    upstream.on("close", drop);
  });
  control.on("error", () => bridge.close());
  control.on("close", () => bridge.close());

  const port = await new Promise<number>((resolve, reject) => {
    bridge.once("error", reject);
    bridge.listen(0, "127.0.0.1", () => {
      const address = bridge.address();
      if (!address || typeof address === "string") {
        return reject(new Error("Cannot bind local exec bridge"));
      }
      resolve(address.port);
    });
  });

  return {
    url: `ws://127.0.0.1:${port}`,
    close: async () => {
      for (const sock of sockets) {
        sock.destroy();
      }
      await new Promise<void>(resolve => bridge.close(() => resolve()));
      control.destroy();
    },
  };
}

function runCodexProcess(
  command: string,
  args: string[],
  options: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    input: string;
    timeoutMs: number;
  },
) {
  return new Promise<string>((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["pipe", "pipe", "ignore"],
    });
    let stdout = "";
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2000).unref();
    }, options.timeoutMs);

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", chunk => {
      stdout += chunk;
    });
    child.stdin.on("error", () => {});
    child.stdin.end(options.input);
    child.on("error", error => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (timedOut) {
        return reject(new Error("Codex timed out"));
      }
      if (code !== 0) {
        return reject(new Error(`Codex failed: ${signal || code}`));
      }
      resolve(stdout);
    });
  });
}

export async function execute(
  task: Task,
  home: string,
  gatewayPath?: string,
  command = "codex",
  workspace?: string | WorkspaceContext,
  execDir = execBrokerDir,
): Promise<string> {
  const ws = typeof workspace === "string" ? { root: workspace } : workspace;
  if (task.sandbox && !ws) {
    throw new Error("CODEX_SANDBOX=read-only requires CODEX_WORKSPACE=true");
  }
  const env = codexEnv(home);
  const filesystem = `permissions.gateway.filesystem={":minimal"="read",":workspace_roots"="read",${JSON.stringify(home)}="deny"}`;
  const args = [
    ...fileAuth,
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "--ignore-user-config",
    "--ignore-rules",
    "--disable",
    "shell_snapshot",
    "--disable",
    "view_image",
    "--disable",
    "hooks",
    "--disable",
    "plugins",
    "--disable",
    "apps",
    "--disable",
    "skill_mcp_dependency_install",
    "-c",
    'approval_policy="never"',
    "-c",
    'web_search="disabled"',
    "-c",
    'forced_login_method="chatgpt"',
    "-c",
    'model_provider="openai"',
    "-c",
    'shell_environment_policy.inherit="none"',
  ];
  if (task.sandbox === "read-only" && ws) {
    args.push("-s", "danger-full-access", "-C", ws.root, "-c", shellEnvConfig(ws.root));
  } else {
    args.push("--disable", "shell_tool", "-c", 'default_permissions="gateway"', "-c", filesystem);
  }
  if (task.model) {
    if (typeof task.model !== "string" || !/^\w[\w.-]*$/.test(task.model)) {
      throw new Error("Expected a native Codex model ID");
    }
    args.push("--model", task.model);
  }
  if (task.effort) {
    if (!["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(task.effort)) {
      throw new Error("Invalid CODEX_REASONING_EFFORT");
    }
    args.push("-c", `model_reasoning_effort="${task.effort}"`);
  }
  if (task.verbosity) {
    if (!["low", "medium", "high"].includes(task.verbosity)) {
      throw new Error("Invalid CODEX_VERBOSITY");
    }
    args.push("-c", `model_verbosity="${task.verbosity}"`);
  }
  if (task.agentsEnabled !== undefined) {
    args.push("-c", `agents.enabled=${task.agentsEnabled}`);
  }
  if (task.agentConcurrency) {
    args.push("-c", `agents.max_concurrent_threads_per_session=${task.agentConcurrency}`);
  }
  if (gatewayPath) {
    args.push("-c", mcpConfig(gatewayPath, env));
  } else {
    env.NO_PROXY = env.no_proxy = "127.0.0.1,localhost";
  }

  const temp = mkdtempSync(join(tmpdir(), "codex-subscription-"));
  let taskHome: string | undefined;
  let bridge: Awaited<ReturnType<typeof openExecBridge>> | undefined;
  let runCwd = temp;
  try {
    checkLogin(home, temp, command);
    if (ws) {
      taskHome = mkdtempSync(join(home, "task-"));
      if (ws.trustedBaseSha) {
        // Load instructions and skills strictly from the trusted base commit, never the PR tree.
        args.push("-c", "project_doc_max_bytes=0");
        stageTrustedBaseInstructions(ws.root, process.env.PATH, ws.trustedBaseSha, temp, taskHome);
        if (task.sandbox === "read-only") {
          bridge = await openExecBridge(execDir, ws.root, task.sandbox, true);
          env.CODEX_EXEC_SERVER_URL = bridge.url;
          runCwd = ws.root;
        }
      } else if (task.sandbox === "read-only") {
        bridge = await openExecBridge(execDir, ws.root, task.sandbox, false);
        env.CODEX_EXEC_SERVER_URL = bridge.url;
        runCwd = ws.root;
      } else {
        runCwd = ws.root;
        if (!supportsProjectDiscovery(command, filesystem, temp, taskHome)) {
          args.push("-c", "project_doc_max_bytes=0");
          linkProjectInstructions(ws.root, temp, taskHome);
        }
      }
      // Codex 0.177.4 resolves this link before atomically refreshing the file.
      symlinkSync(join(home, "auth.json"), join(taskHome, "auth.json"));
      env.CODEX_HOME = taskHome;
      env.HOME = temp;
    } else {
      args.push("-c", "project_doc_max_bytes=0");
    }
    const minutes = Number(process.env.GH_AW_TIMEOUT_MINUTES || 5);
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 360) {
      throw new Error("Invalid workflow timeout");
    }
    const stdout = await runCodexProcess(command, [...args, "-"], {
      cwd: runCwd,
      env,
      input: task.prompt,
      timeoutMs: minutes * 60000,
    });
    const answer = stdout.trim();
    if (!answer) {
      throw new Error("Codex returned an empty response");
    }
    return answer;
  } finally {
    await bridge?.close();
    if (taskHome) {
      rmSync(taskHome, { recursive: true, force: true });
    }
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function runWorkflow() {
  const {
    GH_AW_PROMPT,
    GH_AW_MCP_CONFIG,
    GH_AW_SAFE_OUTPUTS,
    CODEX_SUBSCRIPTION_HOME,
    CODEX_SUBSCRIPTION_EXEC,
  } = process.env;
  if (!GH_AW_PROMPT || !CODEX_SUBSCRIPTION_HOME) {
    throw new Error("Missing gh-aw prompt or Codex home");
  }
  if (GH_AW_SAFE_OUTPUTS && !GH_AW_MCP_CONFIG) {
    throw new Error("Missing Safe Outputs gateway");
  }
  const task = taskFromWorkflow(readFileSync(GH_AW_PROMPT, "utf8"), process.env);
  const workspace = workflowWorkspace(process.env, CODEX_SUBSCRIPTION_HOME);
  const answer = await execute(
    task,
    CODEX_SUBSCRIPTION_HOME,
    GH_AW_MCP_CONFIG,
    process.argv[2],
    workspace,
    CODEX_SUBSCRIPTION_EXEC || execBrokerDir,
  );
  for (const line of answer.split(/[\r\n]+/)) {
    console.log("Codex: " + line);
  }
}
