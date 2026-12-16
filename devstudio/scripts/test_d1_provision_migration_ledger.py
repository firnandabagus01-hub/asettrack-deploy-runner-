#!/usr/bin/env python3
"""Keep the guarded D1 provisioning workflow aligned with the complete schema ledger."""
from pathlib import Path
import re
import sys

root = Path(__file__).resolve().parents[1]
workflow = (root.parent / ".github" / "workflows" / "devstudio-provision-d1.yml").read_text(encoding="utf-8")
migrations = sorted(path.name for path in (root / "schema").glob("*.sql"))

def require(condition, message):
    if not condition:
        print("FAIL: " + message, file=sys.stderr)
        raise SystemExit(1)

require("workflow_dispatch:" in workflow, "D1 provisioning must remain manual-only")
require("PROVISION_DEVSTUDIO_D1_FREE_ONLY" in workflow, "explicit provisioning confirmation is missing")
require("WORKERS_FREE_NO_BILLING_CONFIRMED" in workflow, "no-billing confirmation is missing")
require("D1_LEDGER_RECONCILED_BACKUP_VERIFIED" in workflow,
        "live D1 ledger reconciliation and recoverable-backup confirmation is missing")
require("find ../schema -maxdepth 1 -type f -name '*.sql'" in workflow,
        "expected migration names must be derived from the checked-out schema")
require("SELECT name FROM sqlite_master WHERE type='table' AND name='d1_migrations'" in workflow,
        "workflow must safely detect a fresh migration ledger")
require('SELECT name FROM d1_migrations ORDER BY name' in workflow,
        "workflow must inspect the actual remote migration names")
require("expected_prefix=" in workflow and "not a prefix of this immutable schema" in workflow,
        "workflow must reject divergent remote migration history before applying changes")
require("final_check=" in workflow and "final_migrations=" in workflow,
        "workflow must verify the exact final migration ledger after apply")
require(workflow.index("expected_prefix=") < workflow.index("d1 migrations apply"),
        "remote migration preflight must occur before any migration is applied")
require(".. | objects | .results? // empty | .[]? | .name? // empty" in workflow,
        "workflow must parse exact migration ledger row names")
require("diff -u" in workflow, "workflow must fail if remote and expected migration names differ")
require("Expected 10 applied D1 migrations" not in workflow and
        not re.search(r'applied_count\s*"?\s*=\s*"10"', workflow),
        "stale hard-coded ten-migration assertion remains")
require("npx --yes wrangler@4.173.1 d1 migrations apply" in workflow,
        "guarded migration apply step unexpectedly missing")
require("npx --yes wrangler@4.173.1 deploy" not in workflow,
        "D1 provisioning workflow must not deploy the Worker")
require("contents: read" in workflow and "contents: write" not in workflow,
        "D1 provisioning must use read-only repository permissions")
require("contents: write" not in workflow and "GITHUB_TOKEN" not in workflow and
        "api.github.com/repos/" not in workflow and 'method="PUT"' not in workflow,
        "D1 provisioning must never write configuration directly to main")
require("GITHUB_STEP_SUMMARY" in workflow and
        "separate reviewed pull request" in workflow,
        "D1 provisioning must report its ID without mutating repository files")
require(bool(migrations), "schema migration directory is empty")
for name in migrations:
    require(name in workflow or "find ../schema" in workflow,
            f"migration {name} is not covered by dynamic ledger validation")

print(f"PASS: guarded D1 provisioning validates the exact remote migration names against all {len(migrations)} schema files; no Worker deploy is included")
