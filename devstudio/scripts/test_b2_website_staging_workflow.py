#!/usr/bin/env python3
"""Fail closed if B2-native Website staging weakens its immutable-source/build boundary."""
from pathlib import Path
import re
import sys

path=Path(".github/workflows/devstudio-b2-website-staging.yml")
text=path.read_text(encoding="utf-8")
trigger=text.split("permissions:",1)[0]
if "workflow_dispatch:" not in trigger or "schedule:" not in trigger:
    raise SystemExit("FAIL: B2 Website staging must support manual runs and scheduled queue polling")
for forbidden in ("pull_request:","release:","workflow_run:"):
    if forbidden in trigger:
        raise SystemExit("FAIL: automatic trigger forbidden: "+forbidden)

if "push:" not in trigger:
    raise SystemExit("FAIL: main workflow updates must trigger an authenticated queue poll")
push_block=trigger.split("push:",1)[1].split("schedule:",1)[0]
if "branches: [main]" not in push_block or "paths:" not in push_block:
    raise SystemExit("FAIL: push trigger must be restricted to main and explicit paths")
push_paths=[line.strip()[2:].strip().strip('"').strip("'") for line in push_block.splitlines() if line.strip().startswith("- ")]
if push_paths != [".github/workflows/devstudio-b2-website-staging.yml"]:
    raise SystemExit("FAIL: push trigger path scope is not exact")
if 'if [[ "$EVENT_NAME" == "schedule" || "$EVENT_NAME" == "push" ]]' not in text:
    raise SystemExit("FAIL: push event must use the authenticated queue poll")

required={
    "five-minute queue poll":"- cron: '*/5 * * * *'",
    "fixed queue concurrency":"group: devstudio-b2-website-staging-queue",
    "OIDC queue endpoint":"/internal/b2-revision-runner/next-job",
    "hosted ephemeral runner":"runs-on: ubuntu-24.04",
    "staging environment":"environment: staging",
    "read-only repository permission":"contents: read",
    "OIDC-only permission":"id-token: write",
    "pinned checkout":re.compile(r"uses: actions/checkout@[0-9a-f]{40}"),
    "checkout credentials disabled":"persist-credentials: false",
    "B2 build admission endpoint":"/internal/b2-revision-runner/build-tickets",
    "B2 build source endpoint":"/internal/b2-revision-runner/build-source-bundle",
    "B2 result ticket endpoint":"/internal/b2-revision-runner/result-tickets",
    "B2 artifact upload endpoint":"/internal/b2-revision-runner/artifact-upload",
    "B2 failure endpoint":"/internal/b2-revision-runner/job-failure",
    "source ticket header separate from OIDC":"X-B2-Revision-Ticket",
    "artifact ticket header separate from OIDC":"x-b2-build-ticket",
    "offline source verifier":"devstudio/scripts/verify_source_bundle.py",
    "npm lifecycle scripts disabled on host":"npm ci --ignore-scripts",
    "project npm config quarantined":'mv "$work/build/.npmrc" "$work/project.npmrc.private"',
    "host npm environment scrubbed":'env -i PATH="$PATH"',
    "pinned node sandbox":"node@sha256:7d44e1134e45410e9d513b5b0ca605e0d5b2140eee40fcf77e85f3dded87e4ce",
    "network disabled in sandbox":"--network=none",
    "sandbox root read-only":"--read-only",
    "sandbox capabilities dropped":"--cap-drop=ALL",
    "sandbox privilege escalation blocked":"--security-opt no-new-privileges:true",
    "unprivileged sandbox user":"--user=1000:1000",
    "bounded memory":"--memory=5g",
    "build copy only mounted":'-v "$work/build:/workspace:rw"',
    "website lint test build":"npm run lint && npm test && npm run build",
    "artifact digest header":"x-artifact-sha256",
    "manifest digest header":"x-manifest-sha256",
    "artifact B2 read-back success message":"independent SHA-256 read-back succeeded",
    "failure callback handles cancel":"if: ${{ failure() || cancelled() }}",
    "always cleanup":"if: ${{ always() }}",
    "ephemeral cleanup":'sudo rm -rf "$RUNNER_TEMP/devstudio-b2-website-staging-$GITHUB_RUN_ID"',
}
for label,needle in required.items():
    found=bool(needle.search(text)) if hasattr(needle,"search") else needle in text
    if not found:
        print("FAIL: "+label+" missing",file=sys.stderr)
        raise SystemExit(1)

