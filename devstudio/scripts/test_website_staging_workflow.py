#!/usr/bin/env python3
"""Fail closed if the website staging workflow weakens its source/build boundary."""
from pathlib import Path
import re
import sys

path = Path(".github/workflows/devstudio-staging.yml")
text = path.read_text(encoding="utf-8")

required = {
    "manual-only trigger": "workflow_dispatch:",
    "default-off repository gate": "if: vars.DEVSTUDIO_STAGING_BUILD_ENABLED == 'true'",
    "public ephemeral runner": "runs-on: ubuntu-24.04",
    "staging environment": "environment: staging",
    "read-only repository permission": "contents: read",
    "OIDC-only identity permission": "id-token: write",
    "checkout credential persistence disabled": "persist-credentials: false",
    "private source ticket retrieval": "/internal/runner/source-bundle",
    "immutable source verifier": "devstudio/scripts/verify_source_bundle.py",
    "npm lifecycle scripts disabled on host": "npm ci --ignore-scripts",
    "project npm credentials quarantined": 'mv "$work/source/.npmrc" "$work/project.npmrc.private"',
    "host npm environment scrubbed": 'env -i PATH="$PATH"',
    "pinned Node sandbox image": "node@sha256:7d44e1134e45410e9d513b5b0ca605e0d5b2140eee40fcf77e85f3dded87e4ce",
    "network-isolated build": "--network=none",
    "read-only sandbox root": "--read-only",
    "sandbox capabilities dropped": "--cap-drop=ALL",
    "sandbox privilege escalation blocked": "--security-opt no-new-privileges:true",
    "unprivileged sandbox user": "--user=1000:1000",
    "bounded sandbox process count": "--pids-limit=256",
    "bounded sandbox memory": "--memory=5g",
    "explicit source mount": '-v "$work/source:/workspace:rw"',
    "post-build artifact ticket": '"ticket_kind":"artifact-upload"',
    "private artifact endpoint": "/internal/runner/artifact-upload",
    "separate failure ticket": '["failure_ticket"]',
    "failure callback": "/internal/runner/job-failure",
    "ephemeral cleanup": 'sudo rm -rf "$RUNNER_TEMP/devstudio-staging-$GITHUB_RUN_ID"',
}
for label, needle in required.items():
    if needle not in text:
        print(f"FAIL: {label} missing", file=sys.stderr)
        raise SystemExit(1)

forbidden = {
    "automatic push trigger": r"(?m)^\s{2}push:",
    "automatic pull request trigger": r"(?m)^\s{2}pull_request:",
    "GitHub artifact upload": r"actions/upload-artifact",
    "GitHub dependency cache": r"actions/cache",
    "Docker socket mount": r"/var/run/docker.sock",
    "untrusted build with host network": r"docker run[^\n]*--network=(?:bridge|host)",
    "untrusted build with secrets": r"(?i)secrets\.",
    "source checkout": r"actions/checkout[^\n]*repository:",
}
for label, pattern in forbidden.items():
    if re.search(pattern, text):
        print(f"FAIL: forbidden {label} detected", file=sys.stderr)
        raise SystemExit(1)

if "npm run lint && npm test && npm run build" not in text:
    raise SystemExit("FAIL: expected build commands are not contained in the sandbox invocation")
if "npm ci --ignore-scripts" not in text:
    raise SystemExit("FAIL: host dependency acquisition must never run lifecycle scripts")
print("PASS: website staging workflow is manual-only, default-off, digest-pinned, no-secret, offline-sandboxed, and writes artifacts only to the private Worker vault")
