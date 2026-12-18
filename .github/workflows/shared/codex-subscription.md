---
engine:
  id: codex-subscription
  display-name: Codex Subscription
  description: Prompt-only Codex CLI using the runner's persistent ChatGPT login
  provider:
    name: codex-subscription
  behaviors:
    execution:
      command-name: codex
      step-name: Run Codex with ChatGPT login
      model-env-var: CODEX_SUBSCRIPTION_MODEL
      env:
        CODEX_SUBSCRIPTION_HOME: /var/lib/gh-aw-codex
    harness-script: |
      const { spawnSync } = require("node:child_process");
      const { readFileSync, mkdtempSync, rmSync } = require("node:fs");
      const { tmpdir } = require("node:os");
      const { join } = require("node:path");

      const prompt = readFileSync(process.env.GH_AW_PROMPT, "utf8");
      if (!prompt.trim()) throw new Error("Missing workflow instructions");

      // Do not inherit provider overrides, API keys, or the GitHub token.
      const env = {
        HOME: process.env.HOME,
        PATH: process.env.PATH,
        CODEX_HOME: process.env.CODEX_SUBSCRIPTION_HOME,
      };
      if (!env.CODEX_HOME) throw new Error("Missing CODEX_SUBSCRIPTION_HOME");
      // AWF routes allowed destinations through its HTTPS proxy.
      for (const key of ["HTTPS_PROXY", "https_proxy", "SSL_CERT_FILE", "CODEX_CA_CERTIFICATE"]) {
        if (process.env[key]) env[key] = process.env[key];
      }
      const cwd = mkdtempSync(join(tmpdir(), "codex-subscription-"));
      try {
        const config = ["-c", 'cli_auth_credentials_store="file"'];
        const status = spawnSync("codex", [...config, "login", "status"], { cwd, env, encoding: "utf8" });
        if (status.error) throw status.error;
        if (status.status !== 0 || !/^Logged in using ChatGPT$/m.test(status.stdout + status.stderr)) {
          throw new Error("ChatGPT login required. Run codex login --device-auth with the runner's CODEX_HOME");
        }

        const args = [
          ...config, "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config",
          "--ignore-rules", "--sandbox", "read-only", "--disable", "shell_tool",
          "--disable", "plugins", "-c", 'web_search="disabled"',
          "-c", "project_doc_max_bytes=0",
          "-c", 'forced_login_method="chatgpt"', "-c", 'model_provider="openai"',
        ];
        if (process.env.CODEX_SUBSCRIPTION_MODEL) {
          args.push("--model", process.env.CODEX_SUBSCRIPTION_MODEL);
        }
        const result = spawnSync("codex", [...args, "-"], {
          cwd, env, input: prompt, encoding: "utf8", timeout: 240000,
        });
        if (result.error) throw result.error;
        if (result.status !== 0) throw new Error(`Codex failed: ${result.signal || result.status}`);
        const answer = result.stdout.trim();
        if (!answer) throw new Error("Codex returned an empty response");
        const expected = process.env.CODEX_SUBSCRIPTION_EXPECT;
        if (expected && answer !== expected) throw new Error("Unexpected smoke test response");
        for (const line of answer.split(/\r?\n/)) console.log("Codex: " + line);
        // A successful CLI exit is not a terminal result for gh-aw. Only
        // acknowledge a verified probe, never arbitrary generated output.
        if (expected && process.env.GH_AW_SAFE_OUTPUTS) {
          const message = "Codex returned the expected response using ChatGPT login.";
          const receipt = spawnSync("safeoutputs", ["noop", JSON.stringify({ message })], {
            cwd, timeout: 15000, stdio: "inherit",
          });
          if (receipt.error) throw receipt.error;
          if (receipt.status !== 0) throw new Error("Failed to record safeoutputs noop");
        }
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
---