for label,pattern in {
    "legacy source intake claim":r"claim_id",
    "GitHub artifact source handoff":r"actions/upload-artifact|actions/download-artifact",
    "dependency cache":r"actions/cache",
    "Docker socket mount":r"/var/run/docker.sock",
    "automatic deploy":r"wrangler deploy|cloudflare deploy",
    "host-network project build":r"docker run[^\n]*--network=(?:bridge|host)",
}.items():
    if re.search(pattern,text):
        raise SystemExit("FAIL: forbidden "+label+" detected")

if text.index("/internal/b2-revision-runner/build-tickets") > text.index("/internal/b2-revision-runner/build-source-bundle"):
    raise SystemExit("FAIL: source retrieval must follow job admission")
if text.index("verify_source_bundle.py") > text.index("npm ci --ignore-scripts"):
    raise SystemExit("FAIL: static source verification must precede dependency acquisition")
if text.index("npm run lint && npm test && npm run build") > text.index("/internal/b2-revision-runner/artifact-upload"):
    raise SystemExit("FAIL: artifact upload must follow successful sandbox build")
if text.index("/internal/b2-revision-runner/job-failure") > text.index("Delete all ephemeral"):
    raise SystemExit("FAIL: failure callback must precede cleanup")

allowed_firebase_secrets={
    "VITE_FIREBASE_API_KEY","VITE_FIREBASE_AUTH_DOMAIN","VITE_FIREBASE_PROJECT_ID",
    "VITE_FIREBASE_STORAGE_BUCKET","VITE_FIREBASE_MESSAGING_SENDER_ID",
    "VITE_FIREBASE_APP_ID","VITE_FIREBASE_APPCHECK_SITE_KEY"
}
secret_refs=set(re.findall(r"\$\{\{\s*secrets\.([A-Z0-9_]+)\s*\}\}",text))
if secret_refs != allowed_firebase_secrets:
    raise SystemExit("FAIL: only the seven public Firebase web config values may enter the sandbox")
if 'if [ "$VITE_FIREBASE_PROJECT_ID" != "palapa-toserba" ]' not in text:
    raise SystemExit("FAIL: Website Firebase project identity must be pinned to palapa-toserba")
if "FIREBASE_SERVICE_ACCOUNT" in text or "B2_ARTIFACT_APPLICATION_KEY" in text:
    raise SystemExit("FAIL: private service credentials must never enter the project build")

receipt_path=Path(".github/workflows/devstudio-b2-artifact-receipt-check.yml")
receipt=receipt_path.read_text(encoding="utf-8")
if "push:" not in receipt or "workflow_dispatch:" not in receipt:
    raise SystemExit("FAIL: artifact receipt check must support scoped push and manual verification")
receipt_trigger=receipt.split("permissions:",1)[0]
receipt_push=receipt_trigger.split("push:",1)[1].split("workflow_dispatch:",1)[0]
if "branches: [main]" not in receipt_push or ".github/workflows/devstudio-b2-artifact-receipt-check.yml" not in receipt_push:
    raise SystemExit("FAIL: receipt-check push trigger must be scoped to its workflow file on main")
if 'receipt_path="artifact-receipt"' not in receipt or '$WORKER_ORIGIN/internal/b2-revision-runner/$receipt_path' not in receipt or "id-token: write" not in receipt:
    raise SystemExit("FAIL: artifact receipt check must use the OIDC-protected Worker endpoint")
if re.search(r"(?i)secrets\.",receipt):
    raise SystemExit("FAIL: artifact receipt check must not receive secrets")
worker=Path("devstudio/worker/src/b2-revision-runner-handler.js").read_text(encoding="utf-8")
index_worker=Path("devstudio/worker/src/index.js").read_text(encoding="utf-8")
if 'url.pathname === "/internal/b2-revision-runner/artifact-receipt"' not in index_worker:
    raise SystemExit("FAIL: artifact receipt endpoint must be routed through the Worker entrypoint")
