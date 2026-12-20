#!/usr/bin/env python3
"""Static security checks for the manual-only B2-native source verification workflow."""
from pathlib import Path
import re

path = Path(".github/workflows/devstudio-b2-source-verification.yml")
text = path.read_text(encoding="utf-8")

assert re.search(r"(?m)^on:\s*$", text), "workflow trigger block missing"
trigger = text.split("permissions:", 1)[0]
assert re.search(r"(?m)^  workflow_dispatch:\s*$", trigger), "manual dispatch missing"
for forbidden in ("push:", "pull_request:", "schedule:", "release:", "workflow_run:"):
    assert forbidden not in trigger, f"automatic trigger forbidden: {forbidden}"

required = {
    "ephemeral hosted runner": "runs-on: ubuntu-24.04",
    "staging environment": "environment: staging",
    "read-only repository access": "contents: read",
    "OIDC permission": "id-token: write",
    "pinned checkout": re.compile(r"uses: actions/checkout@[0-9a-f]{40}"),
    "checkout credentials disabled": "persist-credentials: false",
    "B2 ticket endpoint": "/internal/b2-revision-runner/tickets",
    "B2 source endpoint": "/internal/b2-revision-runner/source-bundle",
    "B2 report endpoint": "/internal/b2-revision-runner/verification-report",
    "source ticket sent separately from OIDC": "X-B2-Revision-Ticket",
    "offline verifier invoked": "devstudio/scripts/verify_source_bundle.py",
    "official checksum sourced upstream": "services.gradle.org",
    "external checksum passed to verifier": '--gradle-distribution-sha256 "$gradle_checksum"',
    "source temp workspace private": 'install -d -m 0700 "$work"',
    "cleanup always runs": "if: ${{ always() }}",
    "source workspace deleted": 'rm -rf "$work"',
    "OIDC token masked": 'echo "::add-mask::${oidc_token}"',
}
for label, needle in required.items():
    found = bool(needle.search(text)) if hasattr(needle, "search") else needle in text
    if not found:
        raise SystemExit(f"FAIL: {label} missing")

for forbidden in (
    "actions/upload-artifact", "actions/cache", "self-hosted",
    "secrets: inherit", "npm run", "npm ci", "gradlew", "docker run",
    "git clone", "set -x"
):
    if forbidden in text:
        raise SystemExit(f"FAIL: forbidden build/cache/artifact behavior: {forbidden}")

assert text.index("/internal/b2-revision-runner/tickets") < text.index("/internal/b2-revision-runner/source-bundle")
assert text.index("/internal/b2-revision-runner/source-bundle") < text.index("verify_source_bundle.py")
assert text.index("verify_source_bundle.py") < text.index("/internal/b2-revision-runner/verification-report")
assert text.index("/internal/b2-revision-runner/verification-report") < text.index('rm -rf "$work"')

print("PASS: B2 source verification is manual-only, OIDC-bound, and staging-scoped")
print("PASS: immutable source is verified offline without executing project code")
print("PASS: one-time ticket/report path and unconditional ephemeral cleanup are enforced")
print("DEVSTUDIO_B2_SOURCE_VERIFICATION_WORKFLOW_ACCEPTANCE=PASS")
