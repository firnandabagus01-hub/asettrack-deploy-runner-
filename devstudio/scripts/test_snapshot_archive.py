#!/usr/bin/env python3
"""Adversarial tests for immutable archive + sidecar manifest verification."""
import hashlib
import json
from pathlib import Path
import tempfile
import zipfile

from verify_snapshot_archive import SnapshotVerificationError, verify_snapshot


def build(root, files):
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
        "created_at": "2026-12-15T00:00:00Z",
        "archive_sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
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


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        archive, sidecar, manifest = build(root, {"android/app/src/Main.kt": b"android", "website/src/App.jsx": b"website"})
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

        # Restore the authentic sidecar, then mutate archive bytes: archive hash must fail first.
        sidecar.write_text(json.dumps(manifest), encoding="utf-8")
        archive.write_bytes(archive.read_bytes() + b"tamper")
        try:
            verify_snapshot(archive, sidecar)
        except SnapshotVerificationError as exc:
            assert str(exc) == "archive_hash_mismatch"
        else:
            raise AssertionError("accepted archive whose bytes changed")

        symlink_archive = root / "snapshot-link.zip"
        symlink_archive.symlink_to(archive)
        try:
            verify_snapshot(symlink_archive, sidecar)
        except SnapshotVerificationError as exc:
            assert str(exc) == "symlink_not_allowed"
        else:
            raise AssertionError("accepted symlinked archive")

    print("PASS: archive and per-file SHA-256 verified")
    print("PASS: project/revision identity mismatch rejected")
    print("PASS: archive tampering, traversal, duplicates and symlink rejected")
    print("DEVSTUDIO_SNAPSHOT_ARCHIVE_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