if 'url.pathname === "/internal/b2-revision-runner/android-artifact-receipt"' not in index_worker:
    raise SystemExit("FAIL: Android artifact receipt endpoint must be routed through the Worker entrypoint")
if 'url.pathname === "/internal/b2-revision-runner/android-artifact-parts"' not in index_worker or 'url.pathname === "/internal/b2-revision-runner/android-artifact-finalize"' not in index_worker:
    raise SystemExit("FAIL: Android multipart endpoints must be routed through the Worker entrypoint")
if "android-artifact-receipt" not in receipt or "android-group" not in receipt:
    raise SystemExit("FAIL: receipt workflow must support Android Build Center receipt verification")
if "devstudio-b2-artifact-receipt-check.yml" not in worker or "build.artifact.readback_verified" not in worker:
    raise SystemExit("FAIL: Worker receipt endpoint must bind the exact OIDC workflow and immutable read-back audit")
if "Number(inserted?.meta?.changes)!==1" in worker:
    raise SystemExit("FAIL: artifact receipt persistence must use durable D1 read-back")
android_source_workflow=Path(".github/workflows/devstudio-b2-source-verification.yml").read_text(encoding="utf-8")
for route in ("android-capsule-sessions","android-capsule-parts","android-capsule-finalize"):
    if route not in android_source_workflow or route not in worker or route not in index_worker:
        raise SystemExit("FAIL: revision-bound Android dependency capsule B2 lifecycle is incomplete: "+route)
if "ANDROID_DEPENDENCY_CAPSULE_B2_READBACK=PASS" not in android_source_workflow:
    raise SystemExit("FAIL: Android capsule workflow must require independent B2 read-back before acceptance")
if "INNER JOIN android_dependency_capsules c" not in worker or "c.status='verified'" not in worker:
    raise SystemExit("FAIL: Android build admission must require the exact read-back-verified dependency capsule")
if "android-capsule-download" not in worker or "android-capsule-download" not in index_worker:
    raise SystemExit("FAIL: Android staging must retrieve the immutable verified capsule from B2")

print("PASS: B2 Website staging supports manual dispatch, five-minute polling, and exact main-workflow push polling")
print("PASS: only the seven public Firebase web configuration values enter the offline build sandbox")
print("PASS: artifact receipt verification is OIDC-protected, read-only, and tied to the immutable D1 audit")
print("PASS: the runner uses a single concurrency lane and only builds Worker-admitted verified jobs")
print("PASS: source is read from B2 and verified before isolated offline execution")
print("PASS: no runner credentials or network are exposed to project code")
print("PASS: artifacts require B2 upload and Worker-side SHA-256 read-back")
print("DEVSTUDIO_B2_WEBSITE_STAGING_WORKFLOW_ACCEPTANCE=PASS")

android_workflow=Path(".github/workflows/devstudio-b2-android-staging.yml").read_text(encoding="utf-8")
android_trigger=android_workflow.split("permissions:",1)[0]
if "workflow_dispatch:" not in android_trigger or "schedule:" not in android_trigger:
    raise SystemExit("FAIL: Android staging must support manual and scheduled queue polling")
for forbidden in ("pull_request:","workflow_run:","release:"):
    if forbidden in android_trigger:
        raise SystemExit("FAIL: Android staging has an unsafe automatic trigger: "+forbidden)
