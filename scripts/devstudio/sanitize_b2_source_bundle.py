import os,sys,json,hashlib,hmac,io,zipfile,urllib.request,urllib.parse,base64,secrets
from datetime import datetime,timezone
from cryptography.hazmat.primitives.ciphers import Cipher,algorithms,modes
from cryptography.hazmat.primitives import padding
from cryptography.hazmat.backends import default_backend
BID="14e9650daea37a5dad2a021d"; BNAME="palapa-devstudio-vault"; PREFIX="devstudio/source/"
SRC=PREFIX+"CURRENT-source-bundle.enc"; SIZE=11479816
SHA="c08341e11cbeadace23bc69e52919a88c9dd15cda1d1c8d3200a8cf8613fcab7"; MAGIC=b"DVB2ENC1"
def die(s): print("::error::"+s,file=sys.stderr); raise SystemExit(1)
def post(url,obj,headers):
 req=urllib.request.Request(url,data=json.dumps(obj).encode(),headers={**headers,"Content-Type":"application/json"},method="POST")
 with urllib.request.urlopen(req,timeout=180) as r:return json.loads(r.read())
def get(url,headers):
 with urllib.request.urlopen(urllib.request.Request(url,headers=headers),timeout=240) as r:return r.read()
def auth_b2():
 basic=base64.b64encode((os.environ["B2_SOURCE_TRANSFER_KEY_ID"]+":"+os.environ["B2_SOURCE_TRANSFER_APPLICATION_KEY"]).encode()).decode()
 a=json.loads(get("https://api.backblazeb2.com/b2api/v4/b2_authorize_account",{"Authorization":"Basic "+basic}))
 storage=a.get("apiInfo",{}).get("storageApi",{})
 al=storage.get("allowed")
 if not isinstance(al,dict):
  print("B2 permission diagnostic (non-secret):",json.dumps({"allowedIsNull":al is None,"allowedType":type(al).__name__,"apiInfoKeys":sorted(a.get("apiInfo",{}).keys()),"storageApiKeys":sorted(storage.keys())}))
  die("B2 authorization did not return a bucket-scoped allowed policy. Do not use an account master key; create/use a bucket-restricted application key for this bucket and prefix.")
 caps=set(al.get("capabilities") or [])
 bs=al.get("buckets") or []
 print("B2 permission diagnostic (non-secret):",json.dumps({"capabilities":sorted(caps),"bucketScopes":[{"id":b.get("id"),"name":b.get("name")} for b in bs],"namePrefix":al.get("namePrefix")}))
 if not {"listFiles","readFiles","writeFiles"}.issubset(caps):die("Transfer key is missing required list/read/write capabilities; inspect the non-secret diagnostic above.")
 # This workflow intentionally never calls any B2 delete or hide endpoint. Some B2
 # application-key policies bundle deleteFiles with Read/Write; bucket+prefix scope
 # is still enforced below, and the original object is pinned and never overwritten.
 if "deleteFiles" in caps: print("NOTICE: B2 key includes deleteFiles; this workflow does not invoke delete/hide APIs.")
 if len(bs)!=1 or bs[0].get("id")!=BID or bs[0].get("name")!=BNAME or al.get("namePrefix")!=PREFIX:die("Transfer key scope mismatch; expected only target bucket/prefix.")
 return a
def dl(a,fid):return get(a["apiInfo"]["storageApi"]["downloadUrl"]+"/b2api/v4/b2_download_file_by_id?fileId="+urllib.parse.quote(fid),{"Authorization":a["authorizationToken"]})
def derive(p,s):return hashlib.pbkdf2_hmac("sha1",p.encode(),s,300000,64)
def decrypt(b,p):
 if len(b)<72 or b[:8]!=MAGIC:die("Invalid DVB2 header.")
 salt,iv,ct,tag=b[8:24],b[24:40],b[40:-32],b[-32:]
 if not ct or len(ct)%16:die("Invalid ciphertext length.")
 k=derive(p,salt)
 if not hmac.compare_digest(hmac.new(k[32:],b[:-32],hashlib.sha256).digest(),tag):die("Source HMAC mismatch.")
 d=Cipher(algorithms.AES(k[:32]),modes.CBC(iv),backend=default_backend()).decryptor()
 pad=d.update(ct)+d.finalize(); u=padding.PKCS7(128).unpadder()
 return u.update(pad)+u.finalize()
