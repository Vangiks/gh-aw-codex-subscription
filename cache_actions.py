"""Seed the Linux runner's archive cache from the agent job's pinned actions."""

import os
from pathlib import Path
import re
import subprocess
import tarfile

import yaml


def actions(workflow):
    refs = set()
    for step in workflow["jobs"]["agent"]["steps"]:
        if "uses" not in step:
            continue
        ref = step["uses"]
        match = re.fullmatch(r"([\w.-]+/[\w.-]+)(?:/[\w./-]+)?@([0-9a-f]{40})", ref)
        if not match:
            raise ValueError(f"Expected a pinned GitHub action: {ref}")
        refs.add(match.groups())
    return sorted(refs)


def populate(workflow, cache):
    for repo, sha in actions(workflow):
        archive = cache / repo.replace("/", "_") / f"{sha}.tar.gz"
        archive.parent.mkdir(parents=True, exist_ok=True)
        print(f"Caching {repo}@{sha}", flush=True)
        subprocess.run([
            "curl", "-fsSL", "--retry", "3", "--retry-all-errors", "--max-time", "60",
            "-o", archive, f"https://codeload.github.com/{repo}/tar.gz/{sha}?download=1",
        ], check=True)
        subprocess.run(["gzip", "-t", archive], check=True)
        with tarfile.open(archive) as tar:
            if tar.pax_headers.get("comment") != sha:
                raise ValueError(f"Unexpected commit for {repo}")


if __name__ == "__main__":
    lock = Path(__file__).with_name("subscription-smoke.lock.yml")
    populate(yaml.safe_load(lock.read_text()), Path(os.environ["ACTIONS_RUNNER_ACTION_ARCHIVE_CACHE"]))
