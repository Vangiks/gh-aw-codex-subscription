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
        CODEX_SUBSCRIPTION_BRANCH: ${{ github.event.repository.private == true && github.event.repository.default_branch || '' }}
    harness-script: |
      "use strict";
      Object.defineProperty(exports, "__esModule", { value: true });
      exports.fileAuth = exports.sessionHome = void 0;
      exports.taskFromWorkflow = taskFromWorkflow;
      exports.checkLogin = checkLogin;
      exports.execute = execute;
      exports.runWorkflow = runWorkflow;
      // Embedded in the shared Markdown as CommonJS. Only Node built-ins are available.
      const node_child_process_1 = require("node:child_process");
      const node_fs_1 = require("node:fs");
      const node_os_1 = require("node:os");
      const node_path_1 = require("node:path");
      exports.sessionHome = "/var/lib/gh-aw-codex";
      exports.fileAuth = ["-c", 'cli_auth_credentials_store="file"'];
      function positiveInteger(value, name) {
          if (value === undefined || value === "")
              return undefined;
          const number = Number(value);
          if (!/^[0-9]+$/.test(value) || !Number.isSafeInteger(number) || number < 1) {
              throw new Error(`${name} must be a positive integer`);
          }
          return number;
      }
      function taskFromWorkflow(prompt, vars) {
          if (!prompt.trim())
              throw new Error("Missing workflow instructions");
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
      function codexEnv(home) {
          // Preserve AWF egress settings, not GitHub tokens, provider overrides or API keys.
          const env = { CODEX_HOME: home, PATH: process.env.PATH };
          for (const key of ["HOME", "HTTPS_PROXY", "https_proxy", "SSL_CERT_FILE", "CODEX_CA_CERTIFICATE"]) {
              if (process.env[key])
                  env[key] = process.env[key];
          }
          return env;
      }
      function checkLogin(home, cwd, command = "codex") {
          const status = (0, node_child_process_1.spawnSync)(command, [...exports.fileAuth, "login", "status"], {
              env: codexEnv(home), cwd, encoding: "utf8", timeout: 15000,
          });
          if (status.error)
              throw status.error;
          if (status.status !== 0 || !/^Logged in using ChatGPT$/m.test(status.stdout + status.stderr)) {
              throw new Error("ChatGPT login required. Run pnpm run login.");
          }
      }
      function mcpConfig(path, env) {
          const servers = JSON.parse((0, node_fs_1.readFileSync)(path, "utf8"));
          if (!servers || typeof servers !== "object" || Array.isArray(servers) || !Object.keys(servers).length) {
              throw new Error("Missing native MCP servers. Use tools.cli-proxy: false.");
          }
          const bypass = new Set(["127.0.0.1", "localhost"]);
          const entries = [];
          const startup = positiveInteger(process.env.GH_AW_STARTUP_TIMEOUT, "tools.startup-timeout");
          const timeout = positiveInteger(process.env.GH_AW_TOOL_TIMEOUT, "tools.timeout");
          let index = 0;
          for (const [name, server] of Object.entries(servers)) {
              if (!/^[\w-]+$/.test(name))
                  throw new Error("Invalid gateway server name");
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
              if (startup)
                  options.push(`startup_timeout_sec=${startup}`);
              if (timeout)
                  options.push(`tool_timeout_sec=${timeout}`);
              entries.push(`${JSON.stringify(name)}={${options.join(",")}}`);
          }
          env.NO_PROXY = env.no_proxy = [...bypass].join(",");
          return `mcp_servers={${entries.join(",")}}`;
      }
      function checkAgentDirectory(path) {
          for (const entry of (0, node_fs_1.readdirSync)(path, { withFileTypes: true })) {
              if (entry.isDirectory())
                  checkAgentDirectory((0, node_path_1.join)(path, entry.name));
              else if (!entry.isFile())
                  throw new Error("Expected regular agent files without symlinks");
          }
      }
      function workflowWorkspace(vars, home) {
          const { CODEX_WORKSPACE, GITHUB_WORKSPACE: root, CODEX_SUBSCRIPTION_BRANCH: branch, GITHUB_SHA: sha } = vars;
          if (CODEX_WORKSPACE === undefined || CODEX_WORKSPACE === "false")
              return;
          if (CODEX_WORKSPACE !== "true")
              throw new Error("CODEX_WORKSPACE must be true or false");
          // gh-aw 1.4.8 restores .agents and AGENTS.md for this custom engine on PRs,
          // not AGENTS.override.md or .codex. Never use a PR checkout for discovery.
          if (!branch || vars.GITHUB_REF !== `refs/heads/${branch}` || !sha || !/^[a-f0-9]{40}$/.test(sha) ||
              !["workflow_dispatch", "push", "schedule"].includes(vars.GITHUB_EVENT_NAME ?? "")) {
              throw new Error("Native workspace requires a trusted private default-branch run");
          }
          const session = (0, node_fs_1.realpathSync)(home);
          if (!root || root === node_path_1.sep || root !== (0, node_fs_1.realpathSync)(root) ||
              !(0, node_fs_1.lstatSync)((0, node_path_1.join)(root, ".git"), { throwIfNoEntry: false })?.isDirectory() ||
              (session + node_path_1.sep).startsWith(root + node_path_1.sep) || (root + node_path_1.sep).startsWith(session + node_path_1.sep)) {
              throw new Error("Expected a separate Git checkout in GITHUB_WORKSPACE");
          }
          const git = (...args) => {
              const result = (0, node_child_process_1.spawnSync)("git", ["--no-optional-locks", "-c", `safe.directory=${root}`,
                  "-c", "core.fsmonitor=false", ...args], {
                  cwd: root, env: { PATH: vars.PATH, GIT_CONFIG_NOSYSTEM: "1" }, encoding: "utf8", timeout: 15000,
              });
              if (result.status !== 0)
                  throw new Error("Cannot verify workspace checkout");
              return result.stdout;
          };
          if (git("rev-parse", "HEAD").trim() !== sha)
              throw new Error("Workspace HEAD differs from the trusted revision");
          const paths = ["AGENTS.md", "AGENTS.override.md", ".agents", ".codex"];
          if (git("status", "--porcelain", "--ignored", "--untracked-files=all", "--", ...paths)) {
              throw new Error("Workspace agent files must match the trusted checkout");
          }
          // Codex follows skill symlinks, including when reading host-side skills.
          for (const name of paths) {
              const path = (0, node_path_1.join)(root, name);
              const stat = (0, node_fs_1.lstatSync)(path, { throwIfNoEntry: false });
              if (!stat)
                  continue;
              if (name.startsWith("AGENTS.") ? !stat.isFile() : !stat.isDirectory()) {
                  throw new Error("Expected regular agent files without symlinks");
              }
              if (stat.isDirectory())
                  checkAgentDirectory(path);
          }
          return root;
      }
      function supportsProjectDiscovery(command, filesystem, temp, taskHome) {
          // Probe before linking auth.json. Do not pass gateway headers or workflow secrets.
          const probe = (0, node_child_process_1.spawnSync)(command, ["sandbox", "-P", "gateway", "-c", filesystem, "--", "/bin/true"], {
              cwd: temp, env: { HOME: temp, CODEX_HOME: taskHome, PATH: process.env.PATH }, timeout: 15000, encoding: "utf8",
          });
          if (probe.status === 0)
              return true;
          if (probe.status === 1 && probe.stderr.includes("bwrap: No permissions to create a new namespace"))
              return false;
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
      function execute(task, home, gatewayPath, command = "codex", workspace) {
          const env = codexEnv(home);
          const filesystem = `permissions.gateway.filesystem={":minimal"="read",":workspace_roots"="read",${JSON.stringify(home)}="deny"}`;
          const args = [
              ...exports.fileAuth, "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
              "--disable", "shell_tool", "--disable", "shell_snapshot", "--disable", "view_image", "--disable", "hooks",
              "--disable", "plugins", "--disable", "apps", "--disable", "skill_mcp_dependency_install",
              "-c", 'approval_policy="never"', "-c", 'web_search="disabled"',
              "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"',
              "-c", 'default_permissions="gateway"', "-c", filesystem,
              "-c", 'shell_environment_policy.inherit="none"',
          ];
          if (task.model) {
              if (typeof task.model !== "string" || !/^\w[\w.-]*$/.test(task.model))
                  throw new Error("Expected a native Codex model ID");
              args.push("--model", task.model);
          }
          if (task.effort) {
              if (!["none", "minimal", "low", "medium", "high", "xhigh", "max"].includes(task.effort)) {
                  throw new Error("Invalid CODEX_REASONING_EFFORT");
              }
              args.push("-c", `model_reasoning_effort="${task.effort}"`);
          }
          if (task.verbosity) {
              if (!["low", "medium", "high"].includes(task.verbosity))
                  throw new Error("Invalid CODEX_VERBOSITY");
              args.push("-c", `model_verbosity="${task.verbosity}"`);
          }
          if (task.agentsEnabled !== undefined)
              args.push("-c", `agents.enabled=${task.agentsEnabled}`);
          if (task.agentConcurrency)
              args.push("-c", `agents.max_concurrent_threads_per_session=${task.agentConcurrency}`);
          if (gatewayPath)
              args.push("-c", mcpConfig(gatewayPath, env));
          const temp = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "codex-subscription-"));
          let taskHome;
          try {
              checkLogin(home, temp, command);
              if (workspace) {
                  taskHome = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)(home, "task-"));
                  if (!supportsProjectDiscovery(command, filesystem, temp, taskHome)) {
                      args.push("-c", "project_doc_max_bytes=0");
                      linkProjectInstructions(workspace, temp, taskHome);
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
              if (!Number.isInteger(minutes) || minutes < 1 || minutes > 360)
                  throw new Error("Invalid workflow timeout");
              const result = (0, node_child_process_1.spawnSync)(command, [...args, "-"], {
                  cwd: workspace ?? temp, env, input: task.prompt, encoding: "utf8", timeout: minutes * 60000,
                  stdio: ["pipe", "pipe", "ignore"],
              });
              if (result.error)
                  throw result.error;
              if (result.status !== 0)
                  throw new Error(`Codex failed: ${result.signal || result.status}`);
              const answer = result.stdout.trim();
              if (!answer)
                  throw new Error("Codex returned an empty response");
              return answer;
          }
          finally {
              if (taskHome)
                  (0, node_fs_1.rmSync)(taskHome, { recursive: true, force: true });
              (0, node_fs_1.rmSync)(temp, { recursive: true, force: true });
          }
      }
      function runWorkflow() {
          const { GH_AW_PROMPT, GH_AW_MCP_CONFIG, GH_AW_SAFE_OUTPUTS, CODEX_SUBSCRIPTION_HOME } = process.env;
          if (!GH_AW_PROMPT || !CODEX_SUBSCRIPTION_HOME)
              throw new Error("Missing gh-aw prompt or Codex home");
          if (GH_AW_SAFE_OUTPUTS && !GH_AW_MCP_CONFIG)
              throw new Error("Missing Safe Outputs gateway");
          const task = taskFromWorkflow((0, node_fs_1.readFileSync)(GH_AW_PROMPT, "utf8"), process.env);
          const workspace = workflowWorkspace(process.env, CODEX_SUBSCRIPTION_HOME);
          const answer = execute(task, CODEX_SUBSCRIPTION_HOME, GH_AW_MCP_CONFIG, process.argv[2], workspace);
          for (const line of answer.split(/[\r\n]+/))
              console.log("Codex: " + line);
      }
      runWorkflow();
---
