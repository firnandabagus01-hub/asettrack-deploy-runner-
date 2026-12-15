#!/usr/bin/env python3
"""Create deterministic, paired Android + Website source snapshots.

The command only reads the supplied source trees and writes a ZIP plus sidecar
manifest. It never uploads, deploys, builds, or changes the source trees.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import sys
import zipfile

MAX_FILES = 20000
MAX_FILE_BYTES = 512 * 1024 * 1024
MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024
HEX = re.compile(r"^[0-9a-f]{64}$")
COMMIT = re.compile(r"^[0-9a-f]{40,64}$")
EXCLUDED_DIRS = {
    ".git", ".gradle", ".idea", ".next", ".nuxt", ".pytest_cache",
    ".venv", "__pycache__", "build", "coverage", "dist", "node_modules",
    "out", "target", "vendor",
}
EXCLUDED_NAMES = {
    "local.properties", "google-services.json", "GoogleService-Info.plist",
}
EXCLUDED_SUFFIXES = {
    ".env", ".pem", ".key", ".p12", ".pfx", ".jks", ".keystore",
    ".mobileprovision", ".asc",
}
EXCLUSION_POLICY = [
    "generated/cache directories: " + ",".join(sorted(EXCLUDED_DIRS)),
    "local build and Firebase client provisioning files: " + ",".join(sorted(EXCLUDED_NAMES)),
    "environment, credential and signing-key suffixes: " + ",".join(sorted(EXCLUDED_SUFFIXES)),
    "credential-like JSON names: service-account*, *credentials*, *secret*",
]
FIXED_TIME = (1980, 1, 1, 0, 0, 0)


class SnapshotBuildError(Exception):
    pass


def fail(reason):
    raise SnapshotBuildError(reason)


def excluded(rel):
    parts = rel.parts
    if any(part in EXCLUDED_DIRS for part in parts[:-1]):
        return True
    name = parts[-1]
    lower = name.lower()
    if name in EXCLUDED_NAMES or lower.startswith(".env"):
        return True
    if Path(lower).suffix in EXCLUDED_SUFFIXES:
        return True
    if lower.endswith(".json") and (
        lower.startswith("service-account") or "credentials" in lower or "secret" in lower
    ):
        return True
    return False


def collect_tree(root, prefix):
    root = Path(root)
    if root.is_symlink() or not root.is_dir():
        fail("source_root_missing_or_symlink")
    result = []
    for current, dirs, files in os.walk(root, topdown=True, followlinks=False):
        current_path = Path(current)
        kept_dirs = []
        for name in sorted(dirs):
            candidate = current_path / name
            rel = PurePosixPath(prefix, candidate.relative_to(root).as_posix())
            if candidate.is_symlink():
                fail("source_symlink_not_allowed")
            if name in EXCLUDED_DIRS:
                continue
            if not excluded(rel):
                kept_dirs.append(name)
        dirs[:] = kept_dirs
        for name in sorted(files):
            candidate = current_path / name
            if candidate.is_symlink():
                fail("source_symlink_not_allowed")
            rel = PurePosixPath(prefix, candidate.relative_to(root).as_posix())
            if excluded(rel):
                continue
            if not candidate.is_file():
                fail("source_non_regular_file")
            size = candidate.stat().st_size
            if size > MAX_FILE_BYTES:
                fail("source_file_too_large")
            result.append((rel.as_posix(), candidate, size))
    return result


def sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def tree_hash(entries):
    digest = hashlib.sha256()
    for name, path, size in entries:
        digest.update(name.encode("utf-8"))
        digest.update(b"\0")
        digest.update(str(size).encode("ascii"))
        digest.update(b"\0")
        digest.update(bytes.fromhex(sha256_file(path)))
        digest.update(b"\n")
    return digest.hexdigest()


def build_snapshot(android_root, website_root, archive_path, manifest_path,
                   project_id, revision_id, android_commit=None, website_commit=None):
    if not project_id or len(project_id) > 128 or not revision_id or len(revision_id) > 128:
        fail("identity_invalid")
    for commit in (android_commit, website_commit):
        if commit is not None and not COMMIT.fullmatch(commit):
            fail("source_commit_invalid")
    android_supplied = Path(android_root)
    website_supplied = Path(website_root)
    if android_supplied.is_symlink() or website_supplied.is_symlink():
        fail("source_root_missing_or_symlink")
    android_root = android_supplied.resolve(strict=True)
    website_root = website_supplied.resolve(strict=True)
    if android_root == website_root or android_root in website_root.parents or website_root in android_root.parents:
        fail("source_roots_must_be_disjoint")
    for output in (Path(archive_path).absolute(), Path(manifest_path).absolute()):
        resolved_parent = output.parent.resolve(strict=False)
        candidate = resolved_parent / output.name
        if candidate == android_root or candidate in android_root.parents or android_root in candidate.parents:
            fail("output_must_be_outside_source_roots")
        if candidate == website_root or candidate in website_root.parents or website_root in candidate.parents:
            fail("output_must_be_outside_source_roots")
    android = collect_tree(android_root, "android")
    website = collect_tree(website_root, "website")
    if not android or not website:
        fail("paired_source_tree_empty")
    entries = sorted(android + website, key=lambda item: item[0])
    if len(entries) > MAX_FILES:
        fail("snapshot_file_count_exceeded")
    total = sum(item[2] for item in entries)
    if total > MAX_TOTAL_BYTES:
        fail("snapshot_too_large")
    seen = set()
    manifest_files = []
    archive_path = Path(archive_path)
    manifest_path = Path(manifest_path)
    if archive_path.is_symlink() or manifest_path.is_symlink():
        fail("output_symlink_not_allowed")
    if archive_path.resolve() == manifest_path.resolve():
        fail("archive_manifest_path_collision")
    archive_path.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive_path, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as output:
        for name, source, size in entries:
            key = name.casefold()
            if key in seen:
                fail("duplicate_or_case_collision")
            seen.add(key)
            file_hash = sha256_file(source)
            info = zipfile.ZipInfo(name, FIXED_TIME)
            info.compress_type = zipfile.ZIP_DEFLATED
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o644) << 16
            info.flag_bits = 0
            with source.open("rb") as stream:
                output.writestr(info, stream.read(), compress_type=zipfile.ZIP_DEFLATED, compresslevel=9)
            manifest_files.append({"path": name, "size": size, "sha256": file_hash})
    manifest = {
        "format_version": 1,
        "project_id": project_id,
        "revision_id": revision_id,
        "created_at": "1980-01-01T00:00:00Z",
        "archive_sha256": sha256_file(archive_path),
        "source_identity": {
            "android": {"commit": android_commit, "tree_sha256": tree_hash(android)},
            "website": {"commit": website_commit, "tree_sha256": tree_hash(website)},
        },
        "exclusions": {"policy_version": 1, "rules": EXCLUSION_POLICY},
        "files": manifest_files,
    }
    manifest_path.write_text(json.dumps(manifest, sort_keys=True, separators=(",", ":")) + "\n", encoding="utf-8")
    return {
        "project_id": project_id, "revision_id": revision_id,
        "files": len(manifest_files), "bytes": total,
        "archive_sha256": manifest["archive_sha256"],
        "android_tree_sha256": manifest["source_identity"]["android"]["tree_sha256"],
        "website_tree_sha256": manifest["source_identity"]["website"]["tree_sha256"],
        "provenance": "integrity_only_not_attested",
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--android-root", required=True)
    parser.add_argument("--website-root", required=True)
    parser.add_argument("--archive", required=True)
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--project", required=True)
    parser.add_argument("--revision", required=True)
    parser.add_argument("--android-commit")
    parser.add_argument("--website-commit")
    args = parser.parse_args()
    try:
        result = build_snapshot(
            args.android_root, args.website_root, args.archive, args.manifest,
            args.project, args.revision, args.android_commit, args.website_commit,
        )
    except (SnapshotBuildError, OSError) as exc:
        reason = str(exc) if isinstance(exc, SnapshotBuildError) else "io_error"
        print("SNAPSHOT_BUILD=FAIL")
        print("REASON=" + reason)
        return 1
    print("SNAPSHOT_BUILD=PASS")
    print(json.dumps(result, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
