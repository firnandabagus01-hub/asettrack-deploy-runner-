#!/usr/bin/env python3
"""Build a revision-bound Android dependency capsule from trusted resolver output."""
import argparse, hashlib, json, os, re, stat, tempfile, zipfile
from pathlib import Path, PurePosixPath

MAX_BYTES = 1024 * 1024 * 1024
MAX_FILES = 50000
HEX = re.compile(r"^[a-f0-9]{64}$")

def digest(path):
    h=hashlib.sha256()
    with open(path,"rb") as f:
        for block in iter(lambda:f.read(1024*1024),b""):
            h.update(block)
    return h.hexdigest()

def safe_relative(value):
    p=PurePosixPath(value)
    if not value or p.is_absolute() or str(p)!=value or "\\" in value or any(x in ("",".","..") for x in p.parts):
        raise ValueError("capsule_input_path_rejected")
    return value

def build(resolver_dir, source_sha, revision_id, agp, kotlin, repositories, gradle_distribution_path, output):
    if not HEX.fullmatch(source_sha or ""):
        raise ValueError("capsule_source_digest_rejected")
    if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,127}",revision_id or ""):
        raise ValueError("capsule_revision_rejected")
    root=Path(resolver_dir).resolve()
    rm=json.loads((root/"resolver-manifest.json").read_text(encoding="utf-8"))
    if rm.get("schema")!="palapa-devstudio.android-dependency-inputs.v1" or rm.get("source_archive_sha256")!=source_sha:
        raise ValueError("resolver_source_binding_mismatch")
    if rm.get("source_gradle_scripts_executed") is not False or rm.get("trusted_synthetic_build_used") is not True:
        raise ValueError("resolver_trust_assertions_missing")
    gradle_url=rm.get("gradle_distribution_url")
    gradle_sha=rm.get("gradle_distribution_sha256")
    if not isinstance(gradle_url,str) or not re.fullmatch(r"https://services\.gradle\.org/distributions/gradle-[0-9]+(?:\.[0-9]+){1,2}-bin\.zip",gradle_url):
        raise ValueError("capsule_gradle_distribution_rejected")
    if not HEX.fullmatch(str(gradle_sha)):
        raise ValueError("capsule_gradle_distribution_digest_rejected")
    plugins=rm.get("plugin_markers",[])
    plugin_map={x.get("id"):x.get("version") for x in plugins if isinstance(x,dict)}
    if plugin_map.get("com.android.application")!=agp:
        raise ValueError("capsule_agp_not_bound_to_resolver")
    if not any(kotlin==v and k.startswith("org.jetbrains.kotlin.") for k,v in plugin_map.items()):
        raise ValueError("capsule_kotlin_not_bound_to_resolver")
    if not repositories or len(repositories)>20:
        raise ValueError("capsule_repository_policy_rejected")
    hosts=[]
    from urllib.parse import urlparse
    for value in repositories:
        u=urlparse(value)
        if u.scheme!="https" or not u.hostname or u.username or u.password:
            raise ValueError("capsule_repository_policy_rejected")
        if u.hostname.lower() in hosts:
            raise ValueError("capsule_repository_duplicate")
        hosts.append(u.hostname.lower())
    gradle_dist=Path(gradle_distribution_path)
    if not gradle_dist.is_file() or gradle_dist.is_symlink() or digest(gradle_dist)!=gradle_sha:
        raise ValueError("capsule_gradle_distribution_digest_mismatch")
    gradle_dist_size=gradle_dist.stat().st_size
    if gradle_dist_size<1 or gradle_dist_size>250*1024*1024:
        raise ValueError("capsule_gradle_distribution_size_rejected")
    gradle_dist_name=f"gradle-distribution/gradle-{gradle_url.rsplit('gradle-',1)[1]}"
    lock=root/"gradle.lockfile"
    metadata=root/"gradle"/"verification-metadata.xml"
    cache=root/"gradle-home"/"caches"
    if not lock.is_file() or not metadata.is_file() or not cache.is_dir():
        raise ValueError("capsule_resolver_outputs_missing")
    entries=[]
    sources=[
      ("source/gradle.lockfile",lock),
      ("source/gradle/verification-metadata.xml",metadata)
    ]
    cache_count=0
    cache_bytes=0
    for p in sorted(cache.rglob("*")):
        if p.is_symlink():
            raise ValueError("capsule_cache_symlink_rejected")
        if not p.is_file():
            continue
        rel="gradle-home/"+p.relative_to(root/"gradle-home").as_posix()
        safe_relative(rel)
        size=p.stat().st_size
        if size<1:
            raise ValueError("capsule_cache_empty_file_rejected")
        cache_count+=1
        cache_bytes+=size
        if cache_count>MAX_FILES or cache_bytes>960*1024*1024:
            raise ValueError("capsule_cache_limits_exceeded")
        sources.append((rel,p))
    if cache_count<1:
        raise ValueError("capsule_cache_empty")
    artifacts=[]
    for rel,p in sources[2:]:
        artifacts.append({"path":rel,"size":p.stat().st_size,"sha256":digest(p),"repository":"sha256-manifest"})
    manifest={
      "format_version":1,"project_slug":"asettrack-android","revision_id":revision_id,
      "target":"android-group","source_sha256":source_sha,
      "gradle_distribution":{"url":gradle_url,"version":gradle_url.rsplit("gradle-",1)[1].split("-bin.zip",1)[0],"sha256":gradle_sha,"path":gradle_dist_name,"size":gradle_dist_size},
      "android_gradle_plugin":agp,"kotlin_plugin":kotlin,
      "lockfiles":[{"path":"source/gradle.lockfile","sha256":digest(lock)}],
      "verification_metadata":{"path":"source/gradle/verification-metadata.xml","sha256":digest(metadata)},
      "repositories":repositories,"artifacts":artifacts,
      "total_artifact_bytes":sum(x["size"] for x in artifacts)
    }
    output=Path(output)
    output.parent.mkdir(parents=True,exist_ok=True)
    fd,tmp=tempfile.mkstemp(prefix=output.name+".",suffix=".tmp",dir=output.parent)
    os.close(fd)
    try:
        with zipfile.ZipFile(tmp,"w",allowZip64=False) as z:
            z.writestr("capsule-manifest.json",json.dumps(manifest,sort_keys=True,separators=(",",":"))+"\n",compress_type=zipfile.ZIP_DEFLATED)
            z.write(gradle_dist,gradle_dist_name,compress_type=zipfile.ZIP_STORED)
            for rel,p in sources:
                z.write(p,rel,compress_type=zipfile.ZIP_STORED)
        if Path(tmp).stat().st_size>MAX_BYTES:
            raise ValueError("capsule_size_rejected")
        os.replace(tmp,output)
    finally:
        if os.path.exists(tmp): os.unlink(tmp)
    return {"ok":True,"capsule":str(output),"capsule_sha256":digest(output),
            "artifact_count":len(artifacts),"artifact_bytes":manifest["total_artifact_bytes"],
            "cache_file_count":cache_count,"source_sha256":source_sha,"revision_id":revision_id}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--resolver-dir",required=True); p.add_argument("--source-sha256",required=True)
    p.add_argument("--revision-id",required=True); p.add_argument("--android-gradle-plugin",required=True)
    p.add_argument("--kotlin-plugin",required=True); p.add_argument("--repository",action="append",required=True)
    p.add_argument("--gradle-distribution",required=True); p.add_argument("--output",required=True)
    a=p.parse_args()
    try:
        print(json.dumps(build(a.resolver_dir,a.source_sha256,a.revision_id,a.android_gradle_plugin,
                               a.kotlin_plugin,a.repository,a.gradle_distribution,a.output),sort_keys=True)); return 0
    except (OSError,ValueError,KeyError,TypeError,json.JSONDecodeError) as e:
        print(json.dumps({"ok":False,"reason":str(e) or "capsule_generation_failed"},sort_keys=True)); return 1
if __name__=="__main__": raise SystemExit(main())
