#!/usr/bin/env python3
"""Fail-closed verifier for revision-bound offline Android Gradle capsules."""
import argparse, hashlib, json, re, stat, zipfile
from pathlib import PurePosixPath
from urllib.parse import urlparse

MAX_BYTES = 1280 * 1024 * 1024
MAX_ITEMS = 50000
MAX_ARTIFACT_BYTES = 960 * 1024 * 1024  # Individual cap matches the existing aggregate cache ceiling.
HEX = re.compile(r"^[a-f0-9]{64}$")

class CapsuleError(Exception):
    pass

def reject(code):
    raise CapsuleError(code)

def validate_artifact_size(size):
    if not isinstance(size, int) or size < 1 or size > MAX_ARTIFACT_BYTES:
        reject("capsule_artifact_size_rejected")

def safe_path(value):
    if not isinstance(value, str) or not value or "\\" in value or ":" in value or "\x00" in value:
        reject("capsule_path_rejected")
    p = PurePosixPath(value)
    if p.is_absolute() or str(p) != value or any(x in ("", ".", "..") for x in p.parts):
        reject("capsule_path_rejected")
    return value

def verify(path, expected_source):
    if not HEX.fullmatch(expected_source or ""):
        reject("expected_source_digest_rejected")
    with open(path, "rb") as f:
        raw = f.read(MAX_BYTES + 1)
    if len(raw) < 22 or len(raw) > MAX_BYTES:
        reject("capsule_size_rejected")
    with zipfile.ZipFile(path) as z:
        infos = z.infolist()
        if not infos or len(infos) > MAX_ITEMS:
            reject("capsule_entry_count_rejected")
        names = set()
        for i in infos:
            n = safe_path(i.filename.rstrip("/"))
            if n in names:
                reject("capsule_duplicate_path")
            names.add(n)
            mode = (i.external_attr >> 16) & 0xffff
            if stat.S_IFMT(mode) not in (0, stat.S_IFREG, stat.S_IFDIR):
                reject("capsule_special_file_rejected")
            if i.flag_bits & 1 or i.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
                reject("capsule_archive_member_rejected")
        if "capsule-manifest.json" not in names:
            reject("capsule_manifest_missing")
        mi = z.getinfo("capsule-manifest.json")
        if mi.file_size < 2 or mi.file_size > 1024 * 1024:
            reject("capsule_manifest_size_rejected")
        try:
            m = json.loads(z.read(mi).decode("utf-8"))
        except (UnicodeError, json.JSONDecodeError):
            reject("capsule_manifest_invalid")
        fields = {"format_version","project_slug","revision_id","target","source_sha256",
                  "gradle_distribution","android_gradle_plugin","kotlin_plugin","lockfiles",
                  "verification_metadata","repositories","artifacts","total_artifact_bytes"}
        if not isinstance(m, dict) or set(m) != fields or m["format_version"] != 1:
            reject("capsule_manifest_fields_rejected")
        if (m["project_slug"],m["target"],m["source_sha256"]) != ("asettrack-android","android-group",expected_source):
            reject("capsule_source_identity_mismatch")
        if not isinstance(m["revision_id"],str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}",m["revision_id"]):
            reject("capsule_revision_rejected")
        gd=m["gradle_distribution"]
        if not isinstance(gd,dict) or set(gd)!={"url","version","sha256","path","size"}:
            reject("capsule_gradle_distribution_rejected")
        version=gd["version"]
        u=urlparse(gd["url"] if isinstance(gd["url"],str) else "")
        if (not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,3}",str(version)) or u.scheme!="https"
            or u.hostname!="services.gradle.org" or u.path!=f"/distributions/gradle-{version}-bin.zip"
            or not HEX.fullmatch(str(gd["sha256"])) or gd["path"]!=f"gradle-distribution/gradle-{version}-bin.zip"
            or not isinstance(gd["size"],int) or gd["size"]<1 or gd["size"]>250*1024*1024):
            reject("capsule_gradle_distribution_rejected")
        for key in ("android_gradle_plugin","kotlin_plugin"):
            if not isinstance(m[key],str) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){1,3}(?:[-+][A-Za-z0-9.-]+)?",m[key]):
                reject("capsule_plugin_version_rejected")
        repos=m["repositories"]
        if not isinstance(repos,list) or not repos or len(repos)>20:
            reject("capsule_repository_policy_rejected")
        hosts=set()
        for repo in repos:
            ru=urlparse(repo if isinstance(repo,str) else "")
            if ru.scheme!="https" or not ru.hostname or ru.username or ru.password:
                reject("capsule_repository_policy_rejected")
            hosts.add(ru.hostname.lower())
        if len(hosts)!=len(repos):
            reject("capsule_repository_duplicate")
        locks=m["lockfiles"]
        if not isinstance(locks,list) or not locks:
            reject("capsule_lockfiles_missing")
        for x in locks:
            if not isinstance(x,dict) or set(x)!={"path","sha256"}:
                reject("capsule_lockfile_entry_rejected")
            safe_path(x["path"])
            if not HEX.fullmatch(str(x["sha256"])):
                reject("capsule_lockfile_digest_rejected")
        vm=m["verification_metadata"]
        if not isinstance(vm,dict) or set(vm)!={"path","sha256"}:
            reject("capsule_verification_metadata_missing")
        safe_path(vm["path"])
        if not HEX.fullmatch(str(vm["sha256"])):
            reject("capsule_verification_metadata_digest_rejected")
        if vm["path"] in {x["path"] for x in locks}:
            reject("capsule_metadata_path_collision")
        artifacts=m["artifacts"]
        if not isinstance(artifacts,list) or not artifacts or len(artifacts)>MAX_ITEMS:
            reject("capsule_artifacts_missing")
        expected={"capsule-manifest.json",safe_path(gd["path"])}
        if gd["path"] not in names:
            reject("capsule_gradle_distribution_missing")
        gradle_info=z.getinfo(gd["path"])
        if gradle_info.file_size!=gd["size"] or hashlib.sha256(z.read(gradle_info)).hexdigest()!=gd["sha256"]:
            reject("capsule_gradle_distribution_digest_mismatch")
        source_entries=[]
        for x in locks+[vm]:
            p=safe_path(x["path"])
            if not p.startswith("source/") or p in expected:
                reject("capsule_source_input_path_rejected")
            expected.add(p)
            source_entries.append(x)
        for x in source_entries:
            if x["path"] not in names:
                reject("capsule_source_input_digest_mismatch")
            info=z.getinfo(x["path"])
            if info.file_size>16*1024*1024 or hashlib.sha256(z.read(info)).hexdigest()!=x["sha256"]:
                reject("capsule_source_input_digest_mismatch")
        total=0
        for x in artifacts:
            if not isinstance(x,dict) or set(x)!={"path","size","sha256","repository"}:
                reject("capsule_artifact_entry_rejected")
            p=safe_path(x["path"])
            if p in expected or not p.startswith("gradle-home/caches/"):
                reject("capsule_artifact_path_rejected")
            expected.add(p)
            validate_artifact_size(x["size"])
            # The capsule records byte integrity, not a fabricated origin claim.
            # "sha256-manifest" means this exact cache object is bound by the
            # capsule manifest; Gradle verification metadata remains separately
            # embedded and digest-bound under source/.
            if not HEX.fullmatch(str(x["sha256"])) or (x["repository"] not in hosts and x["repository"] != "sha256-manifest"):
                reject("capsule_artifact_metadata_rejected")
            total+=x["size"]
            if total>960*1024*1024:
                reject("capsule_total_size_rejected")
        if m["total_artifact_bytes"]!=total or names!=expected:
            reject("capsule_archive_inventory_mismatch")
        for x in artifacts:
            info=z.getinfo(x["path"])
            if info.file_size!=x["size"] or hashlib.sha256(z.read(info)).hexdigest()!=x["sha256"]:
                reject("capsule_artifact_digest_mismatch")
    return {"ok":True,"project_slug":m["project_slug"],"revision_id":m["revision_id"],
            "target":m["target"],"source_sha256":m["source_sha256"],
            "capsule_sha256":hashlib.sha256(raw).hexdigest(),"artifact_count":len(artifacts),
            "artifact_bytes":total,"gradle_version":version,
            "android_gradle_plugin":m["android_gradle_plugin"],"kotlin_plugin":m["kotlin_plugin"],
            "verification_status":"passed"}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--capsule",required=True); p.add_argument("--source-sha256",required=True)
    a=p.parse_args()
    try: print(json.dumps(verify(a.capsule,a.source_sha256),sort_keys=True)); return 0
    except (CapsuleError,OSError,zipfile.BadZipFile,RuntimeError,ValueError) as e:
        print(json.dumps({"ok":False,"reason":str(e) or "capsule_verification_failed"})); return 1
if __name__=="__main__": raise SystemExit(main())
