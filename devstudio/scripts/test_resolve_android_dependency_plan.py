import importlib.util
import unittest
import hashlib
import io
from unittest.mock import patch
from pathlib import Path

SCRIPT=Path(__file__).with_name('resolve_android_dependency_plan.py')
SPEC=importlib.util.spec_from_file_location('resolve_android_dependency_plan',SCRIPT)
MODULE=importlib.util.module_from_spec(SPEC); SPEC.loader.exec_module(MODULE)
gradle_build=MODULE.gradle_build
validate_plan=MODULE.validate_plan
parse_bom_pom=MODULE.parse_bom_pom
is_ignorable_gradle_cache_marker=MODULE.is_ignorable_gradle_cache_marker

class TrustedAndroidResolverTests(unittest.TestCase):
    def plan(self):
        return {
          "ok":True,
          "source_archive_sha256":"a"*64,
          "configuration_names":["implementation","testImplementation"],
          "dependency_declarations":[
            {"configuration":"implementation","group":"androidx.compose","name":"compose-bom","version":"2024.09.00","platform":True},
            {"configuration":"implementation","group":"androidx.compose.ui","name":"ui","version":None,"version_managed_by_bom":True,"bom_coordinate":"androidx.compose:compose-bom:2024.09.00"},
            {"configuration":"testImplementation","group":"junit","name":"junit","version":"4.13.2"}
          ],
          "plugin_aliases":[{"id":"com.android.application","version":"9.1.1"}],
          "direct_plugins":[{"id":"org.gradle.toolchains.foojay-resolver-convention","version":"1.0.0"}]
        }

    def test_validates_plan_and_deduplicates_plugin_markers(self):
        plugins=validate_plan(self.plan())
        self.assertEqual(plugins,[
          ("com.android.application","9.1.1"),
          ("org.gradle.toolchains.foojay-resolver-convention","1.0.0")
        ])

    def test_generates_only_trusted_synthetic_dependencies(self):
        plan=self.plan()
        plan["dependency_declarations"][1]["_trusted_resolved_version"]="1.7.8"
        build=gradle_build(plan,validate_plan(plan))
        self.assertIn('platform("androidx.compose:compose-bom:2024.09.00")',build)
        self.assertIn('"androidx.compose.ui:ui:1.7.8"',build)
        self.assertIn('"com.android.application:com.android.application.gradle.plugin:9.1.1"',build)
        self.assertIn('https://maven-central.storage-download.googleapis.com/maven2',build)
        self.assertIn('resolveTrustedPlan',build)
        self.assertIn('AndroidJvmKotlinPlatformCompatibilityRule',build)
        self.assertIn('details.consumerValue == "androidJvm" && (details.producerValue == "jvm" || details.producerValue == null)',build)
        self.assertIn('details.compatible()',build)
        self.assertIn('details.allVariants { variant ->',build)
        self.assertIn('variant.attributes { attribute(kotlinPlatformAttribute, "androidJvm") }',build)
        self.assertIn("google()",build)
        self.assertIn('"--info"',SCRIPT.read_text(encoding="utf-8"))
        self.assertIn('result.stdout[-24000:]',SCRIPT.read_text(encoding="utf-8"))
        self.assertEqual(build.count("https://maven-central.storage-download.googleapis.com/maven2"),1)
        self.assertIn('dependencies { components { withModule("com.google.guava:guava")',build)
        self.assertNotIn('components { all { details ->',build)
        self.assertNotIn("apply from:",build)


    def test_preserves_guava_metadata_source_and_classpath_repository_identity(self):
        build=gradle_build(self.plan(),validate_plan(self.plan()))
        self.assertIn("google(); maven { url = uri(\"https://maven-central.storage-download.googleapis.com/maven2\")",build)
        source=SCRIPT.read_text(encoding="utf-8")
        self.assertIn("repositories { google(); mavenCentral(); gradlePluginPortal() }",source)

    def test_buildscript_classpath_preflight_is_required_and_offline(self):
        source=SCRIPT.read_text(encoding="utf-8")
        self.assertIn("validate_buildscript_classpath_offline",source)
        self.assertIn("classpath 'com.android.tools.build:gradle:",source)
        self.assertIn("classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:",source)
        self.assertIn('"--offline", "--dependency-verification=strict"',source)
        self.assertIn('"trusted_buildscript_classpath_preflight_failed"',source)
        self.assertIn("rootProject.name = 'devstudio-buildscript-classpath-preflight'\\n",source)
        self.assertNotIn("preflight'\\\\n",source)

    def test_extracts_exact_versions_from_bom_pom(self):
        pom=b"""<project xmlns="http://maven.apache.org/POM/4.0.0"><dependencyManagement><dependencies><dependency><groupId>androidx.compose.ui</groupId><artifactId>ui-test-junit4</artifactId><version>1.7.8</version></dependency></dependencies></dependencyManagement></project>"""
        self.assertEqual(parse_bom_pom(pom),{("androidx.compose.ui","ui-test-junit4"):"1.7.8"})

    def test_resolves_bom_versions_before_synthetic_build(self):
        plan=self.plan()
        pom=b"""<project xmlns="http://maven.apache.org/POM/4.0.0"><dependencyManagement><dependencies><dependency><groupId>androidx.compose.ui</groupId><artifactId>ui</artifactId><version>1.7.8</version></dependency></dependencies></dependencyManagement></project>"""
        with patch.object(MODULE.urllib.request,"urlopen",return_value=io.BytesIO(pom)):
            hashes=MODULE.resolve_bom_versions(plan)
        self.assertEqual(plan["dependency_declarations"][1]["_trusted_resolved_version"],"1.7.8")
        self.assertEqual(hashes,{"androidx.compose:compose-bom:2024.09.00":hashlib.sha256(pom).hexdigest()})
        build=gradle_build(plan,validate_plan(plan))
        self.assertIn('"androidx.compose.ui:ui:1.7.8"',build)

    def test_rejects_unresolved_or_injected_dependency(self):
        plan=self.plan()
        plan["dependency_declarations"][1]["bom_coordinate"]="x:bad:1.0; throw new Error()"
        with self.assertRaisesRegex(ValueError,"dependency_plan_bom_binding_invalid"):
            validate_plan(plan)

    def test_rejects_dynamic_versions(self):
        plan=self.plan()
        plan["dependency_declarations"][2]["version"]="1.+"
        with self.assertRaisesRegex(ValueError,"dependency_plan_version_missing"):
            validate_plan(plan)


    def test_resolver_manifest_uses_valid_json_newline(self):
        source=SCRIPT.read_text(encoding="utf-8")
        self.assertIn('json.dumps(manifest,sort_keys=True,indent=2)+"\\n"',source)
        self.assertNotIn('json.dumps(manifest,sort_keys=True,indent=2)+"\\\\n"',source)


    def test_ignores_only_empty_root_gradle_gc_properties_marker(self):
        from pathlib import PurePosixPath
        self.assertTrue(is_ignorable_gradle_cache_marker(PurePosixPath("gc.properties"),0))
        self.assertFalse(is_ignorable_gradle_cache_marker(PurePosixPath("gc.properties"),1))
        self.assertFalse(is_ignorable_gradle_cache_marker(PurePosixPath("files-2.1/gc.properties"),0))
        self.assertFalse(is_ignorable_gradle_cache_marker(PurePosixPath("files-2.1/g:a:1.jar"),0))

    def test_resolver_preserves_bounded_gradle_dependency_cache(self):
        source=SCRIPT.read_text(encoding="utf-8")
        self.assertIn("MAX_CACHE_BYTES = 960 * 1024 * 1024",source)
        self.assertIn("MAX_CACHE_FILES = 50000",source)
        self.assertIn('cache_source=gradle_user_home/"caches"/"modules-2"',source)
        self.assertIn('cache_target=out/"gradle-home"/"caches"/"modules-2"',source)
        self.assertIn("trusted_dependency_cache_symlink_rejected",source)
        self.assertIn("trusted_dependency_cache_limits_exceeded",source)
        self.assertIn('"gradle_cache_file_count":cache_files',source)
        self.assertIn('"gradle_cache_bytes":cache_bytes',source)
if __name__=="__main__":
    unittest.main()
