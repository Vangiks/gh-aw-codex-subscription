import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import ts from "typescript";
import { parse, stringify } from "yaml";
import { execBrokerDir, sessionHome, taskFromWorkflow, type Task } from "./engine.ts";
import { cachePlan, compose, start, watch } from "./runner.ts";

const engineFile = "engine/codex-subscription.md";

// gh-aw executes this beside its standard converter on the runner. Only pass
// gateway endpoints, never original server commands, to the Codex sandbox.
const gatewayAdapter = `require("./shim.cjs");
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
`;

export function renderEngine() {
  const { outputText } = ts.transpileModule(readFileSync("src/engine.ts", "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const engine = {
    id: "codex-subscription",
    "display-name": "Codex Subscription",
    description: "Codex CLI using the runner's persistent ChatGPT login",
    provider: { name: "codex-subscription" },
    behaviors: {
      capabilities: { "tools-allowlist": true },
      mcp: { "config-adapter": gatewayAdapter },
      execution: {
        "command-name": "/opt/codex/bin/codex",
        "step-name": "Run Codex with ChatGPT login",
        "model-env-var": "CODEX_SUBSCRIPTION_MODEL",
        "mcp-config-env-var": "GH_AW_MCP_CONFIG",
        env: {
          CODEX_SUBSCRIPTION_HOME: sessionHome,
          CODEX_SUBSCRIPTION_EXEC: execBrokerDir,
          CODEX_SUBSCRIPTION_BRANCH:
            "${{ github.event.repository.private == true && github.event.repository.default_branch || '' }}",
          CODEX_SUBSCRIPTION_PR_BASE_SHA:
            "${{ github.event.repository.private == true && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == github.event.repository.default_branch && github.event.pull_request.base.sha || '' }}",
          CODEX_SUBSCRIPTION_PR_HEAD_SHA:
            "${{ github.event.repository.private == true && github.event.pull_request.head.repo.full_name == github.repository && github.event.pull_request.base.ref == github.event.repository.default_branch && github.event.pull_request.head.sha || '' }}",
        },
      },
      "harness-script":
        outputText +
        "runWorkflow().catch(error => { console.error(error); process.exitCode = 1; });\n",
    },
  };
  return (
    "---\n# Generated from src/engine.ts by pnpm run build.\n" +
    stringify({ engine }, { lineWidth: 0 }) +
    "---\n"
  );
}

function build() {
  mkdirSync("engine", { recursive: true });
  writeFileSync(engineFile, renderEngine());
}

function setup(lockPath?: string) {
  build();
  let plan: { actions: string[]; agent?: string } = { actions: [] };
  if (lockPath) {
    const lock = readFileSync(lockPath, "utf8");
    const manifest = JSON.parse(/^# gh-aw-manifest: (.+)$/m.exec(lock)?.[1] ?? "{}");
    const { jobs } = parse(lock);
    const uses = jobs.agent.steps.flatMap((step: { uses?: string }) => step.uses ?? []);
    plan = cachePlan(
      uses,
      manifest.containers.map((c: { pinned_image: string }) => c.pinned_image),
    );
  }
  mkdirSync(".build", { recursive: true });
  writeFileSync(".build/cache.json", JSON.stringify(plan, null, 2));
  compose(["build", "codex"]);
}

export function readTask(path: string) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(readFileSync(path, "utf8"));
  if (!match) {
    throw new Error("Expected a Markdown workflow with YAML frontmatter");
  }
  const { engine, model } = parse(match[1]);
  if ((engine?.id ?? engine) !== "codex-subscription") {
    throw new Error("Expected engine: codex-subscription");
  }
  const task = taskFromWorkflow(match[2].trim(), engine.env ?? {});
  task.model = engine.model ?? model ?? task.model;
  return task;
}

function preview(task: Task) {
  // Only live adapter sources and the explicit prompt, never the host checkout.
  compose(
    ["run", "--rm", "-T", "-v", `${resolve("src")}:/opt/subscription/src:ro`, "codex", "preview"],
    JSON.stringify(task),
  );
}

async function main([command, ...args]: string[]) {
  switch (command) {
    case "build":
      return build();
    case "setup": {
      const { values } = parseArgs({ args, options: { cache: { type: "string" } } });
      return setup(values.cache);
    }
    case "login": {
      const { values } = parseArgs({
        args,
        options: { browser: { type: "boolean" }, "device-auth": { type: "boolean" } },
      });
      if (values.browser && values["device-auth"]) {
        throw new Error("Choose one login method");
      }
      if (values["device-auth"]) {
        return compose(["run", "--rm", "codex", "login"]);
      }
      return compose(["run", "--rm", "-p", "127.0.0.1:1455:1456", "codex", "login-browser"]);
    }
    case "doctor": {
      const { values } = parseArgs({ args, options: { live: { type: "boolean" } } });
      execFileSync("docker", ["info", "--format", "Docker {{.ServerVersion}}"], {
        stdio: "inherit",
      });
      compose(["version"]);
      compose(["--profile", "actions", "config", "-q"]);
      const gh = spawnSync("gh", ["auth", "status", "--active", "--hostname", "github.com"], {
        stdio: "ignore",
      });
      if (gh.status === 0) {
        console.log("GitHub CLI authenticated");
      } else {
        console.warn(
          "Could not verify the active GitHub CLI account; needed for pnpm start, not local previews.",
        );
      }
      compose(["run", "--rm", "-T", "codex", "check"]);
      compose(["run", "--rm", "-T", "codex", "status"]);
      if (values.live) {
        const expected = "CODEX_SUBSCRIPTION_OK";
        const answer = execFileSync(
          "docker",
          ["compose", "run", "--rm", "-T", "codex", "preview"],
          {
            encoding: "utf8",
            input: JSON.stringify({
              prompt: `Reply with exactly ${expected} and nothing else. Do not use any tools.`,
            }),
          },
        ).trim();
        if (answer !== expected) {
          throw new Error("Unexpected Codex response");
        }
        console.log(answer);
      }
      return;
    }
    case "preview": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: { stdin: { type: "boolean" } },
      });
      if (positionals.length !== 1) {
        throw new Error("Usage: pnpm preview WORKFLOW.md [--stdin]");
      }
      const task = readTask(positionals[0]);
      if (values.stdin) {
        task.prompt += "\n\n" + readFileSync(0, "utf8");
      }
      return preview(task);
    }
    case "start":
      if (args.length !== 1) {
        throw new Error("Usage: pnpm start OWNER/REPO");
      }
      return start(args[0]);
    case "watch": {
      const { values, positionals } = parseArgs({
        args,
        allowPositionals: true,
        options: {
          interval: { type: "string" },
          label: { type: "string" },
          once: { type: "boolean" },
        },
      });
      if (!positionals.length) {
        throw new Error(
          "Usage: pnpm watch OWNER/REPO [OWNER/REPO ...] [--interval SEC] [--label NAME]",
        );
      }
      const intervalSeconds = values.interval === undefined ? undefined : Number(values.interval);
      return await watch(positionals, {
        intervalSeconds,
        label: values.label,
        once: values.once,
      });
    }
    default:
      throw new Error("Expected build, setup, login, doctor, preview, start or watch");
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
