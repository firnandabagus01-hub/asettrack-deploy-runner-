#!/usr/bin/env python3
"""Static, non-executing preflight for Android offline dependency capsule inputs."""
import argparse, hashlib, json, re, stat, zipfile, tomllib
from pathlib import PurePosixPath
from urllib.parse import urlparse

ROOT = "ANDROID/04_PRODUCTION_WORK/"
MAX_ARCHIVE = 250 * 1024 * 1024
MAX_ENTRIES = 30000
HEX = re.compile(r"^[a-fA-F0-9]{64}$")

def safe_name(name):
    p = PurePosixPath(name)
    if not name or name.startswith("/") or "\\" in name or ":" in name or any(x in ("", ".", "..") for x in p.parts):
        raise ValueError("android_source_path_rejected")
    return name

def inspect(path, external_gradle_distribution_sha256=None):
    with open(path, "rb") as f:
        if len(f.read(MAX_ARCHIVE + 1)) > MAX_ARCHIVE:
            raise ValueError("android_source_archive_too_large")
    with zipfile.ZipFile(path) as z:
        infos = z.infolist()
        if not infos or len(infos) > MAX_ENTRIES:
            raise ValueError("android_source_entry_count_rejected")
        files = {}
        for info in infos:
            name = safe_name(info.filename.rstrip("/"))
            mode = (info.external_attr >> 16) & 0xffff
            if stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR):
                raise ValueError("android_source_special_file_rejected")
            if info.flag_bits & 1:
                raise ValueError("android_source_encrypted_entry_rejected")
            if name in files:
                raise ValueError("android_source_duplicate_path")
            if not info.is_dir():
                if info.file_size > 64 * 1024 * 1024:
                    raise ValueError("android_source_member_too_large")
                files[name] = info

        wrapper = ROOT + "gradle/wrapper/gradle-wrapper.properties"
        if wrapper not in files:
            raise ValueError("android_gradle_wrapper_properties_missing")
        raw = z.read(files[wrapper])
        try: props = raw.decode("utf-8")
        except UnicodeError: raise ValueError("android_gradle_wrapper_properties_invalid")
        values = {}
        for line in props.splitlines():
            line=line.strip()
            if line and not line.startswith("#") and "=" in line:
                k,v=line.split("=",1); values[k.strip()]=v.strip().replace("\\:",":")
        url = values.get("distributionUrl","")
        match = re.fullmatch(r"https://services\.gradle\.org/distributions/gradle-([0-9]+(?:\.[0-9]+){1,3})-(?:bin|all)\.zip",url)
        if not match:
            raise ValueError("android_gradle_distribution_url_unpinned_or_rejected")
        distribution_sha = values.get("distributionSha256Sum","")
        if not HEX.fullmatch(distribution_sha):
            distribution_sha = None
        external_sha = external_gradle_distribution_sha256.lower() if external_gradle_distribution_sha256 else None
        if external_sha and not HEX.fullmatch(external_sha):
            raise ValueError("android_external_gradle_distribution_checksum_invalid")
        if distribution_sha and external_sha and distribution_sha.lower() != external_sha:
            raise ValueError("android_gradle_distribution_checksum_conflict")
        checksum_source = "source_wrapper" if distribution_sha else ("official_external_checksum" if external_sha else None)
        distribution_sha = distribution_sha.lower() if distribution_sha else external_sha

        android_files = {n:info for n,info in files.items() if n.startswith(ROOT)}
        lock_paths = sorted(n for n in android_files if
            n.endswith("/gradle.lockfile") or "/gradle/dependency-locks/" in n and n.endswith(".lockfile"))
        verification_paths = sorted(n for n in android_files if n.endswith("/gradle/verification-metadata.xml"))
        build_text = []
        for n,info in android_files.items():
            if n.endswith((".gradle",".gradle.kts",".toml")) and info.file_size <= 2*1024*1024:
                try: build_text.append((n,z.read(info).decode("utf-8")))
                except UnicodeError: pass
        combined = "\n".join(t for _,t in build_text)
        agp = sorted(set(re.findall(r"(?:com\.android\.application|com\.android\.library)[\s\S]{0,160}?version\s*[= ]\s*[\"']([^'\"\s]+)",combined)))
        kotlin = sorted(set(re.findall(r"(?:org\.jetbrains\.kotlin\.android|org\.jetbrains\.kotlin\.jvm|kotlin\([\s\S]{0,40}?)[\s\S]{0,160}?version\s*[= ]\s*[\"']([^'\"\s]+)",combined)))
        if not agp:
            agp = sorted(set(re.findall(r"(?m)^\s*agp\s*=\s*[\"']([^'\"\s]+)",combined)))
        if not kotlin:
            kotlin = sorted(set(re.findall(r"(?m)^\s*kotlin(?:-android)?\s*=\s*[\"']([^'\"\s]+)",combined)))
        plugin_declarations=sorted(set(re.findall(
            r"""(?:id\s*\(?\s*|kotlin\s*\(\s*)[\"']([^\"']+)[\"']\s*\)?\s*version\s*[= ]\s*[\"']([^\"']+)[\"']""",combined)))
        dependency_coordinates=sorted(set(re.findall(
            r"""(?:classpath|implementation|api|compileOnly|runtimeOnly|testImplementation|androidTestImplementation|debugImplementation|kapt|ksp|annotationProcessor)\s*\(?\s*[\"']([A-Za-z0-9_.-]+:[A-Za-z0-9_.-]+:[A-Za-z0-9_.+-]+)[\"']""",combined)))
        repository_hosts=set()
        for host in re.findall(r"""https://[^\s\"')]+""",combined):
            parsed=urlparse(host)
            if parsed.hostname: repository_hosts.add(parsed.hostname.lower())
        for token in ("google()","mavenCentral()","gradlePluginPortal()"):
            if token in combined: repository_hosts.add(token[:-2])
        version_catalog_files=sorted(n for n,_ in build_text if n.endswith(".versions.toml"))
        version_catalog_aliases=[]
        version_catalog_data=[]
        for name in version_catalog_files:
            try:
                catalog=tomllib.loads(z.read(files[name]).decode("utf-8"))
                for section in ("versions","plugins","libraries","bundles"):
                    for alias in sorted((catalog.get(section) or {}).keys()):
                        version_catalog_aliases.append(section+":"+alias)
                version_catalog_data.append({
                    "path":name,
                    "versions":catalog.get("versions",{}),
                    "plugins":catalog.get("plugins",{}),
                    "libraries":catalog.get("libraries",{}),
                    "bundles":catalog.get("bundles",{})
                })
            except (UnicodeError,tomllib.TOMLDecodeError):
                version_catalog_aliases.append("INVALID:"+name)
        library_alias_references=sorted(set(re.findall(r"libs\\.([A-Za-z0-9_.-]+)",combined)))
        missing=[]
        if not distribution_sha: missing.append("gradle_distribution_sha256")
        if not lock_paths: missing.append("dependency_lockfiles")
        if not verification_paths: missing.append("gradle_verification_metadata")
        if len(agp)!=1: missing.append("single_pinned_android_gradle_plugin_version")
        if len(kotlin)!=1: missing.append("single_pinned_kotlin_plugin_version")
        return {
            "ok": not missing,
            "status": "inputs_present_capsule_generation_still_required" if not missing else "blocked_missing_dependency_inputs",
            "source_archive_sha256": hashlib.sha256(open(path,"rb").read()).hexdigest(),
            "gradle_distribution_url":url,
            "gradle_version":match.group(1),
            "gradle_distribution_sha256":distribution_sha,
            "gradle_distribution_checksum_source":checksum_source,
            "android_gradle_plugin_versions":agp,
            "kotlin_plugin_versions":kotlin,
            "plugin_declarations":[{"id":pid,"version":version} for pid,version in plugin_declarations],
            "dependency_coordinates":dependency_coordinates,
            "repository_hosts":sorted(repository_hosts),
            "build_files":[n for n,_ in build_text],
            "version_catalog_files":version_catalog_files,
            "version_catalog_aliases":version_catalog_aliases,
            "version_catalog_data":version_catalog_data,
            "library_alias_references":library_alias_references,
            "lockfiles":lock_paths,
            "verification_metadata":verification_paths,
            "missing_requirements":missing,
            "executed_project_code":False
        }

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--archive",required=True)
    p.add_argument("--gradle-distribution-sha256",help="Trusted official Gradle distribution SHA-256 obtained independently from Gradle release checksums.")
    a=p.parse_args()
    try:
        result=inspect(a.archive,a.gradle_distribution_sha256); print(json.dumps(result,sort_keys=True)); return 0 if result["ok"] else 2
    except (OSError,ValueError,zipfile.BadZipFile,RuntimeError) as e:
        print(json.dumps({"ok":False,"status":"rejected","reason":str(e) or "android_source_preflight_failed","executed_project_code":False})); return 1
if __name__=="__main__": raise SystemExit(main())
