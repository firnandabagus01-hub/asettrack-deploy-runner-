#!/usr/bin/env python3
"""Resolve a trusted synthetic Android dependency plan without running project Gradle code."""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

COORD = re.compile(r"^[A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[A-Za-z0-9_.+_-]+$")
PLUGIN = re.compile(r"^[A-Za-z0-9_.-]+$")
CONFIG = re.compile(r"^[A-Za-z][A-Za-z0-9]*$")
MAX_PLAN = 2 * 1024 * 1024
MAX_DIST = 250 * 1024 * 1024
MAX_CACHE_BYTES = 960 * 1024 * 1024
MAX_CACHE_FILES = 50000

def is_ignorable_gradle_cache_marker(relative, size):
    """Recognize only Gradle modules-2 root gc.properties when it is empty."""
    return relative.as_posix() == "gc.properties" and size == 0

def sha256(path):
    digest=hashlib.sha256()
    with open(path,"rb") as stream:
        for block in iter(lambda:stream.read(1024*1024),b""):
            digest.update(block)
    return digest.hexdigest()

def safe_version(value):
    return (isinstance(value,str) and bool(re.fullmatch(r"[A-Za-z0-9_.-]+",value))
            and not value.startswith("latest.") and value.lower() not in ("latest","release","integration"))

def validate_plan(plan):
    if not isinstance(plan,dict) or plan.get("ok") is not True:
        raise ValueError("dependency_plan_not_ready")
    source_sha=plan.get("source_archive_sha256","")
    if not re.fullmatch(r"[a-f0-9]{64}",source_sha):
        raise ValueError("dependency_plan_source_sha_invalid")
    configs=plan.get("configuration_names")
    if not isinstance(configs,list) or not configs or len(configs)>40:
        raise ValueError("dependency_plan_configurations_invalid")
    for name in configs:
        if not isinstance(name,str) or not CONFIG.fullmatch(name):
            raise ValueError("dependency_plan_configuration_rejected")
    declarations=plan.get("dependency_declarations")
    if not isinstance(declarations,list) or not declarations or len(declarations)>1000:
        raise ValueError("dependency_plan_declarations_invalid")
    for item in declarations:
        if not isinstance(item,dict) or item.get("configuration") not in configs:
            raise ValueError("dependency_plan_declaration_invalid")
        group,name,version=item.get("group"),item.get("name"),item.get("version")
        if not isinstance(group,str) or not re.fullmatch(r"[A-Za-z0-9_.-]+",group):
            raise ValueError("dependency_plan_group_rejected")
        if not isinstance(name,str) or not re.fullmatch(r"[A-Za-z0-9_.-]+",name):
            raise ValueError("dependency_plan_name_rejected")
        if item.get("platform") is True:
            if not safe_version(version):
                raise ValueError("dependency_plan_bom_version_missing")
        elif item.get("version_managed_by_bom") is True:
            if not isinstance(item.get("bom_coordinate"),str) or not COORD.fullmatch(item["bom_coordinate"]):
                raise ValueError("dependency_plan_bom_binding_invalid")
        elif not safe_version(version):
            raise ValueError("dependency_plan_version_missing")
    plugins=[]
    for item in plan.get("plugin_aliases",[])+plan.get("direct_plugins",[]):
        plugin_id,version=item.get("id"),item.get("version")
        if not isinstance(plugin_id,str) or not PLUGIN.fullmatch(plugin_id):
            raise ValueError("dependency_plan_plugin_id_rejected")
        if not safe_version(version):
            raise ValueError("dependency_plan_plugin_version_rejected")
        plugins.append((plugin_id,version))
    if not plugins:
        raise ValueError("dependency_plan_plugins_missing")
    return sorted(set(plugins))

