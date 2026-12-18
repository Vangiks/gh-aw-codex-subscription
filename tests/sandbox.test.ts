import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { agentMaskMounts, validateSandboxRequest } from "../src/sandbox.ts";

function setupWorkspaces(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), "sandbox-validate-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const allowed = join(base, "_work");
  const repo = join(allowed, "owner-repo", "owner-repo");
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q"], { cwd: repo });
  return { base, allowed, repo };
}

test("broker validation accepts only a clean Git checkout inside the allowed root", t => {
  const { base, allowed, repo } = setupWorkspaces(t);
  assert.deepEqual(
    validateSandboxRequest(JSON.stringify({ workspace: repo, mode: "read-only" }), allowed),
    { workspace: repo, mode: "read-only", maskAgentPaths: false },
  );

  // Outside allowed root or the root itself
  for (const invalid of [base, allowed, "/tmp", "relative/path", `${repo}\n`]) {
    assert.throws(() =>
      validateSandboxRequest(JSON.stringify({ workspace: invalid, mode: "read-only" }), allowed),
    );
  }

  // Unsupported modes
  for (const mode of ["", "danger-full-access", "workspace-write", undefined]) {
    assert.throws(() => validateSandboxRequest(JSON.stringify({ workspace: repo, mode }), allowed));
  }

  // Symlinked workspace path must be rejected
  const linked = join(allowed, "linked");
  symlinkSync(repo, linked);
  assert.throws(
    () => validateSandboxRequest(JSON.stringify({ workspace: linked, mode: "read-only" }), allowed),
    /symlinks/,
  );

  // Directory without .git must be rejected
  const plain = join(allowed, "plain");
  mkdirSync(plain);
  assert.throws(
    () => validateSandboxRequest(JSON.stringify({ workspace: plain, mode: "read-only" }), allowed),
    /\.git/,
  );

  // Uncleaned Git credentials in .git/config must be rejected
  writeFileSync(
    join(repo, ".git/config"),
    '[http "https://github.com/"]\n\textraheader = AUTHORIZATION: basic secret\n',
  );
  assert.throws(
    () => validateSandboxRequest(JSON.stringify({ workspace: repo, mode: "read-only" }), allowed),
    /credentials/,
  );
});

test("maskAgentPaths rejects symlinks and builds read-only empty masks for existing agent paths", t => {
  const { allowed, repo } = setupWorkspaces(t);
  writeFileSync(join(repo, "AGENTS.md"), "pr-agents");
  writeFileSync(join(repo, "AGENTS.override.md"), "pr-override");
  mkdirSync(join(repo, ".agents/skills/evil"), { recursive: true });
  writeFileSync(join(repo, ".agents/skills/evil/SKILL.md"), "evil");

  assert.deepEqual(
    validateSandboxRequest(
      JSON.stringify({ workspace: repo, mode: "read-only", maskAgentPaths: true }),
      allowed,
    ),
    { workspace: repo, mode: "read-only", maskAgentPaths: true },
  );
  assert.throws(() =>
    validateSandboxRequest(
      JSON.stringify({ workspace: repo, mode: "read-only", maskAgentPaths: "yes" }),
      allowed,
    ),
  );

  const maskDir = mkdtempSync(join(tmpdir(), "sandbox-mask-"));
  t.after(() => rmSync(maskDir, { recursive: true, force: true }));
  const mounts = agentMaskMounts(repo, maskDir);
  assert.equal(mounts.length, 6);
  assert.ok(mounts.includes(`${join(maskDir, "empty-file")}:${join(repo, "AGENTS.md")}:ro`));
  assert.ok(
    mounts.includes(`${join(maskDir, "empty-file")}:${join(repo, "AGENTS.override.md")}:ro`),
  );
  assert.ok(mounts.includes(`${join(maskDir, "empty-dir")}:${join(repo, ".agents")}:ro`));
  assert.ok(!mounts.some(arg => arg.includes(".codex")));

  symlinkSync("/etc/passwd", join(repo, ".codex"));
  assert.throws(
    () =>
      validateSandboxRequest(
        JSON.stringify({ workspace: repo, mode: "read-only", maskAgentPaths: true }),
        allowed,
      ),
    /symlinked/,
  );
  assert.throws(() => agentMaskMounts(repo, maskDir), /symlinked/);
});
