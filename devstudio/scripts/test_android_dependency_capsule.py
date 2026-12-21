import hashlib, importlib.util, json, tempfile, unittest, zipfile
from pathlib import Path

SCRIPT = Path(__file__).with_name("verify_android_dependency_capsule.py")
SPEC = importlib.util.spec_from_file_location("verify_android_dependency_capsule", SCRIPT)
VERIFY = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(VERIFY)
CapsuleError = VERIFY.CapsuleError
verify = VERIFY.verify

class AndroidCapsuleTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.path=Path(self.tmp.name)/"capsule.zip"
        self.source="a"*64
        self.payload=b"pinned-gradle-artifact"
        self.lock_payload=b"source-lockfile-content"
        self.metadata_payload=b"<verification-metadata/>"
        self.gradle_payload=b"pinned-gradle-distribution"
        self.manifest={
            "format_version":1,"project_slug":"asettrack-android","revision_id":"rev-android-001",
            "target":"android-group","source_sha256":self.source,
            "gradle_distribution":{"url":"https://services.gradle.org/distributions/gradle-8.9-bin.zip","version":"8.9","sha256":hashlib.sha256(self.gradle_payload).hexdigest(),"path":"gradle-distribution/gradle-8.9-bin.zip","size":len(self.gradle_payload)},
            "android_gradle_plugin":"8.7.3","kotlin_plugin":"2.0.21",
            "lockfiles":[{"path":"source/gradle.lockfile","sha256":hashlib.sha256(self.lock_payload).hexdigest()}],
            "verification_metadata":{"path":"source/gradle/verification-metadata.xml","sha256":hashlib.sha256(self.metadata_payload).hexdigest()},
            "repositories":["https://repo.maven.apache.org/maven2/","https://dl.google.com/dl/android/maven2/"],
            "artifacts":[{"path":"gradle-home/caches/modules-2/files-2.1/example/lib/1.0/lib-1.0.jar",
                          "size":len(self.payload),"sha256":hashlib.sha256(self.payload).hexdigest(),
                          "repository":"repo.maven.apache.org"}],
            "total_artifact_bytes":len(self.payload)}
        self.write()
    def tearDown(self): self.tmp.cleanup()
    def write(self, manifest=None, payload=None, extra=None):
        data=self.payload if payload is None else payload
        m=self.manifest if manifest is None else manifest
        with zipfile.ZipFile(self.path,"w",zipfile.ZIP_DEFLATED) as z:
            z.writestr("capsule-manifest.json",json.dumps(m))
            z.writestr(m["gradle_distribution"]["path"],self.gradle_payload)
            z.writestr(m["artifacts"][0]["path"],data)
            z.writestr("source/gradle.lockfile",self.lock_payload)
            z.writestr("source/gradle/verification-metadata.xml",self.metadata_payload)
            if extra: z.writestr(extra,b"unexpected")
    def test_individual_artifact_limit_matches_aggregate_budget(self):
        VERIFY.validate_artifact_size(256 * 1024 * 1024)
        with self.assertRaisesRegex(CapsuleError,"capsule_artifact_size_rejected"):
            VERIFY.validate_artifact_size(960 * 1024 * 1024 + 1)
        with self.assertRaisesRegex(CapsuleError,"capsule_artifact_size_rejected"):
            VERIFY.validate_artifact_size(0)

    def test_valid_capsule_binds_exact_source_and_artifact(self):
        result=verify(str(self.path),self.source)
        self.assertTrue(result["ok"])
        self.assertEqual(result["artifact_count"],1)
        self.assertEqual(result["source_sha256"],self.source)
    def test_rejects_different_source_revision(self):
        with self.assertRaisesRegex(CapsuleError,"capsule_source_identity_mismatch"):
            verify(str(self.path),"e"*64)
    def test_rejects_artifact_tampering(self):
        self.write(payload=b"tampered")
        with self.assertRaisesRegex(CapsuleError,"capsule_artifact_digest_mismatch"):
            verify(str(self.path),self.source)
    def test_rejects_unlisted_archive_member(self):
        self.write(extra="gradle-home/caches/extra.bin")
        with self.assertRaisesRegex(CapsuleError,"capsule_archive_inventory_mismatch"):
            verify(str(self.path),self.source)
    def test_rejects_non_https_repository(self):
        m=json.loads(json.dumps(self.manifest)); m["repositories"]=["http://repo.example.test/"]
        self.write(manifest=m)
        with self.assertRaisesRegex(CapsuleError,"capsule_repository_policy_rejected"):
            verify(str(self.path),self.source)
    def test_rejects_path_traversal(self):
        m=json.loads(json.dumps(self.manifest)); m["artifacts"][0]["path"]="gradle-home/caches/../../evil.jar"
        self.write(manifest=m)
        with self.assertRaisesRegex(CapsuleError,"capsule_path_rejected"):
            verify(str(self.path),self.source)


    def test_rejects_tampered_source_lockfile(self):
        with zipfile.ZipFile(self.path,"w",zipfile.ZIP_DEFLATED) as z:
            z.writestr("capsule-manifest.json",json.dumps(self.manifest))
            z.writestr(self.manifest["gradle_distribution"]["path"],self.gradle_payload)
            z.writestr(self.manifest["artifacts"][0]["path"],self.payload)
            z.writestr("source/gradle.lockfile",b"tampered-lock")
            z.writestr("source/gradle/verification-metadata.xml",self.metadata_payload)
        with self.assertRaisesRegex(CapsuleError,"capsule_source_input_digest_mismatch"):
            verify(str(self.path),self.source)

    def test_rejects_missing_source_verification_metadata(self):
        with zipfile.ZipFile(self.path,"w",zipfile.ZIP_DEFLATED) as z:
            z.writestr("capsule-manifest.json",json.dumps(self.manifest))
            z.writestr(self.manifest["gradle_distribution"]["path"],self.gradle_payload)
            z.writestr(self.manifest["artifacts"][0]["path"],self.payload)
            z.writestr("source/gradle.lockfile",self.lock_payload)
        with self.assertRaisesRegex(CapsuleError,"capsule_source_input_digest_mismatch"):
            verify(str(self.path),self.source)


if __name__=="__main__": unittest.main()
