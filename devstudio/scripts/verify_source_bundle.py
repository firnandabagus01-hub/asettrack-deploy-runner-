#!/usr/bin/env python3
"""Offline, fail-closed verifier and bounded extractor for PALAPA DevStudio bundles."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import stat
import tempfile
import unicodedata
import zipfile
from pathlib import Path

MAX_ARCHIVE_BYTES = 50 * 1024 * 1024
MAX_MANIFEST_BYTES = 8 * 1024
MAX_ENTRIES = 5000
MAX_ENTRY_BYTES = 50 * 1024 * 1024
MAX_EXPANDED_BYTES = 250 * 1024 * 1024
MAX_RATIO = 100
TARGETS = {"website", "android-group"}
WEBSITE_COLUMNS = (
    "Nama Aset", "Kode Aset", "Kategori", "Lantai", "Area / Ruangan",
    "Merek/Tipe", "Kondisi", "Interval Hari", "Catatan",
)
FORBIDDEN_DIRS = {
    ".git", ".wrangler", "_backups", "backups", "backup",
    "node_modules", ".gradle", "build", "dist", "coverage"
}
WINDOWS_DEVICES = {"CON", "PRN", "AUX", "NUL", *(f"COM{i}" for i in range(1, 10)),
                   *(f"LPT{i}" for i in range(1, 10))}
SECRET_NAMES = {".env", ".env.local", ".env.production", ".env.development",
                "service-account.json", "firebase-adminsdk.json", "local.properties",
                ".npmrc", "credentials.json", "keystore.properties"}


class VerificationError(Exception):
    pass


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def fail(message: str) -> None:
    raise VerificationError(message)


def safe_member_name(name: str) -> tuple[str, ...]:
    if not name or "\\" in name or name.startswith("/") or ":" in name or "\x00" in name:
        fail("archive_path_rejected")
    if re.match(r"^[A-Za-z]:", name) or any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        fail("archive_path_rejected")
    if name.endswith("/"):
        name = name[:-1]
    parts = name.split("/")
    if not parts or any(part in ("", ".", "..") for part in parts):
        fail("archive_path_rejected")
    for part in parts:
        if part.endswith((".", " ")) or part.split(".", 1)[0].upper() in WINDOWS_DEVICES:
            fail("archive_windows_path_rejected")
    return tuple(parts)


def inspect_archive(archive: zipfile.ZipFile):
    infos = archive.infolist()
    if not infos or len(infos) > MAX_ENTRIES:
        fail("archive_entry_count_rejected")
    seen: set[str] = set()
    total = 0
    checked = []
    for info in infos:
        parts = safe_member_name(info.filename)
        key = unicodedata.normalize("NFC", "/".join(parts)).casefold()
        if key in seen:
            fail("archive_duplicate_path")
        seen.add(key)
        if any(part.casefold() in FORBIDDEN_DIRS for part in parts):
            fail("archive_generated_or_vcs_content_rejected")
        if any(part.casefold() in SECRET_NAMES or part.casefold().startswith(".env") or
               re.search(r"\.(?:bak|backup|old|orig)$", part, re.IGNORECASE)
               for part in parts):
            fail("archive_secret_file_rejected")
        if info.flag_bits & 0x1:
            fail("archive_encrypted_entry")
        if info.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
            fail("archive_compression_method_rejected")
        if info.file_size < 0 or info.compress_size < 0 or info.file_size > MAX_ENTRY_BYTES:
            fail("archive_entry_size_rejected")
        total += info.file_size
        if total > MAX_EXPANDED_BYTES:
            fail("archive_expanded_size_rejected")
        if info.file_size and (not info.compress_size or info.file_size / info.compress_size > MAX_RATIO):
            fail("archive_compression_ratio_rejected")
        mode = (info.external_attr >> 16) & 0xFFFF
        kind = stat.S_IFMT(mode)
        if kind not in (0, stat.S_IFREG, stat.S_IFDIR):
            fail("archive_special_file_rejected")
        if info.is_dir() and kind not in (0, stat.S_IFDIR):
            fail("archive_directory_type_rejected")
        if not info.is_dir() and kind == stat.S_IFDIR:
            fail("archive_file_type_rejected")
        checked.append((info, parts))
    files = {"/".join(parts).casefold() for info, parts in checked if not info.is_dir()}
    for _, parts in checked:
        parent = parts[:-1]
        while parent:
            if "/".join(parent).casefold() in files:
                fail("archive_path_collision")
            parent = parent[:-1]
    return checked


def safe_extract(archive: zipfile.ZipFile, members, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    if any(destination.iterdir()):
        fail("workspace_must_be_empty")
    root = destination.resolve()
    total_written = 0
    for info, parts in members:
        target = root.joinpath(*parts)
        if info.is_dir():
            target.mkdir(parents=True, exist_ok=True)
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        resolved_parent = target.parent.resolve()
        if resolved_parent != root and root not in resolved_parent.parents:
            fail("archive_extraction_escape")
        written = 0
        with archive.open(info, "r") as source, target.open("xb") as output:
            while True:
                chunk = source.read(1024 * 1024)
                if not chunk:
                    break
                written += len(chunk)
                total_written += len(chunk)
                if written > info.file_size or total_written > MAX_EXPANDED_BYTES:
                    fail("archive_actual_expansion_limit")
                output.write(chunk)
        if written != info.file_size:
            fail("archive_actual_size_mismatch")


def validate_website(root: Path) -> None:
    package_path = root / "package.json"
    app_path = root / "src" / "App.jsx"
    if not package_path.is_file() or not app_path.is_file():
        fail("website_required_files_missing")
    try:
        package = json.loads(package_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        fail("website_package_manifest_invalid")
    if not isinstance(package, dict) or not isinstance(package.get("scripts"), dict) or not package["scripts"].get("build"):
        fail("website_build_script_missing")
    lock_path = root / "package-lock.json"
    if not lock_path.is_file():
        fail("website_npm_lockfile_missing")
    try:
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        fail("website_npm_lockfile_invalid")
    if not isinstance(lock, dict) or lock.get("lockfileVersion") not in (2, 3):
        fail("website_npm_lockfile_version_unsupported")
    lock_root = lock.get("packages", {}).get("", {})
    for key in ("dependencies", "devDependencies"):
        if package.get(key, {}) != lock_root.get(key, {}):
            fail("website_npm_lockfile_manifest_mismatch")
    source_files = [p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in
                    {".js", ".jsx", ".ts", ".tsx", ".html"}]
    source_text = "\n".join(p.read_text(encoding="utf-8", errors="replace") for p in source_files)
    if any(column not in source_text for column in WEBSITE_COLUMNS):
        fail("website_import_template_columns_missing")


def validate_android_group(root: Path, external_gradle_distribution_sha256: str | None = None) -> None:
    gradle_settings = [root / "settings.gradle", root / "settings.gradle.kts"]
    app_gradle = [root / "app" / "build.gradle", root / "app" / "build.gradle.kts"]
    if not any(p.is_file() for p in gradle_settings) or not any(p.is_file() for p in app_gradle):
        fail("android_gradle_project_files_missing")
    wrapper_properties = root / "gradle" / "wrapper" / "gradle-wrapper.properties"
    wrapper_jar = root / "gradle" / "wrapper" / "gradle-wrapper.jar"
    wrapper_script = root / "gradlew"
    external_checksum = external_gradle_distribution_sha256.lower() if external_gradle_distribution_sha256 else None
    if external_checksum is not None and not re.fullmatch(r"[a-f0-9]{64}", external_checksum):
        fail("android_external_gradle_distribution_checksum_invalid")
    wrapper_present = wrapper_properties.is_file() or wrapper_jar.is_file() or wrapper_script.is_file()
    embedded_match = None
    if wrapper_present:
        if not wrapper_script.is_file() or not wrapper_properties.is_file() or not wrapper_jar.is_file():
            fail("android_gradle_wrapper_incomplete")
        wrapper_text = wrapper_properties.read_text(encoding="utf-8", errors="replace")
        if not re.search(r"distributionUrl=.*https\\?://services\\.gradle\\.org/distributions/gradle-[0-9]+(?:\\.[0-9]+){1,2}-(?:bin|all)\\.zip", wrapper_text):
            fail("android_gradle_distribution_not_pinned")
        embedded_match = re.search(r"(?m)^distributionSha256Sum=([a-fA-F0-9]{64})$", wrapper_text)
    if embedded_match and external_checksum and embedded_match.group(1).lower() != external_checksum:
        fail("android_gradle_distribution_checksum_conflict")
    if not embedded_match and external_checksum is None:
        fail("android_gradle_distribution_checksum_missing")
    gradle_text = "\n".join(p.read_text(encoding="utf-8", errors="replace")
                              for p in app_gradle if p.is_file())
    app_ids = re.findall(r"""\bapplicationId\s*(?:=\s*)?["']([^"']+)["']""", gradle_text)
    if not app_ids or any(value != "com.palapa.toserba.group" for value in app_ids):
        fail("android_group_application_id_mismatch")
    build_files = [p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in {".gradle", ".kts", ".toml"}]
    dependency_text = "\n".join(p.read_text(encoding="utf-8", errors="replace") for p in build_files)
    if re.search(r""":(?:latest\.release|latest\.integration|[0-9][^:\s]*\+|[^:\s]*-SNAPSHOT)(?:[\s"'])""", dependency_text, re.IGNORECASE):
        fail("android_dynamic_dependency_version_rejected")
    source_files = [p for p in root.rglob("*") if p.is_file() and p.suffix.lower() in
                    {".kt", ".java", ".xml", ".gradle", ".kts"}]
    source_text = "\n".join(p.read_text(encoding="utf-8", errors="replace") for p in source_files)
    if "com.aistudio.assetcare.tqnvx" in source_text or re.search(
        r"com\.palapa\.toserba(?!\.group)", source_text
    ):
        fail("android_legacy_package_reference_found")


def members_for_target(members, target: str):
    """Extract only the target subtree from the sanitized combined B2 source archive."""
    prefix = ("WEBSITE", "02_WORKING") if target == "website" else ("ANDROID", "04_PRODUCTION_WORK")
    known_roots = any(parts and parts[0].casefold() in {"website", "android"} for _, parts in members)
    if not known_roots:
        # Retain compatibility with already target-specific legacy source archives.
        return members
    selected = []
    folded_prefix = tuple(part.casefold() for part in prefix)
    for info, parts in members:
        folded_parts = tuple(part.casefold() for part in parts)
        if folded_parts[:len(folded_prefix)] != folded_prefix:
            continue
        relative = parts[len(prefix):]
        if not relative:
            if info.is_dir():
                continue
            fail("archive_target_root_file_rejected")
        selected.append((info, relative))
    if not selected:
        fail("archive_target_source_missing")
    return selected


def verify_bundle(archive_path: Path, manifest_path: Path, expected_source: str,
                  expected_manifest: str, workspace: Path | None = None,
                  gradle_distribution_sha256: str | None = None) -> dict:
    if not archive_path.is_file() or not manifest_path.is_file():
        fail("bundle_input_missing")
    archive_size = archive_path.stat().st_size
    manifest_size = manifest_path.stat().st_size
    if archive_size < 22 or archive_size > MAX_ARCHIVE_BYTES:
        fail("archive_size_rejected")
    if manifest_size < 2 or manifest_size > MAX_MANIFEST_BYTES:
        fail("manifest_size_rejected")
    source_sha = sha256_file(archive_path)
    manifest_sha = sha256_file(manifest_path)
    if not re.fullmatch(r"[a-f0-9]{64}", expected_source) or source_sha != expected_source:
        fail("source_sha256_mismatch")
    if not re.fullmatch(r"[a-f0-9]{64}", expected_manifest) or manifest_sha != expected_manifest:
        fail("manifest_sha256_mismatch")
    try:
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        fail("manifest_invalid_json")
    keys = {"manifest_version", "project_slug", "revision_id", "target", "archive_size", "source_sha256"}
    if not isinstance(manifest, dict) or set(manifest) != keys:
        fail("manifest_fields_rejected")
    if manifest["manifest_version"] != 1 or not isinstance(manifest["project_slug"], str) or not re.fullmatch(
        r"[a-z0-9][a-z0-9-]{0,62}", manifest["project_slug"]
    ):
        fail("manifest_project_identity_rejected")
    if not isinstance(manifest["revision_id"], str) or not re.fullmatch(
        r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}", manifest["revision_id"]
    ):
        fail("manifest_revision_identity_rejected")
    if manifest["target"] not in TARGETS or manifest["archive_size"] != archive_size or manifest["source_sha256"] != source_sha:
        fail("manifest_bundle_identity_mismatch")

    with zipfile.ZipFile(archive_path, "r") as archive:
        members = inspect_archive(archive)
        if archive.testzip() is not None:
            fail("archive_crc_validation_failed")
        target_members = members_for_target(members, manifest["target"])
        temporary = None
        destination = workspace
        if destination is None:
            temporary = tempfile.TemporaryDirectory(prefix="palapa-source-verify-")
            destination = Path(temporary.name) / "source"
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
        try:
            safe_extract(archive, target_members, destination)
            if manifest["target"] == "website":
                validate_website(destination)
            else:
                validate_android_group(destination, gradle_distribution_sha256)
        finally:
            if temporary is not None:
                temporary.cleanup()

    return {
        "ok": True,
        "project_slug": manifest["project_slug"],
        "revision_id": manifest["revision_id"],
        "target": manifest["target"],
        "archive_size": archive_size,
        "source_sha256": source_sha,
        "manifest_sha256": manifest_sha,
        "entry_count": len(target_members),
        "expanded_bytes": sum(info.file_size for info, _ in target_members),
        "expanded_bytes_limit": MAX_EXPANDED_BYTES,
        "verifier_version": "1.0.0",
        "report_status": "passed",
        **({"gradle_distribution_sha256": gradle_distribution_sha256.lower(),
            "gradle_distribution_checksum_source": "official_external_checksum"}
           if manifest["target"] == "android-group" and gradle_distribution_sha256 else {}),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--source-sha256", required=True)
    parser.add_argument("--manifest-sha256", required=True)
    parser.add_argument("--workspace", type=Path, help="Optional empty runner-temp directory for subsequent staging build.")
    parser.add_argument("--gradle-distribution-sha256", help="Trusted official Gradle distribution SHA-256 obtained independently from Gradle release checksums.")
    parser.add_argument("--report", type=Path, help="Write the JSON report to this path.")
    args = parser.parse_args()
    try:
        report = verify_bundle(args.archive, args.manifest, args.source_sha256,
                               args.manifest_sha256, args.workspace, args.gradle_distribution_sha256)
        exit_code = 0
    except (VerificationError, OSError, zipfile.BadZipFile, RuntimeError, ValueError) as error:
        report = {"ok": False, "report_status": "rejected", "reason": str(error) or "verification_failed",
                  "verifier_version": "1.0.0"}
        exit_code = 1
    rendered = json.dumps(report, sort_keys=True, separators=(",", ":"))
    print(rendered)
    if args.report:
        args.report.parent.mkdir(parents=True, exist_ok=True)
        args.report.write_text(rendered + "\n", encoding="utf-8")
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
