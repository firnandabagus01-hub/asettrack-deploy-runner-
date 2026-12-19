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
for forbidden in ("push:","pull_request:","release:","workflow_run:"):
    if forbidden in trigger:
        raise SystemExit("FAIL: automatic trigger forbidden: "+forbidden)

required={
    "default-off repository gate":"if: vars.DEVSTUDIO_B2_WEBSITE_STAGING_ENABLED == 'true'",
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
    "secrets passed into project build":r"(?i)secrets\.",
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

print("PASS: B2 Website staging supports manual dispatch and authenticated five-minute queue polling")
print("PASS: the runner uses a single concurrency lane and remains default-off")
print("PASS: source is read from B2 and verified before isolated offline execution")
print("PASS: no runner credentials or network are exposed to project code")
print("PASS: artifacts require B2 upload and Worker-side SHA-256 read-back")
print("DEVSTUDIO_B2_WEBSITE_STAGING_WORKFLOW_ACCEPTANCE=PASS")
