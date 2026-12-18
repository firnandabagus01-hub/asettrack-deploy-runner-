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
        by_name = {binding["name"]: binding for binding in bindings}
        assert set(by_name) == {"API_RATE_LIMITER", "AUTH_RATE_LIMITER"}
        binding = by_name["API_RATE_LIMITER"]
        assert binding["namespace_id"] == EXPECTED_NAMESPACE
        assert binding["simple"]["limit"] == 60
        assert binding["simple"]["period"] == 60
        auth = by_name["AUTH_RATE_LIMITER"]
        assert auth["namespace_id"] == "20261216011602"
        assert auth["simple"]["limit"] == 10
        assert auth["simple"]["period"] == 60
    production = tomllib.loads(CONFIGS[0].read_text(encoding="utf-8"))
    assert production.get("vars", {}).get("DEVSTUDIO_API_ENABLED") == "false"
    example = tomllib.loads(CONFIGS[1].read_text(encoding="utf-8"))
    assert example.get("vars", {}).get("DEVSTUDIO_API_ENABLED", "false") != "true"
    d1 = production.get("d1_databases", [])
    assert len(d1) == 1 and d1[0]["binding"] == "DB"
    assert d1[0]["database_name"] == "palapa-devstudio-meta"
    assert len(d1[0]["database_id"]) == 36
    assert d1[0]["migrations_dir"] == "../schema"
    worker = (ROOT / "worker" / "src" / "index.js").read_text(encoding="utf-8")
    assert "env.API_RATE_LIMITER.limit" in worker
    assert "env.AUTH_RATE_LIMITER.limit" in (ROOT / "worker" / "src" / "owner-auth.js").read_text(encoding="utf-8")
    assert 'key: "projects:uid:"' in worker
    assert 'key: "projects:ip:"' in worker
    assert 'key: "build-request:uid:"' in worker
    assert 'key: "build-request:ip:"' in worker
    print("PASS: API and dedicated authentication rate-limit bindings are configured consistently")
    print("PASS: production API feature flag is explicitly disabled; example remains fail-closed")
    print("PASS: user and IP rate-limit keys are wired in the Worker")
    print("DEVSTUDIO_RATE_LIMITER_CONFIG=PASS")


if __name__ == "__main__":
    main()