android_required={
    "Android queue endpoint":"/internal/b2-revision-runner/android-next-job",
    "Android build admission ticket":"/internal/b2-revision-runner/android-build-tickets",
    "Android immutable B2 source":"/internal/b2-revision-runner/android-build-source-bundle",
    "verified B2 dependency capsule":"/internal/b2-revision-runner/android-capsule-download",
    "offline capsule verifier":"verify_android_dependency_capsule.py",
    "offline source verifier":"verify_source_bundle.py",
    "offline Gradle execution":"--offline --no-daemon --no-build-cache --dependency-verification=strict",
    "Group release assembly":":app:assembleRelease",
    "explicit Group flavor":":app:assembleGroupRelease",
    "no alternate release flavors":"No unambiguous Group-only release variant is available",
    "release lint":":app:lintRelease",
    "release unit tests":":app:testReleaseUnitTest",
    "pinned Android image":"ghcr.io/cirruslabs/android-sdk:36@sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea",
    "no container network":"--network=none",
    "read-only container root":"--read-only",
    "dropped container capabilities":"--cap-drop=ALL",
    "no privilege escalation":"--security-opt no-new-privileges:true",
    "unprivileged container UID":"--user=1000:1000",
    "Android artifact ticket":"/internal/b2-revision-runner/android-result-tickets",
    "Android multipart session":"/internal/b2-revision-runner/android-artifact-sessions",
    "Android multipart parts":"/internal/b2-revision-runner/android-artifact-parts",
    "Android independent B2 finalization":"/internal/b2-revision-runner/android-artifact-finalize",
    "separate failure ticket callback":"/internal/b2-revision-runner/android-job-failure",
    "ephemeral cleanup":'if: ${{ always() }}',
}
for label,needle in android_required.items():
    if needle not in android_workflow:
        raise SystemExit("FAIL: Android staging "+label+" missing")
if "id-token: write" not in android_workflow or "environment: staging" not in android_workflow:
    raise SystemExit("FAIL: Android staging OIDC/environment boundary missing")
if re.search(r"(?i)secrets\.",android_workflow):
    raise SystemExit("FAIL: Android staging must not receive repository secrets or signing material")
for label,pattern in {
    "GitHub Actions cache":r"actions/cache",
    "GitHub artifact handoff":r"actions/upload-artifact|actions/download-artifact",
    "host Gradle execution":r"(^|[ \t])\./gradlew",
    "host-network container":r"--network=(?:bridge|host)",
    "production release publication":r"publishRelease|playstore|firebase deploy|wrangler deploy",
}.items():
    if re.search(pattern,android_workflow,re.IGNORECASE):
        raise SystemExit("FAIL: Android staging forbidden behavior: "+label)
android_order=[
    "/internal/b2-revision-runner/android-next-job",
    "/internal/b2-revision-runner/android-build-tickets",
    "/internal/b2-revision-runner/android-build-source-bundle",
    "/internal/b2-revision-runner/android-capsule-download",
    ":app:assembleRelease",
    "/internal/b2-revision-runner/android-result-tickets",
    "/internal/b2-revision-runner/android-artifact-sessions",
    "/internal/b2-revision-runner/android-artifact-parts",
    "/internal/b2-revision-runner/android-artifact-finalize",
]
if [android_workflow.index(item) for item in android_order] != sorted(android_workflow.index(item) for item in android_order):
    raise SystemExit("FAIL: Android staging phases are not ordered source -> capsule -> offline build -> B2 APK receipt")
android_source_workflow=Path(".github/workflows/devstudio-b2-source-verification.yml").read_text(encoding="utf-8")
if android_source_workflow.index("Submit the offline verification report") > android_source_workflow.index("Admit verified Android dependency capsule"):
    raise SystemExit("FAIL: Android dependency capsule must be admitted only after immutable source attestation")
image_workflow=Path(".github/workflows/devstudio-android-sandbox-image-validation.yml").read_text(encoding="utf-8")
image_ref="ghcr.io/cirruslabs/android-sdk:36@sha256:d9c965f2373f9c8cc023b207cdcc7d21508f98e6a45ab66462fe41aa9f866dea"
for item in (image_ref,"--network=none","--read-only","--cap-drop=ALL","--security-opt no-new-privileges:true","--user=1000:1000","ANDROID_HOME/platforms/android-36","build-tools/36.0.0"):
    if item not in image_workflow:
        raise SystemExit("FAIL: Android sandbox image synthetic validation missing "+item)
if "actions/checkout" in image_workflow or re.search(r"(?i)secrets\.",image_workflow):
    raise SystemExit("FAIL: Android image validation must remain source-free and secret-free")
print("PASS: Android staging is OIDC-bound, B2-source/capsule-bound, offline, digest-pinned, and isolated from production")
