#!/usr/bin/env python3
"""Acceptance tests for safe, verified snapshot restoration."""
from pathlib import Path
import tempfile

from build_snapshot_archive import build_snapshot
from restore_snapshot_archive import SnapshotRestoreError, restore_snapshot


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        android = root / "android-source"
        website = root / "website-source"
        (android / "app").mkdir(parents=True)
        (website / "src").mkdir(parents=True)
        (android / "app" / "Main.kt").write_bytes(b"android-fixture")
        (website / "src" / "App.jsx").write_bytes(b"website-fixture")
        archive = root / "snapshot.zip"
        manifest = root / "manifest.json"
        build_snapshot(android, website, archive, manifest, "asettrack-paired", "restore-test-01")

        destination = root / "restored" / "revision-01"
        destination.parent.mkdir()
        result = restore_snapshot(archive, manifest, destination, "asettrack-paired", "restore-test-01")
        assert result["files_restored"] == 2
        assert result["provenance"] == "integrity_only_not_attested"
        assert (destination / "android" / "app" / "Main.kt").read_bytes() == b"android-fixture"
        assert (destination / "website" / "src" / "App.jsx").read_bytes() == b"website-fixture"

        # Existing destinations are never overwritten.
        protected = root / "protected"
        protected.mkdir()
        marker = protected / "keep.txt"
        marker.write_text("do-not-overwrite", encoding="utf-8")
        try:
            restore_snapshot(archive, manifest, protected)
        except SnapshotRestoreError as exc:
            assert str(exc) == "restore_destination_must_not_exist"
        else:
            raise AssertionError("restore overwrote an existing destination")
        assert marker.read_text(encoding="utf-8") == "do-not-overwrite"

        # A symlinked parent must be rejected before any write.
        real_parent = root / "real-parent"
        real_parent.mkdir()
        linked_parent = root / "linked-parent"
        linked_parent.symlink_to(real_parent, target_is_directory=True)
        try:
            restore_snapshot(archive, manifest, linked_parent / "restore")
        except SnapshotRestoreError as exc:
            assert str(exc) == "restore_path_symlink_not_allowed"
        else:
            raise AssertionError("restore accepted a symlinked parent")
        assert not (real_parent / "restore").exists()

        # Identity mismatch must fail before creating the target directory.
        wrong_target = root / "wrong-identity"
        try:
            restore_snapshot(archive, manifest, wrong_target, "wrong-project", "restore-test-01")
        except Exception as exc:
            assert "project_identity_mismatch" in str(exc)
        else:
            raise AssertionError("restore accepted a mismatched project identity")
        assert not wrong_target.exists()

    print("PASS: verified paired archive restored with exact contents")
    print("PASS: existing destination and symlinked parent rejected")
    print("PASS: identity mismatch rejected before restore")
    print("DEVSTUDIO_SNAPSHOT_RESTORE_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
