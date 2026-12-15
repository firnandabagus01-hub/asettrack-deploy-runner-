#!/usr/bin/env python3
"""Verify deterministic paired source archive integrity, not trusted provenance."""
import argparse
import hashlib
import json
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import zipfile

MAX_MANIFEST_BYTES = 2 * 1024 * 1024
MAX_FILES = 20000
MAX_FILE_BYTES = 512 * 1024 * 1024
MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
HEX = re.compile(r"^[0-9a-f]{64}$")
COMMIT = re.compile(r"^[0-9a-f]{40,64}$")
EXPECTED_EXCLUSION_POLICY = [
    "generated/cache directories: .git,.gradle,.idea,.next,.nuxt,.pytest_cache,.venv,__pycache__,build,coverage,dist,node_modules,out,target,vendor",
    "local build and Firebase client provisioning files: GoogleService-Info.plist,google-services.json,local.properties",
    "environment, credential and signing-key suffixes: .asc,.env,.jks,.key,.keystore,.mobileprovision,.p12,.pem,.pfx",
    "credential-like JSON names: service-account*, *credentials*, *secret*",
]


class SnapshotVerificationError(Exception):
    pass


def fail(reason):
    raise SnapshotVerificationError(reason)


def safe_path(value):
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


def verify_snapshot(archive_path, manifest_path, expected_project=None, expected_revision=None):
    archive_path = Path(archive_path)
    manifest_path = Path(manifest_path)
    if archive_path.is_symlink() or manifest_path.is_symlink():
        fail("symlink_not_allowed")
    if not archive_path.is_file() or not manifest_path.is_file():
        fail("archive_or_manifest_missing")
    raw = manifest_path.read_bytes()
    if len(raw) > MAX_MANIFEST_BYTES:
        fail("manifest_too_large")
    try:
        manifest = json.loads(raw)
    except (UnicodeDecodeError, json.JSONDecodeError):
        fail("manifest_invalid_json")
    required = {"format_version", "project_id", "revision_id", "created_at", "archive_sha256",
                "source_identity", "exclusions", "files"}
    if not isinstance(manifest, dict) or set(manifest) != required:
        fail("manifest_schema_invalid")
    if manifest["format_version"] != 1:
        fail("manifest_version_unsupported")
    for field in ("project_id", "revision_id", "created_at"):
        value = manifest[field]
        if not isinstance(value, str) or not value or len(value) > 128:
            fail("manifest_identity_invalid")
    if expected_project is not None and manifest["project_id"] != expected_project:
        fail("project_identity_mismatch")
    if expected_revision is not None and manifest["revision_id"] != expected_revision:
        fail("revision_identity_mismatch")
    identity = manifest["source_identity"]
    if not isinstance(identity, dict) or set(identity) != {"android", "website"}:
        fail("source_identity_invalid")
    for target in ("android", "website"):
        item = identity[target]
        if not isinstance(item, dict) or set(item) != {"commit", "tree_sha256"}:
            fail("source_identity_invalid")
        commit = item["commit"]
        if commit is not None and (not isinstance(commit, str) or not COMMIT.fullmatch(commit)):
            fail("source_commit_invalid")
        if not isinstance(item["tree_sha256"], str) or not HEX.fullmatch(item["tree_sha256"]):
            fail("source_tree_hash_invalid")
    exclusions = manifest["exclusions"]
    if (not isinstance(exclusions, dict) or set(exclusions) != {"policy_version", "rules"}
            or exclusions["policy_version"] != 1
            or exclusions["rules"] != EXPECTED_EXCLUSION_POLICY):
        fail("exclusion_policy_invalid")
    archive_hash = manifest["archive_sha256"]
    if not isinstance(archive_hash, str) or not HEX.fullmatch(archive_hash):
        fail("archive_hash_invalid")
    digest = hashlib.sha256()
    with archive_path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != archive_hash:
        fail("archive_hash_mismatch")

    entries = manifest["files"]
    if not isinstance(entries, list) or not entries or len(entries) > MAX_FILES:
        fail("manifest_file_count_invalid")
    expected = {}
    total = 0
    targets = set()
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"path", "size", "sha256"}:
            fail("manifest_entry_invalid")
        rel = safe_path(entry["path"])
        if len(rel.parts) < 2 or rel.parts[0] not in ("android", "website"):
            fail("paired_source_path_invalid")
        targets.add(rel.parts[0])
        key = rel.as_posix().casefold()
        if key in expected:
            fail("duplicate_or_case_collision")
        size = entry["size"]
        file_hash = entry["sha256"]
        if not isinstance(size, int) or isinstance(size, bool) or size < 0 or size > MAX_FILE_BYTES:
            fail("file_size_invalid")
        if not isinstance(file_hash, str) or not HEX.fullmatch(file_hash):
            fail("file_hash_invalid")
        total += size
        if total > MAX_TOTAL_BYTES:
            fail("snapshot_too_large")
        expected[key] = (rel.as_posix(), size, file_hash)
    if targets != {"android", "website"}:
        fail("paired_source_tree_missing")

    actual = set()
    try:
        with zipfile.ZipFile(archive_path, "r") as archive:
            infos = archive.infolist()
            if len(infos) > MAX_FILES:
                fail("archive_file_count_invalid")
            for info in infos:
                raw_name = info.filename[:-1] if info.is_dir() and info.filename.endswith("/") else info.filename
                rel = safe_path(raw_name)
                if info.is_dir():
                    continue
                key = rel.as_posix().casefold()
                if key in actual:
                    fail("archive_duplicate_or_case_collision")
                if key not in expected:
                    fail("archive_unlisted_file")
                mode = (info.external_attr >> 16) & 0xFFFF
                file_type = stat.S_IFMT(mode)
                if stat.S_ISLNK(mode) or file_type not in (0, stat.S_IFREG):
                    fail("archive_non_regular_file")
                expected_path, expected_size, expected_hash = expected[key]
                if rel.as_posix() != expected_path:
                    fail("archive_case_mismatch")
                if info.file_size != expected_size or info.file_size > MAX_FILE_BYTES:
                    fail("file_size_mismatch")
                file_digest = hashlib.sha256()
                with archive.open(info, "r") as member:
                    count = 0
                    for chunk in iter(lambda: member.read(1024 * 1024), b""):
                        count += len(chunk)
                        if count > expected_size:
                            fail("archive_member_size_overrun")
                        file_digest.update(chunk)
                if count != expected_size:
                    fail("file_size_mismatch")
                if file_digest.hexdigest() != expected_hash:
                    fail("file_hash_mismatch")
                actual.add(key)
    except zipfile.BadZipFile:
        fail("archive_invalid")
    if actual != set(expected):
        fail("archive_missing_file")
    return {
        "project_id": manifest["project_id"],
        "revision_id": manifest["revision_id"],
        "files_verified": len(actual),
        "bytes_verified": total,
        "archive_sha256": archive_hash,
        "android_tree_sha256": identity["android"]["tree_sha256"],
        "website_tree_sha256": identity["website"]["tree_sha256"],
        "verified": True,
        "provenance": "integrity_only_not_attested",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--archive", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--project")
    parser.add_argument("--revision")
    args = parser.parse_args()
    try:
        result = verify_snapshot(args.archive, args.manifest, args.project, args.revision)
    except (SnapshotVerificationError, OSError) as exc:
        reason = str(exc) if isinstance(exc, SnapshotVerificationError) else "io_error"
        print("SNAPSHOT_VERIFICATION=FAIL")
        print("REASON=" + reason)
        return 1
    print("SNAPSHOT_VERIFICATION=PASS")
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
