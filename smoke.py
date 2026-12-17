"""Run the workflow's actual Codex harness locally, without Actions or AWF."""

import argparse
import os
from pathlib import Path
import subprocess
import tempfile

import yaml


WORKFLOWS = Path(__file__).resolve().parent / ".github/workflows"


def markdown(path):
    _, header, body = path.read_text().split("---\n", 2)
    return yaml.safe_load(header), body.strip()


def run(home):
    workflow, prompt = markdown(WORKFLOWS / "subscription-smoke.md")
    definition, _ = markdown(WORKFLOWS / workflow["imports"][0])
    behaviors = definition["engine"]["behaviors"]
    execution = behaviors["execution"]
    env = {**os.environ, **execution["env"], **workflow["engine"]["env"]}
    if home:
        env["CODEX_SUBSCRIPTION_HOME"] = str(home.resolve())
    with tempfile.TemporaryDirectory() as tmp:
        script = Path(tmp) / "harness.cjs"
        script.write_text(behaviors["harness-script"])
        instructions = Path(tmp) / "prompt.txt"
        instructions.write_text(prompt)
        env["GH_AW_PROMPT"] = str(instructions)
        return subprocess.run(
            ["node", script, execution["command-name"]], cwd=tmp, env=env
        ).returncode


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, help="override the runner's Codex home for this test")
    raise SystemExit(run(parser.parse_args().home))
