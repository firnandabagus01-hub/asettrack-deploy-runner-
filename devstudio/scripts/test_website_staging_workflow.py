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
    "initial admission requests build-download ticket": '"ticket_kind":"build-download"',
    "admission ticket kind is checked": 'value.get("ticket_kind") != "build-download"',
    "admission returns separate failure ticket": 'len(value.get("failure_ticket","")) != 43',
    "source ticket remains opaque bearer": 'Authorization: Bearer $source_ticket',
    "immutable source verifier": "devstudio/scripts/verify_source_bundle.py",
    "npm lifecycle scripts disabled on host": "npm ci --ignore-scripts",
    "project npm credentials quarantined": 'mv "$work/build/.npmrc" "$work/project.npmrc.private"',
    "dependency install confined to disposable copy": '--prefix "$work/build"',
    "host npm environment scrubbed": 'env -i PATH="$PATH"',
    "pinned Node sandbox image": "node@sha256:7d44e1134e45410e9d513b5b0ca605e0d5b2140eee40fcf77e85f3dded87e4ce",
    "network-isolated build": "--network=none",
    "read-only sandbox root": "--read-only",
    "sandbox capabilities dropped": "--cap-drop=ALL",
    "sandbox privilege escalation blocked": "--security-opt no-new-privileges:true",
    "unprivileged sandbox user": "--user=1000:1000",
    "bounded sandbox process count": "--pids-limit=256",
    "bounded sandbox memory": "--memory=5g",
    "disposable build copy mount": '-v "$work/build:/workspace:rw"',
    "verified source kept separate": 'cp -a "$work/source/." "$work/build/"',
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

failure_step = text.find("name: Report failed or cancelled staging job using its separate failure ticket")
cleanup_step = text.find("name: Delete all ephemeral source, tickets, dependency cache, and build output")
if failure_step < 0 or cleanup_step < 0 or failure_step >= cleanup_step:
    raise SystemExit("FAIL: failure reporting must precede unconditional ephemeral cleanup")
failure_block = text[failure_step:cleanup_step]
if "if: ${{ failure() || cancelled() }}" not in failure_block:
    raise SystemExit("FAIL: failure callback must run for failed or cancelled jobs")
for label, needle in {
    "failure ticket header": '"x-runner-ticket: $failure_ticket"',
    "failure callback payload": '{"failure_code":"build_failed"}',
    "failure endpoint": '/internal/runner/job-failure',
}.items():
    if needle not in failure_block:
        raise SystemExit(f"FAIL: {label} missing from failure callback")
cleanup_block = text[cleanup_step:]
if "if: ${{ always() }}" not in cleanup_block:
    raise SystemExit("FAIL: ephemeral cleanup must run even after failure or cancellation")

if "npm run lint && npm test && npm run build" not in text:
    raise SystemExit("FAIL: expected build commands are not contained in the sandbox invocation")
if "npm ci --ignore-scripts" not in text:
    raise SystemExit("FAIL: host dependency acquisition must never run lifecycle scripts")

# Ordering is part of the trust boundary: untrusted project code must not run
# until source admission, ticket issuance, and static verification have passed.
ordered_steps = [
    "name: Validate staging job identifiers and create private temporary workspace",
    "name: Atomically admit job and obtain one-time source and failure tickets",
    "name: Download and statically verify the exact immutable website revision",
    "name: Acquire locked npm dependencies without running source-controlled scripts",
    "name: Run website lint, tests, and production build in pinned offline sandbox",
    "name: Package and bound the private website staging artifact",
    "name: Request a short-lived artifact ticket and write the artifact to the private vault",
    "name: Delete all ephemeral source, tickets, dependency cache, and build output",
]
positions = [text.find(step) for step in ordered_steps]
if any(position < 0 for position in positions) or positions != sorted(positions) or len(set(positions)) != len(positions):
    raise SystemExit("FAIL: staging trust-boundary steps are missing or out of order")

security_requirements = {
    "OIDC token is masked": 'echo "::add-mask::${oidc_token}"',
    "OIDC token is unset after admission": "unset ticket_body oidc_token",
    "source ticket is masked": 'echo "::add-mask::${source_ticket}"',
    "artifact OIDC token is masked": 'echo "::add-mask::${oidc_token}"',
    "artifact ticket is masked": 'echo "::add-mask::${artifact_ticket}"',
    "temporary workspace is private": 'install -d -m 0700 "$work"',
    "ticket file is private": 'path.chmod(0o600)',
    "Gradle is never invoked in website staging": "npm run lint && npm test && npm run build",
}
for label, needle in security_requirements.items():
    if needle not in text:
        print(f"FAIL: {label} missing", file=sys.stderr)
        raise SystemExit(1)

if re.search(r"(?m)^\s*(?:gradle|\.\/gradlew|gradlew)(?:\s|$)", text, re.IGNORECASE):
    raise SystemExit("FAIL: unexpected Gradle execution in website staging workflow")
print("PASS: website staging workflow is manual-only, default-off, digest-pinned, no-secret, offline-sandboxed, and writes artifacts only to the private Worker vault")
