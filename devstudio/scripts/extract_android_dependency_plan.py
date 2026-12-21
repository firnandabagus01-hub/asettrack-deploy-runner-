#!/usr/bin/env python3
"""Extract a fail-closed Android Gradle dependency plan without executing project code."""
import argparse, hashlib, json, re, stat, zipfile, tomllib
from pathlib import PurePosixPath

ROOT="ANDROID/04_PRODUCTION_WORK/"
MAX_ARCHIVE=250*1024*1024
MAX_ENTRIES=30000
CONFIGS=("implementation","api","compileOnly","runtimeOnly","testImplementation",
         "androidTestImplementation","debugImplementation","releaseImplementation",
         "ksp","kapt","annotationProcessor","classpath")

def safe_name(name):
    p=PurePosixPath(name)
    if not name or name.startswith("/") or "\\" in name or ":" in name or any(x in ("",".","..") for x in p.parts):
        raise ValueError("dependency_plan_unsafe_path")
    return name

def accessor(alias):
    return alias.replace("-",".").replace("_",".")

def version_value(spec, versions):
    if not isinstance(spec,dict): return None
    if "version" in spec:
        value=spec["version"]
        if isinstance(value,str): return value
        if isinstance(value,dict):
            if "ref" in value: return versions.get(value["ref"])
            return value.get("strictly") or value.get("require") or value.get("prefer")
    return None

