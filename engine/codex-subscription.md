---
# Generated from src/engine.ts by pnpm run build.
engine:
  id: codex-subscription
  display-name: Codex Subscription
  description: Codex CLI using the runner's persistent ChatGPT login
  provider:
    name: codex-subscription
  behaviors:
    capabilities:
      tools-allowlist: true
    mcp:
      config-adapter: |
        require("./shim.cjs");
        const { runGatewayConversion } = require("./convert_gateway_config_shared.cjs");
        runGatewayConversion({
          format: "Codex subscription",
          engine: "Codex subscription",
          outputPath: require("node:path").join(process.env.RUNNER_TEMP, "gh-aw/mcp-config/mcp-servers.json"),
          getUrlPrefix: ({ domain, port }) =>
            "http://" + (domain === "host.docker.internal" ? "172.30.0.1" : domain) + ":" + port,
          transformServer: (name, entry, prefix) => ({
            url: prefix + "/mcp/" + encodeURIComponent(name),
            headers: entry.headers || {},
          }),
          serialize: servers => JSON.stringify(servers),
        });
    execution:
      command-name: /opt/codex/bin/codex
      step-name: Run Codex with ChatGPT login
      model-env-var: CODEX_SUBSCRIPTION_MODEL
      mcp-config-env-var: GH_AW_MCP_CONFIG
      env:
        CODEX_SUBSCRIPTION_HOME: /var/lib/gh-aw-codex
        CODEX_SUBSCRIPTION_EXEC: /run/gh-aw-codex-exec
        CODEX_SUBSCRIPTION_BRANCH: ${{ github.event.repository.private == true && github.event.repository.default_branch || '' }}
        CODEX_SUBSCRIPTION_PR_BASE_SHA: ${{ github.event.repository.private == true && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == github.event.repository.default_branch && github.event.pull_request.base.sha || '' }}
        CODEX_SUBSCRIPTION_PR_HEAD_SHA: ${{ github.event.repository.private == true && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == github.event.repository.default_branch && github.event.pull_request.head.sha || '' }}
    harness-script: |
      "use strict";
      Object.defineProperty(exports, "__esModule", { value: true });
      exports.fileAuth = exports.execBrokerDir = exports.sessionHome = void 0;
      exports.taskFromWorkflow = taskFromWorkflow;
      exports.checkLogin = checkLogin;
      exports.execute = execute;
      exports.runWorkflow = runWorkflow;
      // Embedded in the shared Markdown as CommonJS. Only Node built-ins are available.
      const node_child_process_1 = require("node:child_process");
      const node_fs_1 = require("node:fs");
      const node_net_1 = require("node:net");
      const node_os_1 = require("node:os");
      const node_path_1 = require("node:path");
      exports.sessionHome = "/var/lib/gh-aw-codex";
      exports.execBrokerDir = "/run/gh-aw-codex-exec";
      exports.fileAuth = ["-c", 'cli_auth_credentials_store="file"'];
      const agentPaths = ["AGENTS.md", "AGENTS.override.md", ".agents", ".codex"];
      const shaPattern = /^[a-f0-9]{40}$/;
      function positiveInteger(value, name) {
          if (value === undefined || value === "") {
              return undefined;
          }
          const number = Number(value);
          if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
              throw new Error(`${name} must be a positive integer`);
          }
          return number;
      }
      function taskFromWorkflow(prompt, vars) {
          if (!prompt.trim()) {
              throw new Error("Missing workflow instructions");
          }
          const enabled = vars.CODEX_AGENTS_ENABLED;
          if (enabled !== undefined && enabled !== "true" && enabled !== "false") {
              throw new Error("CODEX_AGENTS_ENABLED must be true or false");
          }
          const sandbox = vars.CODEX_SANDBOX;
          if (sandbox !== undefined &&
              sandbox !== "" &&
              sandbox !== "disabled" &&
              sandbox !== "read-only") {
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
      function codexEnv(home) {
          // Preserve AWF egress settings, not GitHub tokens, provider overrides or API keys.
          const env = { CODEX_HOME: home, PATH: process.env.PATH };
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
      function checkLogin(home, cwd, command = "codex") {
          const status = (0, node_child_process_1.spawnSync)(command, [...exports.fileAuth, "login", "status"], {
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
      function mcpConfig(path, env) {
          const servers = JSON.parse((0, node_fs_1.readFileSync)(path, "utf8"));
          if (!servers ||
              typeof servers !== "object" ||
              Array.isArray(servers) ||
              !Object.keys(servers).length) {
              throw new Error("Missing native MCP servers. Use tools.cli-proxy: false.");
          }
          const bypass = new Set(["127.0.0.1", "localhost"]);
          const entries = [];
          const startup = positiveInteger(process.env.GH_AW_STARTUP_TIMEOUT, "tools.startup-timeout");
          const timeout = positiveInteger(process.env.GH_AW_TOOL_TIMEOUT, "tools.timeout");
          let index = 0;
          for (const [name, server] of Object.entries(servers)) {
              if (!/^[\w-]+$/.test(name)) {
                  throw new Error("Invalid gateway server name");
              }
              const url = new URL(server.url);
              if (url.protocol !== "http:" ||
                  !["awmg-mcpg", "172.30.0.1"].includes(url.hostname) ||
                  url.username ||
                  url.password ||
                  url.search ||
                  url.hash ||
                  url.pathname !== `/mcp/${name}`) {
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
      function checkAgentDirectory(path) {
          for (const entry of (0, node_fs_1.readdirSync)(path, { withFileTypes: true })) {
              if (entry.isDirectory()) {
                  checkAgentDirectory((0, node_path_1.join)(path, entry.name));
              }
              else if (!entry.isFile()) {
                  throw new Error("Expected regular agent files without symlinks");
              }
          }
      }
      function gitCommand(root, pathEnv, args, binary = false) {
          return (0, node_child_process_1.spawnSync)("git", [
              "--no-optional-locks",
              "-c",
              `safe.directory=${root}`,
              "-c",
              "core.fsmonitor=false",
              "-c",
              "core.hooksPath=/dev/null",
              ...args,
          ], {
              cwd: root,
              env: { PATH: pathEnv, GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" },
              encoding: binary ? undefined : "utf8",
              maxBuffer: 16 * 1024 * 1024,
              timeout: 15000,
          });
      }
      function listTrustedAgentEntries(root, pathEnv, baseSha) {
          const result = gitCommand(root, pathEnv, ["ls-tree", "-r", "-z", baseSha, "--", ...agentPaths]);
          if (result.status !== 0) {
              throw new Error("Cannot inspect trusted base agent files");
          }
          const entries = [];
          for (const record of result.stdout.split("\0")) {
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
              if (!filePath ||
                  filePath.startsWith("/") ||
                  segments.some(seg => !seg || seg === "." || seg === "..")) {
                  throw new Error("Invalid agent file path in trusted base");
              }
              entries.push({ oid, path: filePath });
          }
          return entries;
      }
      function stageTrustedBaseInstructions(root, pathEnv, baseSha, temp, taskHome) {
          const entries = listTrustedAgentEntries(root, pathEnv, baseSha);
          const readBlob = (oid) => {
              const blob = gitCommand(root, pathEnv, ["cat-file", "blob", oid], true);
              if (blob.status !== 0 || !Buffer.isBuffer(blob.stdout)) {
                  throw new Error("Cannot read trusted base agent file");
              }
              return blob.stdout;
          };
          const rootDoc = entries.find(e => e.path === "AGENTS.override.md") ?? entries.find(e => e.path === "AGENTS.md");
          if (rootDoc) {
              (0, node_fs_1.writeFileSync)((0, node_path_1.join)(taskHome, "AGENTS.md"), readBlob(rootDoc.oid));
          }
          for (const entry of entries) {
              if (!entry.path.startsWith(".agents/skills/")) {
                  continue;
              }
              const dest = (0, node_path_1.join)(temp, entry.path);
              (0, node_fs_1.mkdirSync)((0, node_path_1.dirname)(dest), { recursive: true });
              (0, node_fs_1.writeFileSync)(dest, readBlob(entry.oid));
          }
      }
      function workflowWorkspace(vars, home) {
          const { CODEX_WORKSPACE, GITHUB_WORKSPACE: root, CODEX_SUBSCRIPTION_BRANCH: branch, GITHUB_SHA: sha, GITHUB_EVENT_NAME: event, CODEX_SUBSCRIPTION_PR_BASE_SHA: prBaseSha, CODEX_SUBSCRIPTION_PR_HEAD_SHA: prHeadSha, } = vars;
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
              throw new Error("Native workspace requires a trusted private default-branch or internal pull request run");
          }
          const session = (0, node_fs_1.realpathSync)(home);
          if (!root ||
              root === node_path_1.sep ||
              root !== (0, node_fs_1.realpathSync)(root) ||
              !(0, node_fs_1.lstatSync)((0, node_path_1.join)(root, ".git"), { throwIfNoEntry: false })?.isDirectory() ||
              (session + node_path_1.sep).startsWith(root + node_path_1.sep) ||
              (root + node_path_1.sep).startsWith(session + node_path_1.sep)) {
              throw new Error("Expected a separate Git checkout in GITHUB_WORKSPACE");
          }
          const git = (...args) => {
              const result = gitCommand(root, vars.PATH, args);
              if (result.status !== 0) {
                  throw new Error("Cannot verify workspace checkout");
              }
              return result.stdout;
          };
          if (isPullRequestEvent) {
              if (!prBaseSha || !shaPattern.test(prBaseSha) || !prHeadSha || !shaPattern.test(prHeadSha)) {
                  throw new Error("PR workspace requires an internal private pull request targeting the default branch");
              }
              const baseType = gitCommand(root, vars.PATH, ["cat-file", "-t", prBaseSha]);
              if (baseType.status !== 0 || baseType.stdout.trim() !== "commit") {
                  throw new Error(`PR workspace requires base commit ${prBaseSha} in local Git history (set checkout: fetch-depth: 0)`);
              }
              const currentHead = git("rev-parse", "HEAD").trim();
              const matchesMergeHead = Boolean(sha &&
                  shaPattern.test(sha) &&
                  currentHead === sha &&
                  gitCommand(root, vars.PATH, ["merge-base", "--is-ancestor", prHeadSha, currentHead])
                      .status === 0 &&
                  gitCommand(root, vars.PATH, ["merge-base", "--is-ancestor", prBaseSha, currentHead])
                      .status === 0);
              if (currentHead !== prHeadSha && !matchesMergeHead) {
                  throw new Error("Workspace HEAD differs from the trusted pull request revision");
              }
              // Validate trusted base tree has no symlinks and PR root agent paths are not symlinks.
              listTrustedAgentEntries(root, vars.PATH, prBaseSha);
              for (const name of agentPaths) {
                  const stat = (0, node_fs_1.lstatSync)((0, node_path_1.join)(root, name), { throwIfNoEntry: false });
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
              const path = (0, node_path_1.join)(root, name);
              const stat = (0, node_fs_1.lstatSync)(path, { throwIfNoEntry: false });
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
      function supportsProjectDiscovery(command, filesystem, temp, taskHome) {
          // Probe before linking auth.json. Do not pass gateway headers or workflow secrets.
          const probe = (0, node_child_process_1.spawnSync)(command, ["sandbox", "-P", "gateway", "-c", filesystem, "--", "/bin/true"], {
              cwd: temp,
              env: { HOME: temp, CODEX_HOME: taskHome, PATH: process.env.PATH },
              timeout: 15000,
              encoding: "utf8",
          });
          if (probe.status === 0) {
              return true;
          }
          if (probe.status === 1 &&
              probe.stderr.includes("bwrap: No permissions to create a new namespace")) {
              return false;
          }
          throw new Error("Cannot verify the Codex workspace sandbox");
      }
      function linkProjectInstructions(workspace, temp, taskHome) {
          // Docker can deny nested user namespaces. Keep the restricted profile;
          // use Codex's own home discovery instead of granting full disk reads.
          for (const name of ["AGENTS.md", "AGENTS.override.md"]) {
              (0, node_fs_1.symlinkSync)((0, node_path_1.join)(workspace, name), (0, node_path_1.join)(taskHome, name));
          }
          (0, node_fs_1.mkdirSync)((0, node_path_1.join)(temp, ".agents"));
          (0, node_fs_1.symlinkSync)((0, node_path_1.join)(workspace, ".agents/skills"), (0, node_path_1.join)(temp, ".agents/skills"));
      }
      function shellEnvConfig(workspace) {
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
      async function openExecBridge(execDir, workspace, mode, maskAgentPaths = false) {
          const brokerSocket = (0, node_path_1.join)(execDir, "broker.sock");
          if (!execDir.startsWith("/") || !(0, node_fs_1.lstatSync)(brokerSocket, { throwIfNoEntry: false })?.isSocket()) {
              throw new Error(`Missing sandbox broker socket at ${brokerSocket}. Mount ${execDir}:${execDir}:ro in sandbox.agent.mounts.`);
          }
          const control = (0, node_net_1.connect)(brokerSocket);
          const sessionName = await new Promise((resolve, reject) => {
              let buffer = "";
              const timer = setTimeout(() => {
                  control.destroy();
                  reject(new Error("Timed out connecting to sandbox broker"));
              }, 15000);
              const fail = (error) => {
                  clearTimeout(timer);
                  control.destroy();
                  reject(error);
              };
              control.once("error", err => fail(new Error(`Sandbox broker connection failed: ${err.message}`)));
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
                      if (!reply?.ok ||
                          typeof reply.socket !== "string" ||
                          !/^s-[a-f0-9]{32}\.sock$/.test(reply.socket)) {
                          return fail(new Error(reply?.error || "Sandbox broker rejected the request"));
                      }
                      resolve(reply.socket);
                  }
                  catch {
                      fail(new Error("Invalid response from sandbox broker"));
                  }
              });
          });
          const sessionSocket = (0, node_path_1.join)(execDir, sessionName);
          const sockets = new Set();
          const bridge = (0, node_net_1.createServer)(client => {
              const upstream = (0, node_net_1.connect)(sessionSocket);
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
          const port = await new Promise((resolve, reject) => {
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
                  await new Promise(resolve => bridge.close(() => resolve()));
                  control.destroy();
              },
          };
      }
      function runCodexProcess(command, args, options) {
          return new Promise((resolve, reject) => {
              const child = (0, node_child_process_1.spawn)(command, args, {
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
              child.stdin.on("error", () => { });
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
      async function execute(task, home, gatewayPath, command = "codex", workspace, execDir = exports.execBrokerDir) {
          const ws = typeof workspace === "string" ? { root: workspace } : workspace;
          if (task.sandbox && !ws) {
              throw new Error("CODEX_SANDBOX=read-only requires CODEX_WORKSPACE=true");
          }
          const env = codexEnv(home);
          const filesystem = `permissions.gateway.filesystem={":minimal"="read",":workspace_roots"="read",${JSON.stringify(home)}="deny"}`;
          const args = [
              ...exports.fileAuth,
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
          }
          else {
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
          }
          else {
              env.NO_PROXY = env.no_proxy = "127.0.0.1,localhost";
          }
          const temp = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "codex-subscription-"));
          let taskHome;
          let bridge;
          let runCwd = temp;
          try {
              checkLogin(home, temp, command);
              if (ws) {
                  taskHome = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)(home, "task-"));
                  if (ws.trustedBaseSha) {
                      // Load instructions and skills strictly from the trusted base commit, never the PR tree.
                      args.push("-c", "project_doc_max_bytes=0");
                      stageTrustedBaseInstructions(ws.root, process.env.PATH, ws.trustedBaseSha, temp, taskHome);
                      if (task.sandbox === "read-only") {
                          bridge = await openExecBridge(execDir, ws.root, task.sandbox, true);
                          env.CODEX_EXEC_SERVER_URL = bridge.url;
                          runCwd = ws.root;
                      }
                  }
                  else if (task.sandbox === "read-only") {
                      bridge = await openExecBridge(execDir, ws.root, task.sandbox, false);
                      env.CODEX_EXEC_SERVER_URL = bridge.url;
                      runCwd = ws.root;
                  }
                  else {
                      runCwd = ws.root;
                      if (!supportsProjectDiscovery(command, filesystem, temp, taskHome)) {
                          args.push("-c", "project_doc_max_bytes=0");
                          linkProjectInstructions(ws.root, temp, taskHome);
                      }
                  }
                  // Codex 0.177.4 resolves this link before atomically refreshing the file.
                  (0, node_fs_1.symlinkSync)((0, node_path_1.join)(home, "auth.json"), (0, node_path_1.join)(taskHome, "auth.json"));
                  env.CODEX_HOME = taskHome;
                  env.HOME = temp;
              }
              else {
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
          }
          finally {
              await bridge?.close();
              if (taskHome) {
                  (0, node_fs_1.rmSync)(taskHome, { recursive: true, force: true });
              }
              (0, node_fs_1.rmSync)(temp, { recursive: true, force: true });
          }
      }
      async function runWorkflow() {
          const { GH_AW_PROMPT, GH_AW_MCP_CONFIG, GH_AW_SAFE_OUTPUTS, CODEX_SUBSCRIPTION_HOME, CODEX_SUBSCRIPTION_EXEC, } = process.env;
          if (!GH_AW_PROMPT || !CODEX_SUBSCRIPTION_HOME) {
              throw new Error("Missing gh-aw prompt or Codex home");
          }
          if (GH_AW_SAFE_OUTPUTS && !GH_AW_MCP_CONFIG) {
              throw new Error("Missing Safe Outputs gateway");
          }
          const task = taskFromWorkflow((0, node_fs_1.readFileSync)(GH_AW_PROMPT, "utf8"), process.env);
          const workspace = workflowWorkspace(process.env, CODEX_SUBSCRIPTION_HOME);
          const answer = await execute(task, CODEX_SUBSCRIPTION_HOME, GH_AW_MCP_CONFIG, process.argv[2], workspace, CODEX_SUBSCRIPTION_EXEC || exports.execBrokerDir);
          for (const line of answer.split(/[\r\n]+/)) {
              console.log("Codex: " + line);
          }
      }
      runWorkflow().catch(error => { console.error(error); process.exitCode = 1; });
---
