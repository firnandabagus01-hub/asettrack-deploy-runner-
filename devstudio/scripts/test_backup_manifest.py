#!/usr/bin/env python3
"""Adversarial tests for the DevStudio backup manifest verifier."""
import hashlib
import json
from pathlib import Path
import tempfile

from verify_backup_manifest import VerificationError, verify


def make_snapshot(root, files):
    entries = []
    for name, content in files.items():
        target = root / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(content)
        entries.append({"path": name, "size": len(content), "sha256": hashlib.sha256(content).hexdigest()})
    manifest = {"format_version": 1, "project_id": "website", "revision_id": "rev-immutable-1", "files": entries}
    path = root / "manifest.json"
    path.write_text(json.dumps(manifest), encoding="utf-8")
    return path, manifest


def rejected(root, manifest_path, manifest, label):
    manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
    try:
        verify(manifest_path, root)
    except VerificationError:
        return
    raise AssertionError("accepted forbidden backup state: " + label)


def main():
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        manifest_path, manifest = make_snapshot(root, {"src/App.jsx": b"immutable source", "dist/index.html": b"built"})
        result = verify(manifest_path, root)
        assert result["verified"] is True and result["files_verified"] == 2

        bad = dict(manifest)
        bad["files"] = list(manifest["files"]) + [dict(manifest["files"][0])]
        rejected(root, manifest_path, bad, "duplicate file path")

        bad = dict(manifest)
        bad["files"] = [dict(manifest["files"][0], path="../escape.txt")]
        rejected(root, manifest_path, bad, "parent traversal")

        bad = dict(manifest)
        bad["files"] = [dict(manifest["files"][0], path="C:/outside.txt")]
        rejected(root, manifest_path, bad, "drive path")

        bad = dict(manifest)
        bad["files"] = [dict(manifest["files"][0], path="SRC/app.jsx")]
        rejected(root, manifest_path, bad, "case-colliding path")

        bad = dict(manifest)
        bad["files"] = [dict(manifest["files"][0], sha256="0" * 64), manifest["files"][1]]
        rejected(root, manifest_path, bad, "tampered file hash")

        bad = dict(manifest)
        bad["files"] = [manifest["files"][0]]
        rejected(root, manifest_path, bad, "unlisted extracted file")

        (root / "extra.txt").write_bytes(b"unlisted")
        try:
            verify(manifest_path, root)
        except VerificationError as exc:
            assert str(exc) == "unlisted_file"
        else:
            raise AssertionError("accepted unlisted extracted file")
        (root / "extra.txt").unlink()

        (root / "link").symlink_to(root / "src" / "App.jsx")
        try:
            verify(manifest_path, root)
        except VerificationError as exc:
            assert str(exc) in {"non_regular_file", "symlink_not_allowed"}
        else:
            raise AssertionError("accepted symlink in snapshot")
        (root / "link").unlink()

        # A symlink supplied as the manifest must be rejected before resolve(),
        # otherwise Path.resolve() hides the fact that the caller used a link.
        manifest_link = root / "manifest-link.json"
        manifest_link.symlink_to(manifest_path)
        try:
            verify(manifest_link, root)
        except VerificationError as exc:
            assert str(exc) == "manifest_symlink_not_allowed"
        else:
            raise AssertionError("accepted symlink supplied as manifest")
        manifest_link.unlink()

    print("PASS: immutable file hashes and sizes verified")
    print("PASS: traversal, drive paths, duplicate and case-collision rejected")
    print("PASS: tampering, missing and unlisted files rejected")
    print("PASS: symlinks rejected")
    print("DEVSTUDIO_BACKUP_MANIFEST_ACCEPTANCE=PASS")


if __name__ == "__main__":
    main()