def exclude(n):
 parts=[x.lower() for x in n.replace("\\","/").lstrip("./").split("/") if x]; base=parts[-1] if parts else ""
 dirs={".git",".wrangler","_backups","node_modules","dist","build",".gradle",".idea","__pycache__",".pytest_cache",".next","coverage"}
 if any(x in dirs for x in parts):return "generated_or_dependency_directory"
 if base in {"local.properties",".env",".env.local",".env.production",".env.development","cloudflare-deploy.env"}:return "secret_or_machine_local_configuration"
 if base.endswith((".bak",".tmp",".log")):return "backup_or_temporary_file"
 return None
def clean_zip(data):
 out=io.BytesIO(); kept=[]; removed=[]; seen=set()
 try:
  with zipfile.ZipFile(io.BytesIO(data)) as zin,zipfile.ZipFile(out,"w",allowZip64=True) as zout:
   for i in zin.infolist():
    n=i.filename; norm=n.replace("\\","/")
    if norm.startswith("/") or ".." in norm.split("/"):die("Unsafe ZIP path found.")
    if i.flag_bits&1:die("Encrypted ZIP entry found.")
    if i.is_dir():continue
    why=exclude(n)
    if why:removed.append({"path":n,"reason":why});continue
    if ((i.external_attr>>16)&0o170000)==0o120000:removed.append({"path":n,"reason":"symbolic_link"});continue
    if n in seen:die("Duplicate ZIP path found.")
    seen.add(n); ni=zipfile.ZipInfo(i.filename,i.date_time);ni.compress_type=i.compress_type;ni.comment=i.comment;ni.extra=i.extra;ni.create_system=i.create_system;ni.external_attr=i.external_attr;ni.internal_attr=i.internal_attr
    zout.writestr(ni,zin.read(i));kept.append(n)
 except zipfile.BadZipFile:die("Decrypted content is not a valid ZIP.")
 if not kept or not removed:die("Unexpected sanitized result; refusing upload.")
 return out.getvalue(),kept,removed
def encrypt(data,p,salt):
 # Preserve the original DVB2 salt so the already-provisioned Worker derived key remains valid.
 # A fresh random IV is generated for every sanitized ciphertext; the original object is never rewritten.
 if not isinstance(salt,bytes) or len(salt)!=16:die("Invalid source KDF salt.")
 iv=secrets.token_bytes(16);k=derive(p,salt);q=padding.PKCS7(128).padder();pd=q.update(data)+q.finalize()
 e=Cipher(algorithms.AES(k[:32]),modes.CBC(iv),backend=default_backend()).encryptor();body=MAGIC+salt+iv+e.update(pd)+e.finalize()
 return body+hmac.new(k[32:],body,hashlib.sha256).digest()
def pin_gradle_distribution_checksum(data):
 # Pin the exact official Gradle distribution checksum into the Android source.
 # The source archive is not executed; only the wrapper properties are parsed.
 with zipfile.ZipFile(io.BytesIO(data)) as zin:
  names=set(zin.namelist())
  candidates=("ANDROID/04_PRODUCTION_WORK/gradle/wrapper/gradle-wrapper.properties","gradle/wrapper/gradle-wrapper.properties")
  path=next((x for x in candidates if x in names),None)
  if path is None:die("Gradle wrapper properties not found in Android source.")
  original=zin.read(path)
 try: text=original.decode("utf-8")
 except UnicodeDecodeError: die("Gradle wrapper properties are not valid UTF-8.")
 import re
 match=re.search(r"(?m)^distributionUrl=(.+)$",text)
 if not match:die("Gradle distributionUrl missing from Android source.")
 url=match.group(1).replace("\\:",":").strip()
 if not re.fullmatch(r"https://services\\.gradle\\.org/distributions/gradle-[0-9]+(?:\\.[0-9]+){1,2}-(?:bin|all)\\.zip",url):
  die("Gradle distribution URL is not an approved official HTTPS URL.")
 request=urllib.request.Request(url+".sha256",headers={"User-Agent":"PALAPA-DevStudio-source-integrity/1.0"})
 try:
  with urllib.request.urlopen(request,timeout=45) as response:
   if response.geturl().split(":",1)[0]!="https" or response.status!=200:die("Official Gradle checksum endpoint rejected.")
   checksum=response.read(256).decode("ascii").strip()
 except Exception as exc:
  die("Official Gradle checksum could not be retrieved: "+type(exc).__name__)
 if not re.fullmatch(r"[a-fA-F0-9]{64}",checksum):die("Official Gradle checksum response malformed.")
 checksum=checksum.lower()
 lines=text.splitlines()
 lines=[line for line in lines if not line.startswith("distributionSha256Sum=")]
 index=next(i for i,line in enumerate(lines) if line.startswith("distributionUrl="))
 lines.insert(index+1,"distributionSha256Sum="+checksum)
 updated=("\\n".join(lines)+"\\n").encode("utf-8")
 out=io.BytesIO()
 with zipfile.ZipFile(io.BytesIO(data)) as zin,zipfile.ZipFile(out,"w",allowZip64=True) as zout:
  for item in zin.infolist():
   payload=updated if item.filename==path else zin.read(item)
   zout.writestr(item,payload)
 result=out.getvalue()
 with zipfile.ZipFile(io.BytesIO(result)) as check:
  props=check.read(path).decode("utf-8")
  if not re.search(r"(?m)^distributionSha256Sum="+checksum+r"$",props):die("Pinned Gradle checksum read-back failed.")
 print("Official Gradle distribution checksum pinned and ZIP read-back verified:",checksum)
 return result,checksum
