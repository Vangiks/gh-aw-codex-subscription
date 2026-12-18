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
      function execute(task, home, gatewayPath, command = "codex") {
          const env = codexEnv(home);
          const args = [
              ...exports.fileAuth, "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
              "--disable", "shell_tool", "--disable", "view_image", "--disable", "hooks",
              "--disable", "plugins", "--disable", "apps", "--disable", "skill_mcp_dependency_install",
              "-c", 'approval_policy="never"', "-c", 'web_search="disabled"', "-c", "project_doc_max_bytes=0",
              "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"',
              "-c", 'default_permissions="gateway"',
              "-c", `permissions.gateway.filesystem={":minimal"="read",":workspace_roots"="read",${JSON.stringify(home)}="deny"}`,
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
          // Workspace access is delegated to the workflow's external MCP servers.
          // The CLI cannot load repository config, shell commands or hooks from a checkout.
          const cwd = (0, node_fs_1.mkdtempSync)((0, node_path_1.join)((0, node_os_1.tmpdir)(), "codex-subscription-"));
          try {
              checkLogin(home, cwd, command);
              const minutes = Number(process.env.GH_AW_TIMEOUT_MINUTES || 5);
              if (!Number.isInteger(minutes) || minutes < 1 || minutes > 360)
                  throw new Error("Invalid workflow timeout");
              const result = (0, node_child_process_1.spawnSync)(command, [...args, "-"], {
                  cwd, env, input: task.prompt, encoding: "utf8", timeout: minutes * 60000,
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
              (0, node_fs_1.rmSync)(cwd, { recursive: true, force: true });
          }
      }
      function runWorkflow() {
          const { GH_AW_PROMPT, GH_AW_MCP_CONFIG, GH_AW_SAFE_OUTPUTS, CODEX_SUBSCRIPTION_HOME } = process.env;
          if (!GH_AW_PROMPT || !CODEX_SUBSCRIPTION_HOME)
              throw new Error("Missing gh-aw prompt or Codex home");
          if (GH_AW_SAFE_OUTPUTS && !GH_AW_MCP_CONFIG)
              throw new Error("Missing Safe Outputs gateway");
          const task = taskFromWorkflow((0, node_fs_1.readFileSync)(GH_AW_PROMPT, "utf8"), process.env);
          const answer = execute(task, CODEX_SUBSCRIPTION_HOME, GH_AW_MCP_CONFIG, process.argv[2]);
          for (const line of answer.split(/[\r\n]+/))
              console.log("Codex: " + line);
      }
      runWorkflow();
---
