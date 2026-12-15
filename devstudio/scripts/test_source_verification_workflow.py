#!/usr/bin/env python3
"""Static guardrails for the disabled-by-default source verification workflow."""
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github" / "workflows" / "devstudio-source-verification.yml"
text = WORKFLOW.read_text(encoding="utf-8")

assert re.search(r"(?m)^on:\s*$", text), "workflow trigger block missing"
trigger_block = text.split("permissions:", 1)[0]
assert re.search(r"(?m)^  workflow_dispatch:\s*$", trigger_block), "manual trigger missing"
for forbidden in ("push:", "pull_request:", "schedule:", "release:", "workflow_run:"):
    assert forbidden not in trigger_block, f"automatic trigger forbidden: {forbidden}"

assert "if: vars.DEVSTUDIO_SOURCE_VERIFICATION_ENABLED == 'true'" in text
assert "runs-on: ubuntu-24.04" in text
assert "environment: staging" in text
assert "timeout-minutes: 15" in text
assert re.search(r"(?m)^  contents: read$", text)
assert re.search(r"(?m)^  id-token: write$", text)
assert re.search(r"uses: actions/checkout@[0-9a-f]{40}", text)
assert "persist-credentials: false" in text
assert "devstudio/scripts/verify_source_bundle.py" in text
assert "/internal/runner/tickets" in text
assert "/internal/runner/source-bundle" in text
assert "/internal/runner/verification-report" in text
assert "echo \"::add-mask::$OIDC_TOKEN\"" in text
assert "echo \"::add-mask::$SOURCE_TICKET\"" in text
assert "trap 'rm -rf \"$WORKDIR\"' EXIT" in text
assert "set -euo pipefail" in text
assert "set -x" not in text

for forbidden in (
    "self-hosted", "actions/upload-artifact", "actions/cache",
    "secrets: inherit", "npm run build", "gradlew", "gradle build",
    "docker run", "git clone"
):
    assert forbidden not in text, f"source execution/build/cache/runner behavior forbidden: {forbidden}"

print("PASS: source verification workflow is manual-only and disabled unless explicitly enabled")
print("PASS: public ephemeral runner uses least-privilege OIDC and pinned automation checkout")
print("PASS: workflow downloads no source artifacts to GitHub and executes no project build scripts")
print("PASS: OIDC/ticket values are masked and temporary source workspace is cleaned")
print("DEVSTUDIO_SOURCE_VERIFICATION_WORKFLOW_ACCEPTANCE=PASS")
