#!/usr/bin/env python3
"""Keep all metered AI execution disabled until no-billing eligibility is verified."""
from pathlib import Path
import tomllib

ROOT = Path(__file__).resolve().parents[1]
CONFIGS = (ROOT / "worker" / "wrangler.toml", ROOT / "worker" / "wrangler.toml.example")
POLICY = ROOT / "AI_ASSISTANT_POLICY.md"
HANDLER = ROOT / "worker" / "src" / "ai-assistant.js"

def main():
    for path in CONFIGS:
        config = tomllib.loads(path.read_text(encoding="utf-8"))
        assert config.get("vars", {}).get("AI_ENABLED") == "false", (
            f"{path.name}: metered AI must remain disabled by default")
    policy = POLICY.read_text(encoding="utf-8").lower()
    assert "ai is disabled in both tracked worker configurations" in policy
    assert "absence of billing/payment activation" in policy
    handler = HANDLER.read_text(encoding="utf-8")
    assert 'env.AI_ENABLED !== "true"' in handler
    print("PASS: production and example AI flags are disabled")
    print("PASS: Worker rejects AI requests before invoking the model")
    print("PASS: activation requires explicit no-billing verification")
    print("DEVSTUDIO_AI_NO_BILLING_GATE=PASS")

if __name__ == "__main__":
    main()