def main():
 p=os.environ.get("B2_SOURCE_BUNDLE_PASSPHRASE","")
 if not p:die("Missing passphrase secret.")
 a=auth_b2();api=a["apiInfo"]["storageApi"]["apiUrl"]
 ls=post(api+"/b2api/v4/b2_list_file_names",{"bucketId":BID,"prefix":SRC,"startFileName":SRC,"maxFileCount":20},{"Authorization":a["authorizationToken"]})
 fs=[f for f in ls.get("files",[]) if f.get("fileName")==SRC and f.get("action")!="hide"]
 if len(fs)!=1 or int(fs[0].get("contentLength",-1))!=SIZE:die("Pinned original object not found exactly once.")
 raw=dl(a,fs[0]["fileId"])
 if len(raw)!=SIZE or hashlib.sha256(raw).hexdigest()!=SHA:die("Original size/SHA256 mismatch.")
 clean,kept,removed=clean_zip(decrypt(raw,p)); clean,gradle_checksum=pin_gradle_distribution_checksum(clean); enc=encrypt(clean,p,raw[8:24])
 name=PREFIX+"CURRENT-source-bundle-sanitized-"+datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")+"-"+os.environ["GITHUB_RUN_ID"]+".enc"
 up=post(api+"/b2api/v4/b2_get_upload_url",{"bucketId":BID},{"Authorization":a["authorizationToken"]})
 hdr={"Authorization":up["authorizationToken"],"X-Bz-File-Name":urllib.parse.quote(name,safe="/"),"Content-Type":"application/octet-stream","X-Bz-Content-Sha1":hashlib.sha1(enc).hexdigest(),"Content-Length":str(len(enc))}
 req=urllib.request.Request(up["uploadUrl"],data=enc,headers=hdr,method="POST")
 with urllib.request.urlopen(req,timeout=300) as r: meta=json.loads(r.read())
 if meta.get("fileName")!=name or int(meta.get("contentLength",-1))!=len(enc):die("Upload metadata mismatch.")
 back=dl(a,meta["fileId"])
 if hashlib.sha256(back).digest()!=hashlib.sha256(enc).digest():die("Read-back SHA256 mismatch.")
 plain=decrypt(back,p)
 with zipfile.ZipFile(io.BytesIO(plain)) as z:
  if z.testzip() or z.namelist()!=kept:die("Read-back ZIP integrity/manifest mismatch.")
 report={"sourceObject":SRC,"sourceSha256":SHA,"newObject":name,"newObjectBytes":len(back),"newObjectSha256":hashlib.sha256(back).hexdigest(),"includedFiles":len(kept),"excludedFiles":len(removed),"excluded":removed,"readBack":"PASS","HMAC":"PASS","ZIP":"PASS","originalObjectModified":False,"kdfSaltPreserved":True,"freshIvGenerated":True,"gradleDistributionSha256":gradle_checksum,"decryptedArchiveSha256":hashlib.sha256(clean).hexdigest()}
 with open("sanitization-report.json","w",encoding="utf-8") as f:json.dump(report,f,ensure_ascii=False,indent=2)
 print(json.dumps({k:v for k,v in report.items() if k!="excluded"},indent=2))
if __name__=="__main__":main()
