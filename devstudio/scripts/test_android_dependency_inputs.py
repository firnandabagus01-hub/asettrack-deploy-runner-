import hashlib, importlib.util, tempfile, unittest, zipfile
from pathlib import Path

SCRIPT=Path(__file__).with_name("inspect_android_dependency_inputs.py")
SPEC=importlib.util.spec_from_file_location("inspect_android_dependency_inputs",SCRIPT)
MODULE=importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(MODULE)

class AndroidDependencyPreflightTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.archive=Path(self.tmp.name)/"source.zip"
        self.write(complete=True)
    def tearDown(self): self.tmp.cleanup()
    def write(self,complete):
        wrapper=("distributionUrl=https\\://services.gradle.org/distributions/gradle-8.9-bin.zip\\n"
                 "distributionSha256Sum="+"a"*64+"\\n")
        with zipfile.ZipFile(self.archive,"w",zipfile.ZIP_DEFLATED) as z:
            z.writestr("ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.properties",wrapper)
            z.writestr("ANDROID/04_PRODUCTION_WORK/app/build.gradle",
                'plugins { id "com.android.application" version "8.7.3"; id "org.jetbrains.kotlin.android" version "2.0.21" }')
            if complete:
                z.writestr("ANDROID/04_PRODUCTION_WORK/gradle.lockfile","group:artifact:1.0=compileClasspath")
                z.writestr("ANDROID/04_PRODUCTION_WORK/gradle/verification-metadata.xml","<verification-metadata/>")
    def test_complete_inputs_are_detected_but_not_claimed_as_capsule(self):
        result=MODULE.inspect(self.archive)
        self.assertTrue(result["ok"])
        self.assertEqual(result["status"],"inputs_present_capsule_generation_still_required")
        self.assertFalse(result["executed_project_code"])
        self.assertEqual(result["gradle_version"],"8.9")
    def test_missing_lock_and_verification_metadata_blocks(self):
        self.write(complete=False)
        result=MODULE.inspect(self.archive)
        self.assertFalse(result["ok"])
        self.assertIn("dependency_lockfiles",result["missing_requirements"])
        self.assertIn("gradle_verification_metadata",result["missing_requirements"])
    def test_rejects_untrusted_gradle_distribution_url(self):
        self.write(complete=True)
        with zipfile.ZipFile(self.archive,"a") as z:
            z.writestr("ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.properties",
                "distributionUrl=http://evil.test/gradle.zip")
        with self.assertRaisesRegex(ValueError,"android_source_duplicate_path"):
            MODULE.inspect(self.archive)

if __name__=="__main__": unittest.main()
