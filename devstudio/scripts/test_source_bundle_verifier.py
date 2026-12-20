import hashlib
import importlib.util
import json
import tempfile
import unittest
import zipfile
from pathlib import Path

SCRIPT = Path(__file__).with_name("verify_source_bundle.py")
SPEC = importlib.util.spec_from_file_location("verify_source_bundle", SCRIPT)
VERIFY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFY)

COLUMNS = (
    "Nama Aset", "Kode Aset", "Kategori", "Lantai", "Area / Ruangan",
    "Merek/Tipe", "Kondisi", "Interval Hari", "Catatan",
)


def make_website_zip(path: Path, extra=None, compression=zipfile.ZIP_STORED):
    with zipfile.ZipFile(path, "w", compression=compression) as archive:
        package = {"scripts": {"build": "vite build"}}
        archive.writestr("package.json", json.dumps(package))
        archive.writestr("package-lock.json", json.dumps({
            "name": "asettrack", "lockfileVersion": 3, "packages": {"": {}}
        }))
        archive.writestr("src/App.jsx", "\n".join(COLUMNS))
        for name, value in (extra or {}).items():
            info = value if isinstance(value, zipfile.ZipInfo) else name
            if isinstance(value, zipfile.ZipInfo):
                archive.writestr(value, "synthetic")
            else:
                archive.writestr(info, value)


def write_manifest(archive_path: Path, manifest_path: Path, target="website"):
    source_sha = hashlib.sha256(archive_path.read_bytes()).hexdigest()
    manifest = {
        "manifest_version": 1,
        "project_slug": "asettrack",
        "revision_id": "synthetic-revision-001",
        "target": target,
        "archive_size": archive_path.stat().st_size,
        "source_sha256": source_sha,
    }
    raw = json.dumps(manifest, separators=(",", ":")).encode()
    manifest_path.write_bytes(raw)
    return source_sha, hashlib.sha256(raw).hexdigest()


class SourceBundleVerifierTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.archive = self.root / "source.zip"
        self.manifest = self.root / "manifest.json"

    def tearDown(self):
        self.temp.cleanup()

    def verify(self, workspace=None, gradle_distribution_sha256=None):
        source_sha, manifest_sha = write_manifest(self.archive, self.manifest)
        return VERIFY.verify_bundle(self.archive, self.manifest, source_sha, manifest_sha, workspace,
                                    gradle_distribution_sha256)

    def test_valid_website_bundle_verifies_and_extracts_only_to_empty_workspace(self):
        make_website_zip(self.archive)
        workspace = self.root / "runner-temp" / "source"
        report = self.verify(workspace)
        self.assertTrue(report["ok"])
        self.assertEqual(report["target"], "website")
        self.assertEqual(report["expanded_bytes"], sum(len(v.encode()) for v in (
            json.dumps({"scripts": {"build": "vite build"}}),
            json.dumps({"name": "asettrack", "lockfileVersion": 3, "packages": {"": {}}}),
            "\n".join(COLUMNS)
        )))
        self.assertTrue((workspace / "src" / "App.jsx").is_file())
        self.assertFalse((self.root / "source" / "src" / "App.jsx").exists())

    def test_manifest_digest_mismatch_is_rejected(self):
        make_website_zip(self.archive)
        source_sha, manifest_sha = write_manifest(self.archive, self.manifest)
        with self.assertRaisesRegex(VERIFY.VerificationError, "manifest_sha256_mismatch"):
            VERIFY.verify_bundle(self.archive, self.manifest, source_sha, "0" * 64)

    def test_path_traversal_is_rejected_before_extraction(self):
        make_website_zip(self.archive, {"../escape.txt": "no"})
        with self.assertRaisesRegex(VERIFY.VerificationError, "archive_path_rejected"):
            self.verify()
        self.assertFalse((self.root.parent / "escape.txt").exists())

    def test_windows_paths_and_reserved_names_are_rejected(self):
        for name in ("C:/escape.txt", "folder\\escape.txt", "CON.txt", "folder/trailing."):
            with self.subTest(name=name):
                make_website_zip(self.archive, {name: "no"})
                with self.assertRaises(VERIFY.VerificationError):
                    self.verify()

    def test_casefold_duplicate_and_file_directory_collision_are_rejected(self):
        make_website_zip(self.archive, {"SRC/app.jsx": "duplicate"})
        with self.assertRaisesRegex(VERIFY.VerificationError, "archive_duplicate_path"):
            self.verify()
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("package.json", "{}")
            archive.writestr("src", "file")
            archive.writestr("src/App.jsx", "child")
        with self.assertRaisesRegex(VERIFY.VerificationError, "archive_path_collision"):
            self.verify()

    def test_symlink_and_secret_files_are_rejected(self):
        link = zipfile.ZipInfo("src/link")
        link.create_system = 3
        link.external_attr = (0o120777 << 16)
        make_website_zip(self.archive, {"link": link})
        with self.assertRaisesRegex(VERIFY.VerificationError, "archive_special_file_rejected"):
            self.verify()
        make_website_zip(self.archive, {".env.production": "secret"})
        with self.assertRaisesRegex(VERIFY.VerificationError, "archive_secret_file_rejected"):
            self.verify()

    def test_decompression_bomb_ratio_is_rejected(self):
        with zipfile.ZipFile(self.archive, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("large.txt", "A" * 10000)
        with self.assertRaisesRegex(VERIFY.VerificationError, "archive_compression_ratio_rejected"):
            self.verify()

    def test_bad_crc_is_rejected(self):
        make_website_zip(self.archive)
        raw = bytearray(self.archive.read_bytes())
        raw[40] ^= 0x01
        self.archive.write_bytes(raw)
        with self.assertRaises(VERIFY.VerificationError):
            self.verify()

    def test_workspace_must_be_empty(self):
        make_website_zip(self.archive)
        workspace = self.root / "occupied"
        workspace.mkdir()
        (workspace / "keep.txt").write_text("keep")
        with self.assertRaisesRegex(VERIFY.VerificationError, "workspace_must_be_empty"):
            self.verify(workspace)
        self.assertEqual((workspace / "keep.txt").read_text(), "keep")


    def test_android_group_bundle_requires_exact_application_id_and_pinned_wrapper(self):
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("settings.gradle.kts", "rootProject.name = \"AsetTrack\"")
            archive.writestr("app/build.gradle.kts", 'android { defaultConfig { applicationId = "com.palapa.toserba.group" } }')
            archive.writestr("gradlew", "#!/bin/sh\nexit 0\n")
            archive.writestr("gradle/wrapper/gradle-wrapper.jar", b"synthetic wrapper placeholder")
            archive.writestr("gradle/wrapper/gradle-wrapper.properties",
                "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.3.1-bin.zip\n" +
                "distributionSha256Sum=" + "a" * 64 + "\n")
        source_sha, manifest_sha = write_manifest(self.archive, self.manifest, target="android-group")
        report = VERIFY.verify_bundle(self.archive, self.manifest, source_sha, manifest_sha)
        self.assertTrue(report["ok"])
        self.assertEqual(report["target"], "android-group")

    def test_android_group_rejects_legacy_package_and_dynamic_dependency(self):
        for gradle in (
            'android { defaultConfig { applicationId = "com.palapa.toserba" } }',
            'android { defaultConfig { applicationId = "com.palapa.toserba.group" } }\ndependencies { implementation("x:y:1.0+") }',
        ):
            with self.subTest(gradle=gradle):
                with zipfile.ZipFile(self.archive, "w") as archive:
                    archive.writestr("settings.gradle.kts", "rootProject.name = \"AsetTrack\"")
                    archive.writestr("app/build.gradle.kts", gradle)
                    archive.writestr("gradlew", "#!/bin/sh\nexit 0\n")
                    archive.writestr("gradle/wrapper/gradle-wrapper.jar", b"synthetic")
                    archive.writestr("gradle/wrapper/gradle-wrapper.properties",
                        "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.3.1-bin.zip\n" +
                        "distributionSha256Sum=" + "a" * 64 + "\n")
                source_sha, manifest_sha = write_manifest(self.archive, self.manifest, target="android-group")
                with self.assertRaises(VERIFY.VerificationError):
                    VERIFY.verify_bundle(self.archive, self.manifest, source_sha, manifest_sha)


    def test_website_rejects_lockfile_manifest_mismatch(self):
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("package.json", json.dumps({
                "scripts": {"build": "vite build"}, "dependencies": {"react": "^18.0.0"}
            }))
            archive.writestr("package-lock.json", json.dumps({
                "name": "asettrack", "lockfileVersion": 3, "packages": {"": {"dependencies": {}}}
            }))
            archive.writestr("src/App.jsx", "\n".join(COLUMNS))
        with self.assertRaisesRegex(VERIFY.VerificationError, "website_npm_lockfile_manifest_mismatch"):
            self.verify()

    def test_android_group_accepts_official_external_checksum_without_mutating_archive(self):
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("settings.gradle.kts", "rootProject.name = \"AsetTrack\"")
            archive.writestr("app/build.gradle.kts", 'android { defaultConfig { applicationId = "com.palapa.toserba.group" } }')
            archive.writestr("gradlew", "#!/bin/sh\nexit 0\n")
            archive.writestr("gradle/wrapper/gradle-wrapper.jar", b"synthetic")
            archive.writestr("gradle/wrapper/gradle-wrapper.properties",
                "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.3.1-bin.zip\n")
        original = self.archive.read_bytes()
        checksum = "b266d5ff6b90eada6dc3b20cb090e3731302e553a27c5d3e4df1f0d76beaff06"
        source_sha, manifest_sha = write_manifest(self.archive, self.manifest, target="android-group")
        report = VERIFY.verify_bundle(self.archive, self.manifest, source_sha, manifest_sha,
                                       gradle_distribution_sha256=checksum)
        self.assertTrue(report["ok"])
        self.assertEqual(self.archive.read_bytes(), original)

    def test_android_group_rejects_invalid_external_checksum(self):
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("settings.gradle.kts", "rootProject.name = \"AsetTrack\"")
            archive.writestr("app/build.gradle.kts", 'android { defaultConfig { applicationId = "com.palapa.toserba.group" } }')
            archive.writestr("gradlew", "#!/bin/sh\nexit 0\n")
            archive.writestr("gradle/wrapper/gradle-wrapper.jar", b"synthetic")
            archive.writestr("gradle/wrapper/gradle-wrapper.properties",
                "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.3.1-bin.zip\n")
        source_sha, manifest_sha = write_manifest(self.archive, self.manifest, target="android-group")
        with self.assertRaisesRegex(VERIFY.VerificationError, "android_external_gradle_distribution_checksum_invalid"):
            VERIFY.verify_bundle(self.archive, self.manifest, source_sha, manifest_sha,
                                 gradle_distribution_sha256="not-a-checksum")

    def test_website_requires_all_nine_import_columns(self):
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("package.json", json.dumps({"scripts": {"build": "vite build"}}))
            archive.writestr("package-lock.json", json.dumps({
                "name": "asettrack", "lockfileVersion": 3, "packages": {"": {}}
            }))
            archive.writestr("src/App.jsx", "Nama Aset;Kode Aset")
        with self.assertRaisesRegex(VERIFY.VerificationError, "website_import_template_columns_missing"):
            self.verify()


    def test_combined_b2_bundle_extracts_only_selected_target_subtree(self):
        with zipfile.ZipFile(self.archive, "w") as archive:
            archive.writestr("WEBSITE/02_WORKING/package.json", json.dumps({"scripts": {"build": "vite build"}}))
            archive.writestr("WEBSITE/02_WORKING/package-lock.json", json.dumps({
                "name": "asettrack", "lockfileVersion": 3, "packages": {"": {}}
            }))
            archive.writestr("WEBSITE/02_WORKING/src/App.jsx", "\n".join(COLUMNS))
            archive.writestr("ANDROID/04_PRODUCTION_WORK/settings.gradle.kts", 'rootProject.name = "AsetTrack"')
            archive.writestr("ANDROID/04_PRODUCTION_WORK/app/build.gradle.kts",
                'android { defaultConfig { applicationId = "com.palapa.toserba.group" } }')
            archive.writestr("ANDROID/04_PRODUCTION_WORK/gradlew", "#!/bin/sh\nexit 0\n")
            archive.writestr("ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.jar", b"synthetic")
            archive.writestr("ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.properties",
                "distributionUrl=https\\://services.gradle.org/distributions/gradle-9.3.1-bin.zip\n" +
                "distributionSha256Sum=" + "a" * 64 + "\n")

        website_workspace = self.root / "website-workspace"
        source_sha, manifest_sha = write_manifest(self.archive, self.manifest, target="website")
        website_report = VERIFY.verify_bundle(self.archive, self.manifest, source_sha, manifest_sha, website_workspace)
        self.assertTrue(website_report["ok"])
        self.assertTrue((website_workspace / "src" / "App.jsx").is_file())
        self.assertFalse((website_workspace / "settings.gradle.kts").exists())
        self.assertEqual(website_report["entry_count"], 3)

        android_workspace = self.root / "android-workspace"
        source_sha, manifest_sha = write_manifest(self.archive, self.manifest, target="android-group")
        android_report = VERIFY.verify_bundle(self.archive, self.manifest, source_sha, manifest_sha, android_workspace)
        self.assertTrue(android_report["ok"])
        self.assertTrue((android_workspace / "settings.gradle.kts").is_file())
        self.assertFalse((android_workspace / "package.json").exists())
        self.assertEqual(android_report["entry_count"], 5)



if __name__ == "__main__":
    unittest.main()
