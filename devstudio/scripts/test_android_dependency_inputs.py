import importlib.util, tempfile, unittest, zipfile
from pathlib import Path

SCRIPT=Path(__file__).with_name("inspect_android_dependency_inputs.py")
SPEC=importlib.util.spec_from_file_location("inspect_android_dependency_inputs",SCRIPT)
MODULE=importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(MODULE)

class AndroidDependencyPreflightTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.archive=Path(self.tmp.name)/"source.zip"
        self.write()
    def tearDown(self): self.tmp.cleanup()
    def write(self, url="https://services.gradle.org/distributions/gradle-8.9-bin.zip", complete=True, checksum=True):
        wrapper="distributionUrl="+url.replace(":","\\:")+"\n"+("distributionSha256Sum="+"a"*64+"\n" if checksum else "")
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
        self.assertIn("com.android.application", [x["id"] for x in result["plugin_declarations"]])
        self.assertTrue(result["build_files"])
    def test_missing_lock_and_verification_metadata_blocks(self):
        self.write(complete=False)
        result=MODULE.inspect(self.archive)
        self.assertFalse(result["ok"])
        self.assertIn("dependency_lockfiles",result["missing_requirements"])
        self.assertIn("gradle_verification_metadata",result["missing_requirements"])
    def test_official_external_checksum_only_resolves_wrapper_checksum_requirement(self):
        self.write(complete=False,checksum=False)
        checksum="b266d5ff6b90eada6dc3b20cb090e3731302e553a27c5d3e4df1f0d76beaff06"
        result=MODULE.inspect(self.archive,checksum)
        self.assertNotIn("gradle_distribution_sha256",result["missing_requirements"])
        self.assertEqual(result["gradle_distribution_sha256"],checksum)
        self.assertEqual(result["gradle_distribution_checksum_source"],"official_external_checksum")
        self.assertIn("dependency_lockfiles",result["missing_requirements"])
        self.assertIn("gradle_verification_metadata",result["missing_requirements"])

    def test_rejects_untrusted_gradle_distribution_url(self):
        self.write(url="http://evil.test/gradle.zip")
        with self.assertRaisesRegex(ValueError,"android_gradle_distribution_url_unpinned_or_rejected"):
            MODULE.inspect(self.archive)

if __name__=="__main__": unittest.main()
