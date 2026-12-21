import hashlib, importlib.util, json, tempfile, unittest
from pathlib import Path

SCRIPT=Path(__file__).with_name("create_android_dependency_capsule.py")
SPEC=importlib.util.spec_from_file_location("create_android_dependency_capsule",SCRIPT)
GEN=importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(GEN)

class AndroidCapsuleGeneratorTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.root=Path(self.tmp.name)/"resolver"
        (self.root/"gradle").mkdir(parents=True)
        (self.root/"gradle-home"/"caches"/"modules-2"/"files-2.1"/"g"/"a"/"1").mkdir(parents=True)
        (self.root/"gradle.lockfile").write_text("g:a:1=compileClasspath\n")
        (self.root/"gradle"/"verification-metadata.xml").write_text("<verification-metadata/>")
        (self.root/"gradle-home"/"caches"/"modules-2"/"files-2.1"/"g"/"a"/"1"/"a-1.jar").write_bytes(b"verified-artifact")
        self.gradle_dist=Path(self.tmp.name)/"gradle-9.3.1-bin.zip"
        self.gradle_dist.write_bytes(b"verified-gradle-distribution")
        manifest={
          "schema":"palapa-devstudio.android-dependency-inputs.v1",
          "source_archive_sha256":"a"*64,
          "gradle_distribution_url":"https://services.gradle.org/distributions/gradle-9.3.1-bin.zip",
          "gradle_distribution_sha256":hashlib.sha256(self.gradle_dist.read_bytes()).hexdigest(),
          "plugin_markers":[
            {"id":"com.android.application","version":"9.1.1"},
            {"id":"org.jetbrains.kotlin.plugin.compose","version":"2.3.0"}],
          "source_gradle_scripts_executed":False,"trusted_synthetic_build_used":True}
        (self.root/"resolver-manifest.json").write_text(json.dumps(manifest))
        self.output=Path(self.tmp.name)/"capsule.zip"
    def tearDown(self): self.tmp.cleanup()
    def test_generates_capsule_accepted_by_verifier(self):
        result=GEN.build(str(self.root),"a"*64,"b2-revision-01","9.1.1","2.3.0",
                         ["https://dl.google.com/dl/android/maven2/","https://repo.maven.apache.org/maven2/"],
                         str(self.gradle_dist),str(self.output))
        self.assertTrue(result["ok"])
        verifier_path=SCRIPT.with_name("verify_android_dependency_capsule.py")
        spec=importlib.util.spec_from_file_location("verify_android_dependency_capsule",verifier_path)
        verifier=importlib.util.module_from_spec(spec); spec.loader.exec_module(verifier)
        checked=verifier.verify(str(self.output),"a"*64)
        self.assertTrue(checked["ok"])
        self.assertEqual(checked["revision_id"],"b2-revision-01")
    def test_rejects_resolver_source_mismatch(self):
        with self.assertRaisesRegex(ValueError,"resolver_source_binding_mismatch"):
            GEN.build(str(self.root),"c"*64,"b2-revision-01","9.1.1","2.3.0",
                      ["https://dl.google.com/dl/android/maven2/"],str(self.gradle_dist),str(self.output))
    def test_rejects_untrusted_resolver_flags(self):
        data=json.loads((self.root/"resolver-manifest.json").read_text())
        data["source_gradle_scripts_executed"]=True
        (self.root/"resolver-manifest.json").write_text(json.dumps(data))
        with self.assertRaisesRegex(ValueError,"resolver_trust_assertions_missing"):
            GEN.build(str(self.root),"a"*64,"b2-revision-01","9.1.1","2.3.0",
                      ["https://dl.google.com/dl/android/maven2/"],str(self.gradle_dist),str(self.output))

if __name__=="__main__": unittest.main()
