#!/usr/bin/env python3
"""Validate native Cloudflare Workers rate-limit bindings and safe API defaults."""
from pathlib import Path
import tomllib

ROOT = Path(__file__).resolve().parents[1]
CONFIGS = (
    ROOT / "worker" / "wrangler.toml",
    ROOT / "worker" / "wrangler.toml.example",
)
EXPECTED_NAMESPACE = "20261216011601"


def main():
    for path in CONFIGS:
        config = tomllib.loads(path.read_text(encoding="utf-8"))
        bindings = config.get("ratelimits", [])
        assert len(bindings) == 1, f"{path.name}: expected exactly one rate-limit binding"
        binding = bindings[0]
        assert binding["name"] == "API_RATE_LIMITER"
        assert binding["namespace_id"] == EXPECTED_NAMESPACE
        assert binding["simple"]["limit"] == 60
        assert binding["simple"]["period"] == 60
    production = tomllib.loads(CONFIGS[0].read_text(encoding="utf-8"))
    assert production.get("vars", {}).get("DEVSTUDIO_API_ENABLED", "false") != "true"
    assert "# D1_BINDING_PLACEHOLDER_BEGIN" in CONFIGS[0].read_text(encoding="utf-8")
    worker = (ROOT / "worker" / "src" / "index.js").read_text(encoding="utf-8")
    assert "env.API_RATE_LIMITER.limit" in worker
    assert 'key: "projects:uid:"' in worker
    assert 'key: "projects:ip:"' in worker
    assert 'key: "build-request:uid:"' in worker
    assert 'key: "build-request:ip:"' in worker
    print("PASS: native API_RATE_LIMITER binding is configured consistently")
    print("PASS: API feature flag remains disabled until explicit activation")
    print("PASS: user and IP rate-limit keys are wired in the Worker")
    print("DEVSTUDIO_RATE_LIMITER_CONFIG=PASS")


if __name__ == "__main__":
    main()