def parse_bom_pom(raw):
    root=ET.fromstring(raw)
    ns={"m":"http://maven.apache.org/POM/4.0.0"}
    versions={}
    for dep in root.findall("./m:dependencyManagement/m:dependencies/m:dependency",ns):
        group=dep.findtext("m:groupId",default="",namespaces=ns)
        name=dep.findtext("m:artifactId",default="",namespaces=ns)
        version=dep.findtext("m:version",default="",namespaces=ns)
        if group and name and safe_version(version):
            versions[(group,name)]=version
    return versions

def resolve_bom_versions(plan):
    boms={}
    for item in plan["dependency_declarations"]:
        if item.get("platform") is True:
            coordinate=f'{item["group"]}:{item["name"]}:{item["version"]}'
            group,name,version=coordinate.split(":")
            path="/".join(group.split("."))
            url=f"https://dl.google.com/dl/android/maven2/{path}/{name}/{version}/{name}-{version}.pom"
            request=urllib.request.Request(url,headers={"User-Agent":"PALAPA-DevStudio-Trusted-Resolver/1"})
            with urllib.request.urlopen(request,timeout=30) as response:
                raw=response.read(4*1024*1024+1)
            if len(raw)>4*1024*1024:
                raise ValueError("trusted_bom_pom_too_large")
            boms[coordinate]={"versions":parse_bom_pom(raw),"sha256":hashlib.sha256(raw).hexdigest()}
    for item in plan["dependency_declarations"]:
        if item.get("version_managed_by_bom") is not True:
            continue
        bom=boms.get(item.get("bom_coordinate"))
        if not bom:
            raise ValueError("trusted_bom_not_found")
        version=bom["versions"].get((item["group"],item["name"]))
        if not version:
            raise ValueError("trusted_bom_does_not_manage_declared_dependency")
        item["_trusted_resolved_version"]=version
    return {key:value["sha256"] for key,value in sorted(boms.items())}

def gradle_build(plan,plugins):
    configs=plan["configuration_names"]
    lines=[
      # Synthetic Android consumer compatibility: Android Gradle Plugin normally
      # treats Kotlin JVM metadata as consumable on Android. The trusted resolver
      # has no source AGP plugin, so reproduce only this narrow attribute rule.
      'class AndroidJvmKotlinPlatformCompatibilityRule implements org.gradle.api.attributes.AttributeCompatibilityRule<String> {',
      '  void execute(org.gradle.api.attributes.CompatibilityCheckDetails<String> details) {',
      '    if (details.consumerValue == "androidJvm" && (details.producerValue == "jvm" || details.producerValue == null)) details.compatible()',
      '  }',
      '}',
      'repositories { google(); maven { url = uri("https://maven-central.storage-download.googleapis.com/maven2"); metadataSources { mavenPom(); artifact(); ignoreGradleMetadataRedirection() } }; maven { url = uri("https://plugins.gradle.org/m2") } }',
      'def kotlinPlatformAttribute = org.gradle.api.attributes.Attribute.of("org.jetbrains.kotlin.platform.type", String)',
      'dependencies.attributesSchema.attribute(kotlinPlatformAttribute).compatibilityRules.add(AndroidJvmKotlinPlatformCompatibilityRule)',
      # Guava's Android-suffixed release omits the Kotlin platform attribute
      # in Gradle module metadata. Force this one module through Maven POM metadata.
      'dependencies { components { withModule("com.google.guava:guava") { details -> details.allVariants { variant ->',
      '  variant.attributes { attribute(kotlinPlatformAttribute, "androidJvm") }',
      '} } } }',
      "dependencyLocking { lockAllConfigurations() }",
      "configurations {"
    ]
    for cfg in configs:
        if cfg == "classpath":
            lines.append(f'  {cfg} {{ canBeResolved = true; canBeConsumed = false }}')
        else:
            # These configurations represent Android project variants. Without
            # the Kotlin platform attribute, Gradle treats Android and desktop
            # Compose transitives (for example Skiko) as equally compatible.
            lines.append(
                f'  {cfg} {{ canBeResolved = true; canBeConsumed = false; '
                'attributes.attribute(org.gradle.api.attributes.Attribute.of("org.jetbrains.kotlin.platform.type", String), "androidJvm") }'
            )
    lines += ["  pluginClasspath { canBeResolved = true; canBeConsumed = false }","}","dependencies {"]
    # Carry every declared platform into each configuration. This models the
    # Android variant inheritance needed by test/debug configurations without
    # loading the source Android Gradle Plugin or source build scripts.
    boms={}
    for item in plan["dependency_declarations"]:
        if item.get("platform"):
            boms[(item["group"],item["name"],item["version"])]=True
    for cfg in configs:
        for group,name,version in sorted(boms):
            lines.append(f'  add("{cfg}", platform("{group}:{name}:{version}"))')
    for item in plan["dependency_declarations"]:
        cfg=item["configuration"]
        if item.get("platform"):
            continue
        version=item.get("_trusted_resolved_version") or item.get("version")
        if version:
            coordinate=f'{item["group"]}:{item["name"]}:{version}'
            lines.append(f'  add("{cfg}", "{coordinate}")')
        else:
            coordinate=f'{item["group"]}:{item["name"]}'
            lines.append(f'  add("{cfg}", "{coordinate}")')
    for plugin_id,version in plugins:
        lines.append(f'  add("pluginClasspath", "{plugin_id}:{plugin_id}.gradle.plugin:{version}")')
    lines += [
      "}",
      "tasks.register('resolveTrustedPlan') {",
      "  doLast {",
      "    configurations.findAll { it.canBeResolved }.each { cfg ->",
      "      println('TRUSTED_RESOLVED_CONFIGURATION=' + cfg.name)",
      "      cfg.incoming.artifactView { lenient(false) }.artifacts.artifacts.each { artifact ->",
      "        println('TRUSTED_RESOLVED_ARTIFACT=' + artifact.id.componentIdentifier.displayName)",
      "      }",
      "    }",
      "  }",
      "}"
    ]
    return "\n".join(lines)+"\n"

