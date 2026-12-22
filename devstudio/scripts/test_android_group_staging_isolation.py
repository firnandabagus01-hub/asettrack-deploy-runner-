#!/usr/bin/env python3
"""Validate the online, isolated Android Group staging boundary."""
from pathlib import Path
import re
import sys

contract = Path("devstudio/ANDROID_GROUP_STAGING_ISOLATION.md").read_text(encoding="utf-8")
build_contract = Path("devstudio/STAGING_BUILD_ARTIFACT_CONTRACT.md").read_text(encoding="utf-8")
workflow_dir = Path(".github/workflows")
android_workflow_path = workflow_dir / "devstudio-b2-android-staging.yml"
image_workflow_path = workflow_dir / "devstudio-android-sandbox-image-validation.yml"
if not android_workflow_path.is_file() or not image_workflow_path.is_file():
    raise SystemExit("FAIL: isolated Android staging and sandbox-image validation workflows are required")
android_workflow = android_workflow_path.read_text(encoding="utf-8")
image_workflow = image_workflow_path.read_text(encoding="utf-8")

required = {
    "exact Group application ID": "com.palapa.toserba.group",
    "unsigned APK only": "unsigned staging APK only",
    "cloud-first source authority": "private Backblaze B2 vault (`devstudio/source/`) is the accepted source of truth",
    "temporary local migration copy": "Local PC folders are independent backup/recovery copies only",
    "online Gradle resolution": "Gradle dependencies are resolved online inside the isolated sandbox",
    "locked Gradle execution": "--no-daemon --no-build-cache --dependency-verification=strict",
    "network-enabled isolated sandbox": "--network=bridge",
    "no Actions cache": "GitHub Actions cache",
    "dependency locking": "dependency locking",
    "source digest binding": "source SHA-256",
    "source digest binding": "source SHA-256",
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

if "online Gradle resolution" not in build_contract:
    raise SystemExit("FAIL: build contract must describe online Gradle resolution")
if "ANDROID_GROUP_STAGING_ISOLATION.md" not in build_contract:
    raise SystemExit("FAIL: build contract must link the dedicated Android isolation contract")

android_required = (
    "workflow_dispatch:", "schedule:", "environment: staging", "id-token: write",
    "GRADLE_DISTRIBUTION_URL: https://services.gradle.org/distributions/gradle-9.3.1-bin.zip",
    "GRADLE_DISTRIBUTION_SHA256: b266d5ff6b90eada6dc3b20cb090e3731302e553a27c5d3e4df1f0d76beaff06",
    "--gradle-distribution-sha256", "distributionSha256Sum=",
    "/internal/b2-revision-runner/android-next-job",
    "/internal/b2-revision-runner/android-build-tickets",
    "/internal/b2-revision-runner/android-build-source-bundle",
    
    "verify_source_bundle.py",
    "--no-daemon --no-build-cache --dependency-verification=strict",
    ":app:lintRelease", ":app:testReleaseUnitTest", ":app:assembleRelease",
    ":app:lintGroupRelease", ":app:testGroupReleaseUnitTest", ":app:assembleGroupRelease",
    "No unambiguous Group-only release variant is available",
    "--network=bridge", "--read-only", "--cap-drop=ALL",
    "--security-opt no-new-privileges:true", "--user=1000:1000",
    "/internal/b2-revision-runner/android-result-tickets",
    "/internal/b2-revision-runner/android-artifact-sessions",
    "/internal/b2-revision-runner/android-artifact-parts",
    "/internal/b2-revision-runner/android-artifact-finalize",
    "/internal/b2-revision-runner/android-job-failure",
)
for needle in android_required:
    if needle not in android_workflow:
        raise SystemExit("FAIL: Android staging workflow missing gate: "+needle)
if "pull_request:" in android_workflow.split("permissions:",1)[0] or "workflow_run:" in android_workflow.split("permissions:",1)[0]:
    raise SystemExit("FAIL: Android build workflow has an unsafe trigger")
if re.search(r"(?i)secrets\.",android_workflow) or "actions/cache" in android_workflow or "actions/upload-artifact" in android_workflow:
    raise SystemExit("FAIL: Android build workflow must not export secrets, use Actions cache, or hand off build artifacts")
if "--network=none" in android_workflow or re.search(r"--network=host",android_workflow):
    raise SystemExit("FAIL: Android staging must use bridge networking, not host networking")
if "android_sandbox_image_attestations" not in Path("devstudio/worker/src/b2-revision-runner-handler.js").read_text(encoding="utf-8"):
    raise SystemExit("FAIL: Android queue must require an immutable sandbox image attestation")
if "INNER JOIN android_dependency_capsules c ON c.project_id=r.project_id" in Path("devstudio/worker/src/b2-revision-runner-handler.js").read_text(encoding="utf-8"):
    raise SystemExit("FAIL: Android online staging must not require an offline dependency capsule")

image_required = (
    "ghcr.io/cirruslabs/android-sdk:36@sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea",
    "--network=none", "--read-only", "--cap-drop=ALL",
    "--security-opt no-new-privileges:true", "--user=1000:1000",
    "ANDROID_HOME/platforms/android-36", "build-tools/36.0.0",
    "build-tools/36.0.0/apksigner", "build-tools/36.0.0/aapt",
    "/internal/b2-revision-runner/android-sandbox-image-attestations",
    "(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') || (github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success' && github.event.workflow_run.head_branch == 'main')",
)
for needle in image_required:
    if needle not in image_workflow:
        raise SystemExit("FAIL: synthetic Android image validation missing: "+needle)
if "actions/checkout" in image_workflow or re.search(r"(?i)secrets\.",image_workflow):
    raise SystemExit("FAIL: Android sandbox image validation must remain source-free and secret-free")
if "android-capsule-download" in android_workflow or "verify_android_dependency_capsule.py" in android_workflow:
    raise SystemExit("FAIL: Android online staging must not download or verify an offline dependency capsule")
artifact_download=Path("devstudio/worker/src/project-artifact-download-handler.js").read_text(encoding="utf-8")
if "downloadLargeFile" not in artifact_download or "MAX_ANDROID_ARTIFACT_BYTES" not in artifact_download:
    raise SystemExit("FAIL: Android APK download must stream from B2 without buffering large artifacts in Worker memory")
if "upload_ticket_consumed_at" not in artifact_download or "readback_verified_at" not in artifact_download:
    raise SystemExit("FAIL: Android APK download must require the consumed artifact ticket and independent B2 read-back receipt")
ui=Path("devstudio/pages/app.js").read_text(encoding="utf-8")
if "Unduh APK Staging · unsigned" not in ui or 'if(job.target==="android-group")' not in ui:
    raise SystemExit("FAIL: Build Center must stream APK downloads rather than buffer large blobs")
if "APK staging belum ditandatangani; perlu proses signing terpisah sebelum instalasi." not in ui:
    raise SystemExit("FAIL: Build Center must disclose that staging APK is unsigned")
print("PASS: Android Group staging uses online locked Gradle in an isolated network-enabled sandbox")
