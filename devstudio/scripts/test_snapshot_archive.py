#!/usr/bin/env python3
"""Adversarial tests for deterministic paired snapshot build and verification."""
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile

from build_snapshot_archive import build_snapshot, SnapshotBuildError
from verify_snapshot_archive import SnapshotVerificationError, verify_snapshot


def build_fixture(root, files):
    archive = root / "snapshot.zip"
    entries = []
    with zipfile.ZipFile(archive, "w", compression=zipfile.ZIP_DEFLATED) as output:
        for name, content in files.items():
            output.writestr(name, content)
            entries.append({"path": name, "size": len(content), "sha256": hashlib.sha256(content).hexdigest()})
    manifest = {
        "format_version": 1,
        "project_id": "asettrack-paired",
        "revision_id": "snapshot-immutable-01",
        "created_at": "1980-01-01T00:00:00Z",
        "archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
        "source_identity": {
            "android": {"commit": None, "tree_sha256": "a" * 64},
            "website": {"commit": None, "tree_sha256": "b" * 64},
        },
        "exclusions": {
            "policy_version": 1,
            "rules": [
                "generated/cache directories: .git,.gradle,.idea,.next,.nuxt,.pytest_cache,.venv,__pycache__,build,coverage,dist,node_modules,out,target,vendor",
                "local build and Firebase client provisioning files: GoogleService-Info.plist,google-services.json,local.properties",
                "environment, credential and signing-key suffixes: .asc,.env,.jks,.key,.keystore,.mobileprovision,.p12,.pem,.pfx",
                "credential-like JSON names: service-account*, *credentials*, *secret*",
            ],
        },
        "files": entries,
    }
    sidecar = root / "manifest.json"
    sidecar.write_text(json.dumps(manifest), encoding="utf-8")
    return archive, sidecar, manifest


def rejected(archive, sidecar, manifest, reason, expected_project=None, expected_revision=None):
    sidecar.write_text(json.dumps(manifest), encoding="utf-8")
    try:
        verify_snapshot(archive, sidecar, expected_project, expected_revision)
    except SnapshotVerificationError as exc:
        assert str(exc) == reason, (reason, str(exc))
        return
    raise AssertionError("accepted forbidden snapshot: " + reason)


def test_builder(root):
    android = root / "android-src"
    website = root / "website-src"
    (android / "app" / "src").mkdir(parents=True)
    (website / "src").mkdir(parents=True)
    (android / "app" / "src" / "Main.kt").write_text("android-source", encoding="utf-8")
    (website / "src" / "App.jsx").write_text("website-source", encoding="utf-8")
    (android / "local.properties").write_text("sdk.dir=/private", encoding="utf-8")
    (android / ".env.production").write_text("TOKEN=not-for-archive", encoding="utf-8")
    (website / "node_modules").mkdir()
    (website / "node_modules" / "package.js").write_text("generated", encoding="utf-8")
    archive1, manifest1 = root / "paired-1.zip", root / "paired-1.json"
    archive2, manifest2 = root / "paired-2.zip", root / "paired-2.json"
    result = build_snapshot(android, website, archive1, manifest1, "asettrack-paired", "rev-001")
    build_snapshot(android, website, archive2, manifest2, "asettrack-paired", "rev-001")
    assert archive1.read_bytes() == archive2.read_bytes(), "archive must be byte-for-byte deterministic"
    assert manifest1.read_bytes() == manifest2.read_bytes(), "manifest must be deterministic"
    verified = verify_snapshot(archive1, manifest1, "asettrack-paired", "rev-001")
    assert verified["verified"] and verified["files_verified"] == 2
    assert result["provenance"] == "integrity_only_not_attested"
    with zipfile.ZipFile(archive1) as archive:
        names = set(archive.namelist())
        assert names == {"android/app/src/Main.kt", "website/src/App.jsx"}
    assert all("local.properties" not in item["path"] for item in json.loads(manifest1.read_text(encoding="utf-8"))["files"])

    try:
        build_snapshot(android, website, android / "nested.zip", root / "nested.json", "asettrack-paired", "rev-003")
    except SnapshotBuildError as exc:
        assert str(exc) == "output_must_be_outside_source_roots"
    else:
        raise AssertionError("builder accepted an output archive inside a source tree")

    try:
        build_snapshot(android, android, root / "overlap.zip", root / "overlap.json", "asettrack-paired", "rev-004")
    except SnapshotBuildError as exc:
        assert str(exc) == "source_roots_must_be_disjoint"
    else:
        raise AssertionError("builder accepted overlapping paired source roots")

    link = android / "linked-source"
    link.symlink_to(android / "app" / "src" / "Main.kt")
    try:
        build_snapshot(android, website, root / "bad.zip", root / "bad.json", "asettrack-paired", "rev-002")
    except SnapshotBuildError as exc:
        assert str(exc) == "source_symlink_not_allowed"
    else:
        raise AssertionError("builder accepted source symlink")


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        test_builder(root / "builder")
        root2 = root / "verifier"
        root2.mkdir()
        archive, sidecar, manifest = build_fixture(
            root2, {"android/app/src/Main.kt": b"android", "website/src/App.jsx": b"website"}
        )
        result = verify_snapshot(archive, sidecar, "asettrack-paired", "snapshot-immutable-01")
        assert result["verified"] and result["files_verified"] == 2
        assert result["provenance"] == "integrity_only_not_attested"

        bad = dict(manifest, project_id="other-project")
        rejected(archive, sidecar, bad, "project_identity_mismatch", "asettrack-paired", "snapshot-immutable-01")
        bad = dict(manifest, revision_id="other-revision")
        rejected(archive, sidecar, bad, "revision_identity_mismatch", "asettrack-paired", "snapshot-immutable-01")
        bad = dict(manifest, archive_sha256="0" * 64)
        rejected(archive, sidecar, bad, "archive_hash_mismatch")
        bad = dict(manifest)
        bad["files"] = list(manifest["files"]) + [dict(manifest["files"][0])]
        rejected(archive, sidecar, bad, "duplicate_or_case_collision")
        bad = dict(manifest)
        bad["files"] = [dict(manifest["files"][0], path="../escape")]
        rejected(archive, sidecar, bad, "unsafe_path")
        bad = dict(manifest, exclusions={"policy_version": 1, "rules": []})
        rejected(archive, sidecar, bad, "exclusion_policy_invalid")

        sidecar.write_text(json.dumps(manifest), encoding="utf-8")
        archive.write_bytes(archive.read_bytes() + b"tamper")
        try:
            verify_snapshot(archive, sidecar)
        except SnapshotVerificationError as exc:
            assert str(exc) == "archive_hash_mismatch"
        else:
            raise AssertionError("accepted archive whose bytes changed")

        symlink_archive = root2 / "snapshot-link.zip"
        symlink_archive.symlink_to(archive)
        try:
            verify_snapshot(symlink_archive, sidecar)
        except SnapshotVerificationError as exc:
            assert str(exc) == "symlink_not_allowed"
        else:
            raise AssertionError("accepted symlinked archive")

    print("PASS: paired Android + Website snapshot is deterministic")
    print("PASS: sensitive/generated exclusions and source symlink rejection")
    print("PASS: manifest identity, exclusion policy, archive and per-file hashes verified")
    print("PASS: traversal, duplicates, tampering and archive symlinks rejected")
    print("DEVSTUDIO_SNAPSHOT_BUILDER_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
