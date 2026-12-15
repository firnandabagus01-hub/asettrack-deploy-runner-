#!/usr/bin/env python3
"""Verify a DevStudio backup manifest against an extracted, isolated snapshot."""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys

MAX_MANIFEST_BYTES = 2 * 1024 * 1024
MAX_FILES = 20000
MAX_FILE_BYTES = 512 * 1024 * 1024
MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
HEX = re.compile(r"^[0-9a-f]{64}$")


class VerificationError(Exception):
    pass


def fail(message):
    raise VerificationError(message)


def safe_relative_path(value):
    if not isinstance(value, str) or not value or len(value) > 512:
        fail("invalid_path")
    if "\\" in value or "\x00" in value or ":" in value:
        fail("unsafe_path")
    path = PurePosixPath(value)
    if path.is_absolute() or any(part in ("", ".", "..") for part in path.parts):
        fail("unsafe_path")
    if path.as_posix() != value:
        fail("non_canonical_path")
    return path


def verify(manifest_path, root_path):
    # Check the caller-supplied path before resolve(): resolving a symlink first
    # erases the symlink identity and would otherwise allow it as a manifest.
    supplied_manifest = Path(manifest_path)
    if supplied_manifest.is_symlink():
        fail("manifest_symlink_not_allowed")
    manifest_path = supplied_manifest.resolve(strict=True)
    root = Path(root_path).resolve(strict=True)
    if not root.is_dir() or not manifest_path.is_file():
        fail("invalid_root_or_manifest")
    raw = manifest_path.read_bytes()
    if len(raw) > MAX_MANIFEST_BYTES:
        fail("manifest_too_large")
    try:
        data = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        fail("manifest_invalid_json")
    if not isinstance(data, dict) or set(data) != {"format_version", "project_id", "revision_id", "files"}:
        fail("manifest_schema_invalid")
    if data["format_version"] != 1:
        fail("manifest_version_unsupported")
    for key in ("project_id", "revision_id"):
        if not isinstance(data[key], str) or not data[key] or len(data[key]) > 128:
            fail("manifest_identity_invalid")
    entries = data["files"]
    if not isinstance(entries, list) or not entries or len(entries) > MAX_FILES:
        fail("manifest_file_count_invalid")

    expected = {}
    total = 0
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"path", "size", "sha256"}:
            fail("manifest_entry_invalid")
        relative = safe_relative_path(entry["path"])
        key = relative.as_posix().casefold()
        if key in expected:
            fail("duplicate_or_case_collision")
        size = entry["size"]
        digest = entry["sha256"]
        if not isinstance(size, int) or isinstance(size, bool) or size < 0 or size > MAX_FILE_BYTES:
            fail("file_size_invalid")
        if not isinstance(digest, str) or not HEX.fullmatch(digest):
            fail("file_hash_invalid")
        total += size
        if total > MAX_TOTAL_BYTES:
            fail("snapshot_too_large")
        expected[key] = (relative, size, digest)

    manifest_rel = None
    try:
        manifest_rel = manifest_path.relative_to(root).as_posix()
    except ValueError:
        pass

    actual = set()
    for current, dirs, files in os.walk(root, followlinks=False):
        current_path = Path(current)
        for name in list(dirs):
            item = current_path / name
            if item.is_symlink():
                fail("symlink_not_allowed")
        for name in files:
            item = current_path / name
            if item.is_symlink() or not stat.S_ISREG(item.lstat().st_mode):
                fail("non_regular_file")
            rel = item.relative_to(root).as_posix()
            if rel == manifest_rel:
                continue
            key = rel.casefold()
            if key not in expected:
                fail("unlisted_file")
            expected_path, expected_size, expected_hash = expected[key]
            if rel != expected_path.as_posix():
                fail("case_mismatch")
            actual.add(key)
            if item.stat().st_size != expected_size:
                fail("file_size_mismatch")
            digest = hashlib.sha256()
            with item.open("rb") as stream:
                for chunk in iter(lambda: stream.read(1024 * 1024), b""):
                    digest.update(chunk)
            if digest.hexdigest() != expected_hash:
                fail("file_hash_mismatch")
    if actual != set(expected):
        fail("missing_file")
    return {"project_id": data["project_id"], "revision_id": data["revision_id"],
            "files_verified": len(expected), "bytes_verified": total, "verified": True}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--root", required=True)
    args = parser.parse_args()
    try:
        result = verify(args.manifest, args.root)
    except (VerificationError, OSError) as exc:
        print("BACKUP_VERIFICATION=FAIL")
        print("REASON=" + (str(exc) if isinstance(exc, VerificationError) else "io_error"))
        return 1
    print("BACKUP_VERIFICATION=PASS")
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
