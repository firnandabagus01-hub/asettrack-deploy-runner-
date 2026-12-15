#!/usr/bin/env python3
"""Safely rehearse restoration of a verified snapshot into a new empty location.

The restore target must not exist. The archive is verified before extraction,
files are written into a temporary sibling directory, re-hashed, then atomically
renamed into place. This tool never overwrites an existing destination.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import sys
import tempfile
import zipfile

from verify_snapshot_archive import SnapshotVerificationError, safe_path, verify_snapshot


class SnapshotRestoreError(Exception):
    pass


def fail(reason):
    raise SnapshotRestoreError(reason)


def ensure_no_symlink_ancestors(path):
    absolute = Path(os.path.abspath(path))
    current = Path(absolute.anchor)
    for part in absolute.parts[1:]:
        current = current / part
        if current.is_symlink():
            fail("restore_path_symlink_not_allowed")


def restore_snapshot(archive_path, manifest_path, destination,
                     expected_project=None, expected_revision=None):
    archive_path = Path(archive_path)
    manifest_path = Path(manifest_path)
    destination = Path(destination)
    ensure_no_symlink_ancestors(destination.parent)
    parent = destination.parent.resolve(strict=True)
    if not parent.is_dir():
        fail("restore_parent_invalid")
    destination = parent / destination.name
    if destination.exists() or destination.is_symlink():
        fail("restore_destination_must_not_exist")
    if not destination.name or destination.name in (".", ".."):
        fail("restore_destination_invalid")

    verified = verify_snapshot(archive_path, manifest_path, expected_project, expected_revision)
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    entries = {item["path"]: item for item in manifest["files"]}
    staging = Path(tempfile.mkdtemp(prefix=".devstudio-restore-", dir=str(parent)))
    try:
        with zipfile.ZipFile(archive_path, "r") as archive:
            for info in archive.infolist():
                if info.is_dir():
                    continue
                rel = safe_path(info.filename)
                target = staging.joinpath(*rel.parts)
                target.parent.mkdir(parents=True, exist_ok=True)
                if target.exists() or target.is_symlink():
                    fail("restore_duplicate_target")
                mode = (info.external_attr >> 16) & 0xFFFF
                if stat.S_ISLNK(mode):
                    fail("restore_symlink_member")
                digest = hashlib.sha256()
                size = 0
                with archive.open(info, "r") as source, target.open("xb") as output:
                    for chunk in iter(lambda: source.read(1024 * 1024), b""):
                        size += len(chunk)
                        digest.update(chunk)
                        output.write(chunk)
                expected = entries.get(rel.as_posix())
                if expected is None or size != expected["size"] or digest.hexdigest() != expected["sha256"]:
                    fail("restore_post_extract_verification_failed")
        actual_files = sum(1 for item in staging.rglob("*") if item.is_file() and not item.is_symlink())
        if actual_files != len(entries):
            fail("restore_file_count_mismatch")
        # Same-volume rename publishes the fully verified tree atomically.
        os.replace(staging, destination)
        return {
            "project_id": verified["project_id"],
            "revision_id": verified["revision_id"],
            "files_restored": actual_files,
            "bytes_verified": verified["bytes_verified"],
            "archive_sha256": verified["archive_sha256"],
            "destination": str(destination),
            "provenance": "integrity_only_not_attested",
        }
    finally:
        if staging.exists():
            shutil.rmtree(staging, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--destination", required=True)
    parser.add_argument("--project")
    parser.add_argument("--revision")
    args = parser.parse_args()
    try:
        result = restore_snapshot(args.archive, args.manifest, args.destination, args.project, args.revision)
    except (SnapshotRestoreError, SnapshotVerificationError, OSError, zipfile.BadZipFile) as exc:
        reason = str(exc) if isinstance(exc, (SnapshotRestoreError, SnapshotVerificationError)) else "io_error"
        print("SNAPSHOT_RESTORE=FAIL")
        print("REASON=" + reason)
        return 1
    print("SNAPSHOT_RESTORE=PASS")
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
