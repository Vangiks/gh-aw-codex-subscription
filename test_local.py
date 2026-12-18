"""Exercise the local launcher without Docker privileges or GitHub credentials."""

import os
from pathlib import Path
import subprocess
import tempfile
import unittest

import yaml

from cache_actions import actions


ROOT = Path(__file__).resolve().parent


class LocalRunnerTest(unittest.TestCase):
    def test_action_cache_uses_only_agent_pins(self):
        sha = "a" * 40
        step = {"uses": f"example/tools/setup@{sha}"}
        workflow = {"jobs": {"agent": {"steps": [step, step, {"run": "true"}]}}}
        self.assertEqual(actions(workflow), [("example/tools", sha)])
        step["uses"] = "example/tools/setup@main"
        with self.assertRaises(ValueError):
            actions(workflow)

    def test_only_listener_needs_privileges(self):
        services = yaml.safe_load((ROOT / "compose.yaml").read_text())["services"]
        self.assertFalse(services["codex"].get("privileged"))
        self.assertEqual(services["runner"]["profiles"], ["actions"])
        self.assertEqual(services["runner"]["cgroup"], "private")
        for service in services.values():
            self.assertNotIn("ports", service)
            self.assertIn("session:/var/lib/gh-aw-codex", service["volumes"])
            for mount in service["volumes"]:
                self.assertIn(mount, ("session:/var/lib/gh-aw-codex", "/var/lib/docker"))

    def launch(self, visibility="private", state="active", login=0, args=("start", "test/target")):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            for name, script in {
                "gh": """
case "$4" in
  repos/test/target) echo "$VISIBILITY" ;;
  */actions/workflows/subscription-smoke.lock.yml) echo "$STATE" ;;
  */actions/runners/generate-jitconfig) echo registration >&2; echo mock-configuration ;;
  *) exit 2 ;;
esac
""",
                "docker": """
case "$*" in
  'compose run --rm -p 127.0.0.1:1455:1456 codex login-browser') echo browser ;;
  'compose run --rm codex login') echo device ;;
  'compose run --rm -T codex status') exit "$LOGIN" ;;
  'compose run --rm -T runner')
    read -r configuration
    test "$configuration" = mock-configuration || exit 3
    echo listening ;;
  *) exit 2 ;;
esac
""",
            }.items():
                executable = path / name
                executable.write_text("#!/bin/sh\n" + script)
                executable.chmod(0o700)
            return subprocess.run(
                ["bash", ROOT / "local.sh", *args],
                env={"PATH": directory + os.pathsep + os.defpath,
                     "VISIBILITY": visibility, "STATE": state, "LOGIN": str(login)},
                text=True, capture_output=True,
            )

    def test_login_modes(self):
        self.assertEqual(self.launch(args=["login", "--browser"]).stdout.strip(), "browser")
        self.assertEqual(self.launch(args=["login"]).stdout.strip(), "device")
        self.assertNotEqual(self.launch(args=["login", "--unknown"]).returncode, 0)

    def test_fail_before_registration(self):
        for args in ({"visibility": "public"}, {"state": "disabled_manually"}, {"login": 1}):
            with self.subTest(args=args):
                result = self.launch(**args)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("registration", result.stderr)

    def test_registration_via_stdin(self):
        result = self.launch()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(result.stdout.strip(), "listening")
        self.assertNotIn("mock-configuration", result.stdout + result.stderr)