def validate_plugin_dsl_offline(gradle_home, gradle_user_home, project, plugins):
    """Resolve the exact Gradle plugins DSL online, then prove it works offline.

    The synthetic dependency configurations above do not exercise Gradle's
    pluginManagement marker resolution. This second pass does, without applying
    project plugins or evaluating any source-controlled Gradle scripts.
    """
    settings = (
        "pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }\n"
        "rootProject.name = 'devstudio-plugin-dsl-preflight'\n"
    )
    build = ["plugins {"]
    for plugin_id, version in plugins:
        build.append(f"  id '{plugin_id}' version '{version}' apply false")
    build += ["}", "tasks.register('verifyPluginDslResolution')"]
    (project / "settings.gradle").write_text(settings, encoding="utf-8")
    (project / "build.gradle").write_text("\n".join(build) + "\n", encoding="utf-8")
    common = [str(gradle_home), "--no-daemon", "--no-configuration-cache",
              "--max-workers=2", "--console=plain"]
    env = {**os.environ, "GRADLE_USER_HOME": str(gradle_user_home)}
    online = subprocess.run(
        common + ["--write-verification-metadata", "sha256", "verifyPluginDslResolution"],
        cwd=project, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, timeout=600, check=False, env=env)
    if online.returncode:
        return {"ok": False, "stage": "online_plugin_dsl_resolution",
                "output": online.stdout[-18000:]}
    offline = subprocess.run(
        common + ["--offline", "--dependency-verification=strict",
                  "verifyPluginDslResolution"],
        cwd=project, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, timeout=300, check=False, env=env)
    if offline.returncode:
        return {"ok": False, "stage": "offline_plugin_dsl_resolution",
                "output": offline.stdout[-18000:]}
    return {"ok": True, "plugin_count": len(plugins),
            "online": "passed", "offline": "passed",
            "verification_metadata": str(project / "gradle" / "verification-metadata.xml")}


