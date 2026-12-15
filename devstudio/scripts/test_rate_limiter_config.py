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
    d1 = production.get("d1_databases", [])
    assert len(d1) == 1 and d1[0]["binding"] == "DB"
    assert d1[0]["database_name"] == "palapa-devstudio-meta"
    assert len(d1[0]["database_id"]) == 36
    assert d1[0]["migrations_dir"] == "../schema"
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
