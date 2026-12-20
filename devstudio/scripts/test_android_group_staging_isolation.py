#!/usr/bin/env python3
"""Fail closed until Android Group staging has a complete offline dependency boundary."""
from pathlib import Path
import re
import sys

contract = Path("devstudio/ANDROID_GROUP_STAGING_ISOLATION.md").read_text(encoding="utf-8")
build_contract = Path("devstudio/STAGING_BUILD_ARTIFACT_CONTRACT.md").read_text(encoding="utf-8")
workflow_dir = Path(".github/workflows")
android_workflows = sorted(
    path for path in workflow_dir.glob("*android*staging*.yml")
    if path.name != "devstudio-android-staging.yml"
)
if android_workflows:
    raise SystemExit("FAIL: unexpected Android staging workflow name; review it explicitly")

required = {
    "exact Group application ID": "com.palapa.toserba.group",
    "unsigned APK only": "unsigned staging APK only",
    "cloud-first source authority": "private Backblaze B2 vault (`devstudio/source/`) is the accepted source of truth",
    "temporary local migration copy": "Local PC folders are independent backup/recovery copies only",
    "no online Gradle resolution": "do not run Gradle online",
    "offline Gradle mode": "--offline --no-daemon --no-build-cache",
    "no network sandbox": "--network=none",
    "no Actions cache": "GitHub Actions cache",
    "content-addressed dependency capsule": "dependency capsule",
    "source digest binding": "source SHA-256",
    "capsule digest binding": "capsule digest",
    "exact APK identity check": "application ID",
    "no signing key": "signing keys",
    "no paid infrastructure": "paid runner",
}
for label, needle in required.items():
    if needle.casefold() not in contract.casefold():
        print(f"FAIL: {label} missing from Android isolation contract", file=sys.stderr)
        raise SystemExit(1)

for forbidden in (
    r"(?i)allow\s+online\s+gradle",
    r"(?i)gradle\s+online\s+on\s+runner",
    r"(?i)actions/cache",
    r"(?i)actions/upload-artifact",
):
    if re.search(forbidden, contract):
        raise SystemExit(f"FAIL: unsafe Android staging allowance detected: {forbidden}")

if "offline dependency capsule" not in build_contract:
    raise SystemExit("FAIL: build contract must retain the Android dependency-capsule activation blocker")
if "ANDROID_GROUP_STAGING_ISOLATION.md" not in build_contract:
    raise SystemExit("FAIL: build contract must link the dedicated Android isolation contract")

# The absence of an Android workflow is intentional until a verified dependency
# capsule and independently reviewed Android sandbox image exist.
if (workflow_dir / "devstudio-android-staging.yml").exists():
    raise SystemExit("FAIL: Android workflow exists before the offline readiness gate is implemented")
print("PASS: Android Group remains fail-closed; no workflow can run before the offline dependency capsule and sandbox gates are satisfied")
