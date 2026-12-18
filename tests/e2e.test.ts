import assert from "node:assert/strict";
import { test } from "node:test";
import { checkTarget, scenarios, verify } from "../scripts/e2e.ts";

test("sync is restricted to the bound private test project owned by the active user", () => {
  const repo = "user/gh-aw-codex-subscription-e2e";
  const remote = {
    nameWithOwner: repo,
    id: "original",
    visibility: "PRIVATE",
    viewerPermission: "ADMIN",
    defaultBranchRef: { name: "main" },
  };
  checkTarget(repo, "user", remote, "original");
  for (const change of [
    { visibility: "PUBLIC" },
    { id: "replacement" },
    { viewerPermission: "WRITE" },
    { defaultBranchRef: { name: "feature" } },
    { nameWithOwner: "user/gh-aw-codex-subscription" },
  ]) {
    assert.throws(() => checkTarget(repo, "user", { ...remote, ...change }, "original"));
  }
  assert.throws(() => checkTarget(repo, "other", remote));
  assert.throws(() => checkTarget("user/gh-aw-codex-subscription", "user", remote));
});

test("bulk runs never publish issues and unrecognized scenarios never dispatch", () => {
  assert.deepEqual(scenarios("--all"), [
    "session",
    "workspace",
    "sandbox",
    "github-mcp",
    "delegation",
  ]);
  assert.deepEqual(scenarios("issue"), ["issue"]);
  for (const scenario of ["", "all", "constructor", "../issue", "workspace.lock.yml"]) {
    assert.throws(() => scenarios(scenario));
  }
});

const call = (server: string, name: string, path?: string) =>
  JSON.stringify({
    method: "tools/call",
    server_id: server,
    payload: { params: { name, arguments: { path } } },
  }) + "\n";
const noop = call("safeoutputs", "noop");

test("a passing workflow must have one matching output and one gateway call", () => {
  const output =
    JSON.stringify({ type: "noop", message: "cedar-8417:cobalt-3926:birch-6503" }) + "\n";
  verify("workspace", output, noop, 123);
  for (const wrong of ["", "invalid", output + output, output.replace("birch", "wrong")]) {
    assert.throws(() => verify("workspace", wrong, noop, 123));
  }
  for (const wrong of ["", noop + noop, call("safeoutputs", "create_issue")]) {
    assert.throws(() => verify("workspace", output, wrong, 123));
  }
  const issue = JSON.stringify({
    type: "create_issue",
    title: "Codex subscription via gh-aw Safe Outputs (run 123)",
  });
  verify("issue", issue, call("safeoutputs", "create_issue"), 123);
  assert.throws(() => verify("issue", issue, call("safeoutputs", "create_issue"), 456));
  assert.throws(() => verify("session", issue, noop, 123));
  const sandboxOut =
    JSON.stringify({ type: "noop", message: "cedar-8417:maple-5741:harbor-2638" }) + "\n";
  verify("sandbox", sandboxOut, noop, 123);
  assert.throws(() =>
    verify(
      "sandbox",
      sandboxOut,
      call("github", "get_file_contents", "tests/delegation-fixture.txt") + noop,
      123,
    ),
  );
});

test("GitHub MCP checks count fixture reads, not directory listings", () => {
  const read = call("github", "get_file_contents", "tests/delegation-fixture.txt");
  const list = call("github", "get_file_contents", "tests");
  const output = JSON.stringify({ type: "noop", message: "maple-5741:harbor-2638" });
  verify("delegation", output, list + read + read + noop, 123);
  assert.throws(() => verify("delegation", output, list + read + noop, 123));
  verify("github-mcp", JSON.stringify({ type: "noop", message: "maple-5741" }), read + noop, 123);
});
