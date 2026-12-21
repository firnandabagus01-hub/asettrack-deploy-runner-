#!/usr/bin/env python3
"""Static security checks for B2 source verification and attested Android dependency preflight."""
from pathlib import Path
import re

path = Path(".github/workflows/devstudio-b2-source-verification.yml")
text = path.read_text(encoding="utf-8")

assert re.search(r"(?m)^on:\s*$", text), "workflow trigger block missing"
trigger = text.split("permissions:", 1)[0]
assert re.search(r"(?m)^  workflow_dispatch:\s*$", trigger), "manual dispatch missing"
for forbidden in ("pull_request:", "schedule:", "release:"):
    assert forbidden not in trigger, f"automatic trigger forbidden: {forbidden}"
assert "push:" in trigger, "scoped main push trigger missing"
assert text.count('if [[ "$GITHUB_EVENT_NAME" == "push" || "$GITHUB_EVENT_NAME" == "workflow_run" ]]') >= 2, "both source resolution and workflow_run handling must use latest Android candidate"
push_block=trigger.split("push:",1)[1].split("workflow_dispatch:",1)[0]
assert "branches: [main]" in push_block, "push trigger must be limited to main"
push_paths=[line.strip()[2:].strip().strip('"').strip("'") for line in push_block.splitlines() if line.strip().startswith("- ")]
assert push_paths == [".github/workflows/devstudio-b2-source-verification.yml","devstudio/scripts/inspect_android_dependency_inputs.py","devstudio/scripts/extract_android_dependency_plan.py","devstudio/scripts/resolve_android_dependency_plan.py","devstudio/scripts/verify_android_dependency_capsule.py"], "push path scope must include only the workflow and Android dependency verification tools"

required = {
    "ephemeral hosted runner": "runs-on: ubuntu-24.04",
    "staging environment": "environment: staging",
    "read-only repository access": "contents: read",
    "OIDC permission": "id-token: write",
    "pinned checkout": re.compile(r"uses: actions/checkout@[0-9a-f]{40}"),
    "checkout credentials disabled": "persist-credentials: false",
    "Android latest-source candidate endpoint": "/internal/b2-revision-runner/android-source-candidate",
    "exact Android revision status lookup": '"revision_id":os.environ["REVISION_ID"]',
    "already-verified Android source gets a separate read-only preflight ticket": "android-dependency-preflight-ticket",
    "verified state is emitted": "already_verified=$already_verified",
    "manual Android verification status is checked before ticket": "Exact Android revision status lookup failed",

    "static Android dependency preflight": "inspect_android_dependency_inputs.py",
    "static dependency plan extraction": "extract_android_dependency_plan.py",
    "push/deploy-completion candidate resolution": 'if [[ "$GITHUB_EVENT_NAME" == "push" || "$GITHUB_EVENT_NAME" == "workflow_run" ]]',
    "normal verification ticket path": 'ticket_path="tickets"',
    "attested Android preflight ticket path": 'ticket_path="android-dependency-preflight-ticket"',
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

assert text.index('ticket_path="tickets"') < text.index("/internal/b2-revision-runner/source-bundle")
assert text.index('ticket_path="android-dependency-preflight-ticket"') < text.index("/internal/b2-revision-runner/source-bundle")
assert text.index("/internal/b2-revision-runner/source-bundle") < text.index("verify_source_bundle.py")
assert text.index("extract_android_dependency_plan.py") < text.index("verify_source_bundle.py")
assert "preflight.get(\"source_archive_sha256\") != source_sha" in text, "source SHA binding must remain strict"
assert "allowed_missing = {\"dependency_lockfiles\", \"gradle_verification_metadata\"}" in text, "only resolver-generated inputs may be missing before trusted resolution"
assert "preflight.get(\"executed_project_code\") is not False" in text, "source project code execution must remain forbidden"
assert "preflight.get(\"unknown_aliases\") or preflight.get(\"unresolved_dependencies\")" in text, "unresolved dependency plans must fail closed"
assert "preflight.get(\"ok\") is not True or preflight.get(\"source_archive_sha256\")!=source_sha" not in text, "do not conflate expected pre-resolver missing inputs with source digest mismatch"
assert text.index("verify_source_bundle.py") < text.index("/internal/b2-revision-runner/verification-report")
assert text.index("/internal/b2-revision-runner/verification-report") < text.index('rm -rf "$work"')

print("PASS: B2 source verification supports manual dispatch and narrowly scoped Android source preflight on main")
print("PASS: Android source lookup and dependency inspection are OIDC-bound and static")
print("PASS: immutable source is verified offline without executing project code")
print("PASS: one-time ticket/report path and unconditional ephemeral cleanup are enforced")
print("DEVSTUDIO_B2_SOURCE_VERIFICATION_WORKFLOW_ACCEPTANCE=PASS")
