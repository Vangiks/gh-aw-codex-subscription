import { execFileSync, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import { connect, createServer, type Server, type Socket } from "node:net";
import { sessionHome } from "./engine.ts";

export const defaultBrokerDir = "/run/gh-aw-codex-exec";
export const sandboxImage = "codex-exec-sandbox:local";

export interface BrokerOptions {
  brokerDir?: string;
  allowedRoot?: string;
  image?: string;
  mountHostSystem?: boolean;
  nodeExecutable?: string;
}

export function validateSandboxRequest(raw: string, allowedRoot: string) {
  let parsed: { workspace?: unknown; mode?: unknown };
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Invalid sandbox request");
  }
  if (parsed.mode !== "read-only") throw new Error("Unsupported sandbox mode");
  const { workspace } = parsed;
  if (typeof workspace !== "string" || !workspace.startsWith("/") || /[\0\r\n]/.test(workspace)) {
    throw new Error("Invalid sandbox workspace path");
  }
  const root = realpathSync(allowedRoot);
  const resolved = realpathSync(workspace);
  if (resolved !== workspace) throw new Error("Workspace path must not contain symlinks");
  const rel = relative(root, resolved);
  const parts = rel.split(sep).filter(Boolean);
  if (!rel || rel.startsWith("..") || rel.includes(`${sep}..`) || parts.length < 1) {
    throw new Error("Workspace is outside the allowed root");
  }
  if (existsSync(sessionHome)) {
    const session = realpathSync(sessionHome);
    if (resolved === session || (resolved + sep).startsWith(session + sep) || (session + sep).startsWith(resolved + sep)) {
      throw new Error("Workspace must not overlap the session directory");
    }
  }
  if (!lstatSync(join(resolved, ".git"), { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error("Expected a Git checkout with a .git directory");
  }
  const gitConfig = join(resolved, ".git/config");
  if (lstatSync(gitConfig, { throwIfNoEntry: false })?.isFile()) {
    const text = readFileSync(gitConfig, "utf8");
    if (/extraheader|authorization\s*:/i.test(text)) {
      throw new Error("Refusing to mount workspace with active Git credentials");
    }
  }
  return { workspace: resolved, mode: "read-only" as const };
}

export function importSandboxImage(tag = sandboxImage) {
  const uid = process.getuid?.() ?? 1001;
  const gid = process.getgid?.() ?? 1001;
  const root = mkdtempSync(join(tmpdir(), "codex-sandbox-rootfs-"));
  try {
    for (const dir of ["usr", "opt/codex", "opt/node", "tmp", "run/codex-exec", "etc", "home/runner/_work"]) {
      mkdirSync(join(root, dir), { recursive: true });
    }
    for (const [link, target] of [["bin", "usr/bin"], ["sbin", "usr/sbin"], ["lib", "usr/lib"], ["lib64", "usr/lib64"]]) {
      symlinkSync(target, join(root, link));
    }
    writeFileSync(join(root, "etc/passwd"),
      `root:x:0:0:root:/tmp:/bin/false\nrunner:x:${uid}:${gid}:runner:/tmp:/bin/bash\nnobody:x:65534:65534:nobody:/tmp:/bin/false\n`);
    writeFileSync(join(root, "etc/group"), `root:x:0:\nrunner:x:${gid}:\nnogroup:x:65534:\n`);
    const tar = execFileSync("tar", ["-C", root, "-cf", "-", "."], { maxBuffer: 4 * 1024 * 1024 });
    execFileSync("docker", ["import", "-", tag], { input: tar, stdio: ["pipe", "ignore", "inherit"] });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const containerScript = `
const net = require("node:net");
const fs = require("node:fs");
const { spawn } = require("node:child_process");
const sock = "/run/codex-exec/exec.sock";
const srv = spawn("/opt/codex/bin/codex-exec-server", [
  "--listen", "ws://127.0.0.1:0",
  "--concurrent-requests", "16",
  "--linux-sandbox-pid-namespace", "inherit",
], {
  cwd: process.cwd(),
  env: { PATH: "/usr/local/bin:/usr/bin:/bin", HOME: "/tmp" },
  stdio: ["ignore", "pipe", "inherit"],
});
srv.on("exit", code => process.exit(code ?? 1));
let output = "";
let started = false;
srv.stdout.on("data", chunk => {
  if (started) return;
  output += chunk.toString("utf8");
  const match = /ws:\\/\\/127\\.0\\.0\\.1:(\\d+)/.exec(output);
  if (!match) return;
  started = true;
  const port = Number(match[1]);
  const unix = net.createServer(client => {
    const upstream = net.connect(port, "127.0.0.1");
    client.pipe(upstream);
    upstream.pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
  });
  unix.listen(sock, () => fs.chmodSync(sock, 0o600));
});
`;

function waitForSocket(path: string, container: string, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise<void>((resolve, reject) => {
    const poll = () => {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) return resolve();
      if (Date.now() >= deadline) return reject(new Error("Timed out waiting for isolated exec-server"));
      setTimeout(poll, 50);
    };
    poll();
  });
}

export async function startBroker(options: BrokerOptions = {}) {
  const brokerDir = options.brokerDir ?? defaultBrokerDir;
  const allowedRoot = options.allowedRoot ?? "/home/runner/_work";
  const image = options.image ?? sandboxImage;
  const mountHostSystem = options.mountHostSystem ?? (image === sandboxImage);
  const nodeExecutable = options.nodeExecutable ?? (mountHostSystem ? "/opt/node/bin/node" : "node");
  const uid = process.getuid?.() ?? 1001;
  const gid = process.getgid?.() ?? 1001;

  mkdirSync(brokerDir, { recursive: true, mode: 0o755 });
  chmodSync(brokerDir, 0o755);
  const brokerSocket = join(brokerDir, "broker.sock");
  rmSync(brokerSocket, { force: true });

  const cleanups = new Set<() => Promise<void>>();
  const destroyAll = () => Promise.all([...cleanups].map(cleanup => cleanup()));

  const server: Server = createServer(control => {
    let buffer = "";
    let initialized = false;
    let sessionCleanup: (() => Promise<void>) | undefined;
    const timer = setTimeout(() => control.destroy(), 5000);

    const fail = (message: string) => {
      clearTimeout(timer);
      if (!control.destroyed) control.end(JSON.stringify({ ok: false, error: message }) + "\n");
    };

    control.on("close", () => {
      clearTimeout(timer);
      void sessionCleanup?.();
    });
    control.on("error", () => {
      clearTimeout(timer);
      void sessionCleanup?.();
    });

    control.on("data", async chunk => {
      if (initialized) return;
      buffer += chunk.toString("utf8");
      if (buffer.length > 4096) return fail("Sandbox request too large");
      const newline = buffer.indexOf("\n");
      if (newline === -1) return;
      initialized = true;
      clearTimeout(timer);

      let workspace: string;
      try {
        ({ workspace } = validateSandboxRequest(buffer.slice(0, newline), allowedRoot));
      } catch (error) {
        return fail(error instanceof Error ? error.message : "Invalid sandbox request");
      }

      const id = randomBytes(16).toString("hex");
      const container = `codex-exec-${id}`;
      const innerDir = mkdtempSync(join(tmpdir(), `codex-exec-inner-${id}-`));
      chmodSync(innerDir, 0o700);
      const innerSocket = join(innerDir, "exec.sock");
      const sessionName = `s-${id}.sock`;
      const sessionSocket = join(brokerDir, sessionName);
      let proxy: Server | undefined;
      let cleanupPromise: Promise<void> | undefined;

      const cleanup = () => {
        if (cleanupPromise) return cleanupPromise;
        cleanups.delete(cleanup);
        proxy?.close();
        rmSync(sessionSocket, { force: true });
        cleanupPromise = new Promise<void>(resolve => {
          const rm = spawn("docker", ["rm", "-f", container], { stdio: "ignore" });
          const finish = () => {
            rmSync(innerDir, { recursive: true, force: true });
            resolve();
          };
          rm.on("close", finish);
          rm.on("error", finish);
        });
        return cleanupPromise;
      };
      sessionCleanup = cleanup;
      cleanups.add(cleanup);

      try {
        const dockerArgs = [
          "run", "-d", "--name", container,
          "--network", "none", "--read-only",
          "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
          "--user", `${uid}:${gid}`,
          "--pids-limit", "64", "--memory", "512m",
          "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=64m",
        ];
        if (mountHostSystem) {
          dockerArgs.push(
            "-v", "/usr:/usr:ro",
            "-v", "/opt/codex:/opt/codex:ro",
            "-v", "/home/runner/externals/node24:/opt/node:ro",
          );
        }
        dockerArgs.push(
          "-v", `${innerDir}:/run/codex-exec:rw`,
          "-v", `${workspace}:${workspace}:ro`,
          "-w", workspace,
          "--entrypoint", nodeExecutable,
          image, "-e", containerScript,
        );
        execFileSync("docker", dockerArgs, { stdio: ["ignore", "ignore", "pipe"], timeout: 15000 });
        await waitForSocket(innerSocket, container);
        if (control.destroyed) {
          await cleanup();
          return;
        }

        proxy = createServer((client: Socket) => {
          const upstream = connect(innerSocket);
          client.pipe(upstream);
          upstream.pipe(client);
          client.on("error", () => upstream.destroy());
          upstream.on("error", () => client.destroy());
        });
        await new Promise<void>((resolve, reject) => {
          proxy!.once("error", reject);
          proxy!.listen(sessionSocket, () => {
            chmodSync(sessionSocket, 0o666);
            resolve();
          });
        });
        if (control.destroyed) {
          await cleanup();
          return;
        }
        control.write(JSON.stringify({ ok: true, socket: sessionName }) + "\n");
      } catch (error) {
        await cleanup();
        fail(error instanceof Error ? error.message : "Failed to start isolated exec-server");
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(brokerSocket, () => {
      chmodSync(brokerSocket, 0o666);
      resolve();
    });
  });

  return {
    socketPath: brokerSocket,
    close: async () => {
      await new Promise<void>(resolve => server.close(() => resolve()));
      rmSync(brokerSocket, { force: true });
      await destroyAll();
    },
  };
}

if (import.meta.main) {
  const allowedRoot = process.argv[2] || "/home/runner/_work";
  importSandboxImage();
  const broker = await startBroker({ allowedRoot });
  const stop = () => {
    broker.close().finally(() => process.exit(0));
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}
