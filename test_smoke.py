"""Offline tests for the imported engine and its compiled Actions job."""

import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

import yaml

from smoke import WORKFLOWS, markdown


class SubscriptionTest(unittest.TestCase):
    def test_compiled_job(self):
        workflow = yaml.safe_load((WORKFLOWS / "subscription-smoke.lock.yml").read_text())
        jobs = workflow["jobs"]
        self.assertNotIn("detection", jobs)
        self.assertNotIn("safe_outputs", jobs)
        self.assertIn("github.event.repository.private == true", jobs["activation"]["if"])
        agent = jobs["agent"]
        self.assertEqual(agent["runs-on"], ["self-hosted", "linux", "codex-subscription"])
        self.assertEqual(agent["permissions"], {"contents": "read"})
        steps = agent["steps"]
        definition, _ = markdown(WORKFLOWS / "shared/codex-subscription.md")
        harness = definition["engine"]["behaviors"]["harness-script"]
        self.assertTrue(any(harness in step.get("run", "") for step in steps))
        execution = next(step for step in steps if step.get("id") == "agentic_execution")
        home = execution["env"]["CODEX_SUBSCRIPTION_HOME"]
        self.assertIn(f"--mount {home}:{home}:rw", execution["run"])
        self.assertIn("awf --config", execution["run"])
        self.assertIn("mcp-cli/bin", execution["run"])
        self.assertIn("GH_AW_SAFE_OUTPUTS", execution["env"])
        self.assertEqual(execution["env"]["CODEX_SUBSCRIPTION_EXPECT"], "CODEX_SUBSCRIPTION_OK")

    def invoke(self, login, response="CODEX_SUBSCRIPTION_OK", exit_code=0, receipt_exit=None):
        with tempfile.TemporaryDirectory() as tmp:
            fake = Path(tmp) / "codex"
            fake.write_text(f"""#!/usr/bin/env python3
import os, sys
assert os.environ["CODEX_HOME"] == {tmp!r}
assert not set(os.environ).intersection(["OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "GITHUB_TOKEN"])
if sys.argv[-2:] == ["login", "status"]:
    print({login!r}, file=sys.stderr)
    sys.exit(0)
assert {login!r} == "Logged in using ChatGPT"
assert 'forced_login_method="chatgpt"' in sys.argv
assert "--ignore-user-config" in sys.argv
assert sys.argv[-1] == "-"
assert "CODEX_SUBSCRIPTION_OK" in sys.stdin.read()
print({response!r})
sys.exit({exit_code})
""")
            fake.chmod(0o700)
            env = dict(os.environ, PATH=tmp + os.pathsep + os.environ["PATH"])
            env.pop("GH_AW_SAFE_OUTPUTS", None)
            if receipt_exit is not None:
                env["GH_AW_SAFE_OUTPUTS"] = str(Path(tmp) / "outputs.jsonl")
                tool = Path(tmp) / "safeoutputs"
                tool.write_text(f"""#!/usr/bin/env python3
import json, sys
assert sys.argv[1] == "noop"
assert json.loads(sys.argv[2])["message"]
print("noop called")
sys.exit({receipt_exit})
""")
                tool.chmod(0o700)
            for name in ("OPENAI_API_KEY", "CODEX_API_KEY", "OPENAI_BASE_URL", "GITHUB_TOKEN"):
                env[name] = "must-not-be-passed"
            return subprocess.run(
                [sys.executable, Path(__file__).with_name("smoke.py"), "--home", tmp],
                env=env, text=True, capture_output=True,
            )

    def test_chatgpt(self):
        result = self.invoke("Logged in using ChatGPT")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "Codex: CODEX_SUBSCRIPTION_OK")

    def test_reject_other_login(self):
        result = self.invoke("Logged in using an API key")
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("ChatGPT login required", result.stderr)

    def test_require_noop_receipt_in_workflow(self):
        success = self.invoke("Logged in using ChatGPT", receipt_exit=0)
        self.assertEqual(success.returncode, 0, success.stderr)
        self.assertEqual(success.stdout.count("noop called"), 1)
        failed = self.invoke("Logged in using ChatGPT", receipt_exit=1)
        self.assertNotEqual(failed.returncode, 0)
        self.assertIn("Failed to record safeoutputs", failed.stderr)

    def test_wrong_response_or_failed_command(self):
        for reply, code in [("unexpected", 0), ("", 0), ("CODEX_SUBSCRIPTION_OK", 1)]:
            with self.subTest(reply=reply, code=code):
                result = self.invoke("Logged in using ChatGPT", reply, code, receipt_exit=0)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, "")