def inspect_archive(path):
    with open(path,"rb") as archive_file:
        raw=archive_file.read(MAX_ARCHIVE+1)
    if len(raw)>MAX_ARCHIVE: raise ValueError("dependency_plan_archive_too_large")
    with zipfile.ZipFile(path) as z:
        infos=z.infolist()
        if not infos or len(infos)>MAX_ENTRIES: raise ValueError("dependency_plan_entry_count_rejected")
        files={}
        for info in infos:
            name=safe_name(info.filename.rstrip("/"))
            mode=(info.external_attr>>16)&0xffff
            if stat.S_IFMT(mode) not in (0,stat.S_IFREG,stat.S_IFDIR): raise ValueError("dependency_plan_special_file")
            if info.flag_bits&1: raise ValueError("dependency_plan_encrypted_member")
            if not info.is_dir():
                if info.file_size>8*1024*1024: continue
                files[name]=info
        gradle={}
        catalogs={}
        for name,info in files.items():
            if name.startswith(ROOT) and name.endswith((".gradle",".gradle.kts")):
                gradle[name]=z.read(info).decode("utf-8",errors="strict")
            elif name.startswith(ROOT) and name.endswith(".versions.toml"):
                catalogs[name]=tomllib.loads(z.read(info).decode("utf-8"))
        if not gradle: raise ValueError("dependency_plan_gradle_files_missing")
        if len(catalogs)!=1: raise ValueError("dependency_plan_requires_single_version_catalog")
        catalog_path,catalog=next(iter(catalogs.items()))
        versions=catalog.get("versions",{})
        libs=catalog.get("libraries",{})
        plugins=catalog.get("plugins",{})
        lib_access={accessor(k):k for k in libs}
        plugin_access={accessor(k):k for k in plugins}
        declarations=[]
        unknown=[]
        plugin_refs=[]
        direct_plugins=[]
        direct_pattern=re.compile(r"""(?m)^\s*("""+"|".join(CONFIGS)+r""")\s*\(\s*(?:platform\s*\(\s*)?libs\.([A-Za-z0-9_.-]+)[ \t]*\)?[ \t]*\)?""")
        add_pattern=re.compile(r"""(?m)^\s*add\s*\(\s*["']("""+"|".join(CONFIGS)+r""")["']\s*,\s*(?:platform\s*\(\s*)?libs\.([A-Za-z0-9_.-]+)[ \t]*\)?[ \t]*\)""")
        direct_coord=re.compile(r"""(?m)^\s*("""+"|".join(CONFIGS)+r""")\s*\(\s*(?:platform\s*\(\s*)?["']([A-Za-z0-9_.-]+):([A-Za-z0-9_.-]+):([^"'\s]+)["'][ \t]*\)?[ \t]*\)?""")
        plugin_pattern=re.compile(r"""alias\s*\(\s*libs\.plugins\.([A-Za-z0-9_.-]+)\s*\)""")
        direct_plugin_pattern=re.compile(r"""(?:id\s*\(\s*["']([^"']+)["']\s*\)|id\s+["']([^"']+)["'])\s*version\s*["']([^"']+)["']""")
        for file,text in sorted(gradle.items()):
            for match in direct_pattern.finditer(text):
                cfg,ref=match.groups()
                alias=lib_access.get(ref)
                if not alias: unknown.append({"file":file,"reference":ref,"kind":"library"}); continue
                item=libs[alias]
                declarations.append({"file":file,"configuration":cfg,"alias":alias,
                    "group":item.get("group"),"name":item.get("name"),
                    "version":version_value(item,versions),"version_spec":item.get("version"),
                    "platform":bool(re.search(r"platform\s*\(\s*libs\."+re.escape(ref),match.group(0)))})
            for match in add_pattern.finditer(text):
                cfg,ref=match.groups()
                alias=lib_access.get(ref)
                if not alias: unknown.append({"file":file,"reference":ref,"kind":"library"}); continue
                item=libs[alias]
                declarations.append({"file":file,"configuration":cfg,"alias":alias,
                    "group":item.get("group"),"name":item.get("name"),
                    "version":version_value(item,versions),"version_spec":item.get("version"),
                    "platform":"platform" in match.group(0)})
            for match in direct_coord.finditer(text):
                cfg,group,name,version=match.groups()
                declarations.append({"file":file,"configuration":cfg,"group":group,"name":name,"version":version,"coordinate":f"{group}:{name}:{version}"})
            for match in direct_plugin_pattern.finditer(text):
                plugin_id=match.group(1) or match.group(2); version=match.group(3)
                if any(x in version for x in ("+","latest.","[","]","(",")",",")):
                    raise ValueError("dependency_plan_dynamic_version_rejected")
                direct_plugins.append({"file":file,"id":plugin_id,"version":version})
            for match in plugin_pattern.finditer(text):
                ref=match.group(1); alias=plugin_access.get(ref)
                if not alias: unknown.append({"file":file,"reference":ref,"kind":"plugin"}); continue
                spec=plugins[alias]
                plugin_version=version_value(spec,versions)
                if not spec.get("id") or not plugin_version:
                    unknown.append({"file":file,"reference":ref,"kind":"unresolved_plugin"})
                    continue
                if any(x in str(plugin_version) for x in ("+","latest.","[","]","(",")",",")):
                    raise ValueError("dependency_plan_dynamic_version_rejected")
                plugin_refs.append({"file":file,"alias":alias,"id":spec.get("id"),
                    "version":plugin_version,"version_spec":spec.get("version")})
        # Reject unresolved dynamic/range selectors and duplicate declarations only by exact tuple.
        for d in declarations:
            v=d.get("version")
            if v and (any(x in str(v) for x in ("+","latest.","[","]","(",")",","))):
                raise ValueError("dependency_plan_dynamic_version_rejected")
        unique={}
        for d in declarations:
            key=json.dumps(d,sort_keys=True)
            unique[key]=d
        declarations=sorted(unique.values(),key=lambda x:(x.get("file",""),x.get("configuration",""),x.get("alias",x.get("coordinate",""))))
        plugin_refs=sorted({json.dumps(x,sort_keys=True):x for x in plugin_refs}.values(),key=lambda x:(x["file"],x["alias"]))
        if unknown: raise ValueError("dependency_plan_unknown_catalog_alias")
        # A BOM may manage artifacts in its own group or a documented
        # namespace. Keep the BOM identity in the plan so a trusted resolver
        # can still verify the actual selected versions from its POM.
        bom_scopes=[]
        for bom in declarations:
            if not bom.get("platform") or not bom.get("group") or not bom.get("name"):
                continue
            group=bom["group"]
            name=bom["name"]
            if (group,name)==("androidx.compose","compose-bom"):
                bom_scopes.append((bom,lambda candidate: candidate.startswith("androidx.compose.")))
            elif (group,name)==("com.google.firebase","firebase-bom"):
                bom_scopes.append((bom,lambda candidate: candidate=="com.google.firebase"))
            else:
                bom_scopes.append((bom,lambda candidate, prefix=group: candidate==prefix))
        for d in declarations:
            if d.get("version") or d.get("platform") or not d.get("group"):
                continue
            for bom,scope in bom_scopes:
                if scope(d["group"]):
                    d["version_managed_by_bom"]=True
                    d["bom_alias"]=bom.get("alias")
                    d["bom_coordinate"]=f'{bom["group"]}:{bom["name"]}:{bom.get("version") or ""}'
                    break
        unresolved=[d for d in declarations if not d.get("group") or not d.get("name") or not d.get("version") and not d.get("platform") and not d.get("version_managed_by_bom")]
        return {"ok":not unresolved and not unknown,"status":"static_plan_extracted" if not unresolved and not unknown else "static_plan_has_unresolved_versions",
            "source_archive_sha256":hashlib.sha256(raw).hexdigest(),"version_catalog_path":catalog_path,
            "gradle_files":sorted(gradle),"dependency_declarations":declarations,
            "plugin_aliases":plugin_refs,"direct_plugins":sorted(direct_plugins,key=lambda x:(x["file"],x["id"])),"unknown_aliases":unknown,
            "unresolved_dependencies":unresolved,
            "configuration_names":sorted({d["configuration"] for d in declarations}),
            "executed_project_code":False}

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--archive",required=True)
    a=p.parse_args()
    try: result=inspect_archive(a.archive)
    except (OSError,ValueError,UnicodeError,zipfile.BadZipFile,tomllib.TOMLDecodeError) as e:
        result={"ok":False,"status":"rejected","reason":str(e) or "dependency_plan_rejected","executed_project_code":False}
    print(json.dumps(result,sort_keys=True))
    return 0 if result.get("ok") else 2

if __name__=="__main__": raise SystemExit(main())