def validate_buildscript_classpath_offline(gradle_home, gradle_user_home, project, plugins):
    """Resolve AGP/Kotlin buildscript classpath online and prove offline reuse.

    Plugin marker checks alone do not prove legacy buildscript classpath
    configurations have their transitive artifacts cached. This isolated,
    source-independent project resolves exact AGP and Kotlin plugin
    implementation coordinates using canonical Android build repositories.
    It never evaluates source-controlled Gradle files.
    """
    versions = dict(plugins)
    agp = versions.get("com.android.application")
    kotlin = next((version for plugin_id, version in plugins
                   if plugin_id.startswith("org.jetbrains.kotlin.")), None)
    if not agp or not kotlin:
        return {"ok": False, "stage": "classpath_coordinates",
                "output": "Required Android Gradle Plugin or Kotlin plugin version missing."}
    settings = "rootProject.name = 'devstudio-buildscript-classpath-preflight'\\n"
    build = (
        "buildscript {\\n"
        "  repositories { google(); mavenCentral(); gradlePluginPortal() }\\n"
        "  dependencies {\\n"
        f"    classpath 'com.android.tools.build:gradle:{agp}'\\n"
        f"    classpath 'org.jetbrains.kotlin:kotlin-gradle-plugin:{kotlin}'\\n"
        "  }\\n"
        "}\\n"
        "tasks.register('verifyBuildscriptClasspath')\\n"
    )
    (project / "settings.gradle").write_text(settings, encoding="utf-8")
    (project / "build.gradle").write_text(build, encoding="utf-8")
    common = [str(gradle_home), "--no-daemon", "--no-configuration-cache",
              "--max-workers=2", "--console=plain"]
    env = {**os.environ, "GRADLE_USER_HOME": str(gradle_user_home)}
    online = subprocess.run(
        common + ["--write-verification-metadata", "sha256",
                  "verifyBuildscriptClasspath"],
        cwd=project, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, timeout=900, check=False, env=env)
    if online.returncode:
        return {"ok": False, "stage": "online_buildscript_classpath",
                "output": online.stdout[-18000:]}
    offline = subprocess.run(
        common + ["--offline", "--dependency-verification=strict",
                  "verifyBuildscriptClasspath"],
        cwd=project, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        text=True, timeout=600, check=False, env=env)
    if offline.returncode:
        return {"ok": False, "stage": "offline_buildscript_classpath",
                "output": offline.stdout[-18000:]}
    return {"ok": True, "online": "passed", "offline": "passed",
            "agp_version": agp, "kotlin_version": kotlin}


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--plan",required=True)
    parser.add_argument("--gradle-url",required=True)
    parser.add_argument("--gradle-sha256",required=True)
    parser.add_argument("--output",required=True)
    args=parser.parse_args()
    try:
        if not re.fullmatch(r"https://services\.gradle\.org/distributions/gradle-[0-9]+(?:\.[0-9]+){1,2}-bin\.zip",args.gradle_url):
            raise ValueError("gradle_distribution_url_rejected")
        if not re.fullmatch(r"[a-fA-F0-9]{64}",args.gradle_sha256):
            raise ValueError("gradle_distribution_checksum_invalid")
        raw=Path(args.plan).read_bytes()
        if len(raw)>MAX_PLAN: raise ValueError("dependency_plan_too_large")
        plan=json.loads(raw)
        plugins=validate_plan(plan)
        # Resolve trusted BOM metadata before generating the synthetic Gradle build.
        # This pins BOM-managed dependencies to exact versions without evaluating source scripts.
        bom_pom_hashes=resolve_bom_versions(plan)
        with tempfile.TemporaryDirectory(prefix="devstudio-trusted-gradle-") as tmp:
            root=Path(tmp)
            dist=root/"gradle.zip"
            request=urllib.request.Request(args.gradle_url,headers={"User-Agent":"PALAPA-DevStudio-Trusted-Resolver/1"})
            with urllib.request.urlopen(request,timeout=60) as response, open(dist,"wb") as out:
                total=0
                while True:
                    block=response.read(1024*1024)
                    if not block: break
                    total+=len(block)
                    if total>MAX_DIST: raise ValueError("gradle_distribution_too_large")
                    out.write(block)
            if sha256(dist)!=args.gradle_sha256.lower():
                raise ValueError("gradle_distribution_checksum_mismatch")
            with zipfile.ZipFile(dist) as archive:
                for member in archive.infolist():
                    target=(root/member.filename).resolve()
                    if root.resolve() not in target.parents and target != root.resolve():
                        raise ValueError("gradle_distribution_unsafe_path")
                archive.extractall(root)
            gradle_home=next(root.glob("gradle-*/bin/gradle"),None)
            if gradle_home is None: raise ValueError("gradle_distribution_layout_invalid")
            # ZIP extraction may not preserve executable bits on hosted runners.
            # Enable only the checksum-verified Gradle launcher.
            os.chmod(gradle_home,0o755)
            project=root/"resolver"
            project.mkdir()
            (project/"settings.gradle").write_text("rootProject.name = 'devstudio-trusted-dependency-resolver'\n",encoding="utf-8")
            (project/"build.gradle").write_text(gradle_build(plan,plugins),encoding="utf-8")
            command=[str(gradle_home),"--no-daemon","--no-configuration-cache","--stacktrace","--info",
                     "--max-workers=2","--write-locks","--write-verification-metadata","sha256","resolveTrustedPlan"]
            gradle_user_home=root/"gradle-user-home"
            result=subprocess.run(command,cwd=project,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,
                                  text=True,timeout=900,check=False,env={**os.environ,"GRADLE_USER_HOME":str(gradle_user_home)})
            if result.returncode:
                diagnostic_lines=result.stdout.splitlines()
                selected=[]
                for index,line in enumerate(diagnostic_lines):
                    if any(token in line.lower() for token in ("no matching variant","could not resolve com.google.guava:guava","consumer was configured","androidapielements","androidruntimeelements","jreapielements","jreruntimeelements","org.gradle.usage","org.gradle.jvm.version","org.gradle.category","org.gradle.libraryelements","org.jetbrains.kotlin.platform.type")):
                        selected.extend(diagnostic_lines[max(0,index-3):min(len(diagnostic_lines),index+12)])
                print(json.dumps({
                    "ok":False,
                    "reason":"trusted_dependency_resolution_failed",
                    "gradle_output_head":result.stdout[:24000],
                    "gradle_output_tail":result.stdout[-24000:],
                    "gradle_diagnostics":"\\n".join(dict.fromkeys(selected))[:24000],
                    "source_gradle_scripts_executed":False
                },sort_keys=True))
                return 2
            plugin_check=validate_plugin_dsl_offline(gradle_home,gradle_user_home,project,plugins)
            if not plugin_check.get("ok"):
                print(json.dumps({"ok":False,"reason":"trusted_plugin_dsl_preflight_failed",
                                  "plugin_dsl_preflight":plugin_check,
                                  "source_gradle_scripts_executed":False},sort_keys=True))
                return 2
            classpath_check=validate_buildscript_classpath_offline(
                gradle_home,gradle_user_home,project,plugins)
            if not classpath_check.get("ok"):
                diagnostic=classpath_check.get("output","")
                print(json.dumps({"ok":False,"reason":"trusted_buildscript_classpath_preflight_failed",
                                  "buildscript_classpath_preflight":classpath_check,
                                  "gradle_output_head":diagnostic[:24000],
                                  "gradle_output_tail":diagnostic[-24000:],
                                  "gradle_diagnostics":diagnostic[-24000:],
                                  "source_gradle_scripts_executed":False},sort_keys=True))
                return 2
            lock=project/"gradle.lockfile"
            metadata=project/"gradle"/"verification-metadata.xml"
            if not lock.is_file() or not metadata.is_file():
                raise ValueError("trusted_dependency_outputs_missing")
            out=Path(args.output)
            out.mkdir(parents=True,exist_ok=True)
            shutil.copy2(lock,out/"gradle.lockfile")
            (out/"gradle").mkdir(exist_ok=True)
            shutil.copy2(metadata,out/"gradle"/"verification-metadata.xml")
            # Preserve only the bounded trusted dependency cache for later offline capsule assembly.
            cache_source=gradle_user_home/"caches"/"modules-2"
            if not cache_source.is_dir() or cache_source.is_symlink():
                raise ValueError("trusted_dependency_cache_missing")
            cache_target=out/"gradle-home"/"caches"/"modules-2"
            cache_target.mkdir(parents=True,exist_ok=True)
            cache_bytes=0
            cache_files=0
            for item in sorted(cache_source.rglob("*")):
                if item.is_symlink():
                    raise ValueError("trusted_dependency_cache_symlink_rejected")
                if not item.is_file():
                    continue
                relative=item.relative_to(cache_source)
                if any(part in ("",".","..") for part in relative.parts):
                    raise ValueError("trusted_dependency_cache_path_rejected")
                size=item.stat().st_size
                # Gradle creates this empty modules-2 bookkeeping marker; it is
                # not a dependency artifact and is not needed by offline resolution.
                # Exclude only this exact root-relative path. Empty dependency files
                # and nested files remain fail-closed.
                if is_ignorable_gradle_cache_marker(relative,size):
                    continue
                cache_bytes+=size
                cache_files+=1
                if size<1:
                    raise ValueError("trusted_dependency_cache_empty_file_rejected:" + relative.as_posix())
                if cache_bytes>MAX_CACHE_BYTES or cache_files>MAX_CACHE_FILES:
                    raise ValueError(
                        "trusted_dependency_cache_limits_exceeded:"
                        f"bytes={cache_bytes}:files={cache_files}:"
                        f"max_bytes={MAX_CACHE_BYTES}:max_files={MAX_CACHE_FILES}"
                    )
                destination=cache_target/relative
                destination.parent.mkdir(parents=True,exist_ok=True)
                shutil.copy2(item,destination)
            if cache_files<1:
                raise ValueError("trusted_dependency_cache_empty")
            manifest={
              "schema":"palapa-devstudio.android-dependency-inputs.v1",
              "source_archive_sha256":plan["source_archive_sha256"],
              "dependency_plan_sha256":hashlib.sha256(raw).hexdigest(),
              "gradle_distribution_url":args.gradle_url,
              "gradle_distribution_sha256":args.gradle_sha256.lower(),
              "plugin_markers":[{"id":x,"version":v} for x,v in plugins],
              "bom_pom_sha256":bom_pom_hashes,
              "configurations":plan["configuration_names"],
              "lockfile_sha256":sha256(out/"gradle.lockfile"),
              "verification_metadata_sha256":sha256(out/"gradle"/"verification-metadata.xml"),
              "gradle_cache_file_count":cache_files,
              "gradle_cache_bytes":cache_bytes,
              "source_gradle_scripts_executed":False,
              "trusted_synthetic_build_used":True
            }
            (out/"resolver-manifest.json").write_text(json.dumps(manifest,sort_keys=True,indent=2)+"\n",encoding="utf-8")
            print(json.dumps({"ok":True,"manifest":manifest},sort_keys=True))
            return 0
    except (OSError,ValueError,KeyError,TypeError,json.JSONDecodeError,zipfile.BadZipFile,urllib.error.URLError,subprocess.TimeoutExpired) as exc:
        print(json.dumps({"ok":False,"reason":str(exc) or "resolver_rejected","source_gradle_scripts_executed":False},sort_keys=True))
        return 2

if __name__=="__main__": raise SystemExit(main())
