import importlib.util, tempfile, unittest, zipfile
from pathlib import Path

SCRIPT=Path(__file__).with_name("extract_android_dependency_plan.py")
SPEC=importlib.util.spec_from_file_location("extract_android_dependency_plan",SCRIPT)
MODULE=importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(MODULE)

class AndroidDependencyPlanTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.archive=Path(self.tmp.name)/"source.zip"
        self.write()
    def tearDown(self): self.tmp.cleanup()
    def write(self,version="1.2.3",extra=""):
        catalog='''[versions]
core = "1.2.3"
kotlin = "2.2.10"
[plugins]
android-application = { id = "com.android.application", version.ref = "kotlin" }
[libraries]
androidx-core-ktx = { group = "androidx.core", name = "core-ktx", version.ref = "core" }
firebase-bom = { group = "com.google.firebase", name = "firebase-bom", version = "34.17.0" }
firebase-auth = { group = "com.google.firebase", name = "firebase-auth" }
compose-bom = { group = "androidx.compose", name = "compose-bom", version = "2024.09.00" }
compose-ui = { group = "androidx.compose.ui", name = "ui" }
'''
        build='''plugins {
    alias(libs.plugins.android.application)
}
dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(platform(libs.firebase.bom))
    implementation(libs.firebase.auth)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    testImplementation("junit:junit:4.13.2")
}
'''+extra
        with zipfile.ZipFile(self.archive,"w",zipfile.ZIP_DEFLATED) as z:
            z.writestr("ANDROID/04_PRODUCTION_WORK/gradle/libs.versions.toml",catalog.replace("1.2.3",version))
            z.writestr("ANDROID/04_PRODUCTION_WORK/app/build.gradle.kts",build)
            z.writestr("ANDROID/04_PRODUCTION_WORK/settings.gradle.kts",'pluginManagement {}\nplugins { id("org.gradle.toolchains.foojay-resolver-convention") version "1.0.0" }')
    def test_extracts_aliases_configs_and_bom_platform_without_execution(self):
        result=MODULE.inspect_archive(self.archive)
        self.assertTrue(result["ok"])
        self.assertFalse(result["executed_project_code"])
        self.assertEqual(result["configuration_names"],["implementation","testImplementation"])
        self.assertEqual(len(result["plugin_aliases"]),1)
        self.assertEqual(result["direct_plugins"][0]["id"],"org.gradle.toolchains.foojay-resolver-convention")
        aliases={x.get("alias") for x in result["dependency_declarations"] if x.get("alias") is not None}
        self.assertEqual(aliases,{"androidx-core-ktx","firebase-bom","firebase-auth","compose-bom","compose-ui"})
        bom=next(x for x in result["dependency_declarations"] if x.get("alias")=="firebase-bom")
        self.assertTrue(bom["platform"])
        literal=next(x for x in result["dependency_declarations"] if x.get("coordinate")=="junit:junit:4.13.2")
        self.assertEqual(literal["configuration"],"testImplementation")
        compose=next(x for x in result["dependency_declarations"] if x.get("alias")=="compose-ui")
        self.assertTrue(compose["version_managed_by_bom"])
        self.assertEqual(compose["bom_alias"],"compose-bom")
        self.assertEqual(result["unresolved_dependencies"],[])
    def test_rejects_unknown_alias(self):
        self.write(extra="\nimplementation(libs.not.present)\n")
        with self.assertRaisesRegex(ValueError,"dependency_plan_unknown_catalog_alias"):
            MODULE.inspect_archive(self.archive)
    def test_rejects_dynamic_version(self):
        self.write(version="1.+")
        with self.assertRaisesRegex(ValueError,"dependency_plan_dynamic_version_rejected"):
            MODULE.inspect_archive(self.archive)

if __name__=="__main__": unittest.main()
