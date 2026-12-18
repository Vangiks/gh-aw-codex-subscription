// Container-side operations run under the session volume's exclusive lock.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { connect, createServer } from "node:net";
import { checkLogin, execute, fileAuth, sessionHome } from "./engine.ts";

function login(browser: boolean) {
  const args = [...fileAuth, "login"];
  if (!browser) {
    args.push("--device-auth");
  }
  const child = spawn("codex", args, {
    stdio: "inherit",
    env: { HOME: process.env.HOME, PATH: process.env.PATH, CODEX_HOME: sessionHome },
  });
  child.on("exit", code => process.exit(code ?? 1));
}

switch (process.argv[2]) {
  case "login-browser":
    // Docker forwards host loopback to the container interface; Codex only
    // listens on container loopback. Never parse or log the OAuth callback.
    createServer(browser => {
      const codex = connect(1455, "127.0.0.1");
      browser.on("error", () => codex.destroy());
      codex.on("error", () => browser.destroy());
      browser.pipe(codex).pipe(browser);
    }).listen(1456, "0.0.0.0", () => login(true));
    break;
  case "login":
    login(false);
    break;
  case "status":
    checkLogin(sessionHome, process.cwd());
    console.log("Logged in using ChatGPT");
    break;
  case "preview": {
    const task = JSON.parse(readFileSync(0, "utf8"));
    console.log(await execute({ ...task, sandbox: undefined }, sessionHome));
    break;
  }
  default:
    throw new Error("Expected login, login-browser, status or preview");
}
