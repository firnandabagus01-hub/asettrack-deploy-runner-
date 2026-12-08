import fs from "node:fs";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const owner = "firnandabagus01-hub";
const releaseRepo = "AsetTrack-Android-Release";
const manifestUrl = "https://palapa-toserba.web.app/updates/latest.json";

function parseTag(tag) {
  const m = String(tag).match(/^group-v(\d+)\.(\d+)(?:\.(\d+))?(?:-build(\d+))?$/i);
  if (!m) return null;
  return { major:+m[1], minor:+m[2], patch:+(m[3] || 0), build:+(m[4] || 0),
    canonical:m[4] === undefined, versionName:m[3] === undefined ? m[1]+"."+m[2] : m[1]+"."+m[2]+"."+m[3] };
}
function compare(a,b) {
  const x=parseTag(a.tag_name), y=parseTag(b.tag_name);
  for (const k of ["major","minor","patch"]) if (x[k]!==y[k]) return x[k]-y[k];
  if (x.canonical!==y.canonical) return x.canonical?1:-1;
  return x.build-y.build;
}
async function main() {
  const headers={Accept:"application/vnd.github+json",Authorization:"Bearer "+process.env.GH_TOKEN,
    "X-GitHub-Api-Version":"2022-11-28","User-Agent":"AsetTrack-Private-Deploy-Runner"};
  if (!process.env.GH_TOKEN) throw new Error("GitHub token unavailable.");
  const currentRes=await fetch(manifestUrl+"?refresh="+Date.now(),{cache:"no-store",headers:{"Cache-Control":"no-cache",Pragma:"no-cache"}});
  if (!currentRes.ok) throw new Error("Current production manifest unavailable: HTTP "+currentRes.status);
  const current=await currentRes.json();
  if (!Number.isInteger(Number(current.versionCode)) || Number(current.versionCode)<1 || !current.versionName ||
      !String(current.apkUrl||"").startsWith("https://github.com/"+owner+"/"+releaseRepo+"/releases/download/") ||
      !/^[a-f0-9]{64}$/i.test(String(current.sha256||""))) throw new Error("Current APK manifest invalid; rollback protection cannot be established.");

  const response=await fetch("https://api.github.com/repos/"+owner+"/"+releaseRepo+"/releases?per_page=100",{headers});
  if (!response.ok) throw new Error("GitHub Releases API failed: HTTP "+response.status+" "+(await response.text()).slice(0,300));
  const releases=await response.json();
  // Ignore experimental build-suffixed tags; only canonical Group releases may become current or appear in history.
  const candidates=releases.filter(r=>!r.draft&&!r.prerelease&&parseTag(r.tag_name)?.canonical);
  if (!candidates.length) throw new Error("No stable Group release found.");
  candidates.sort(compare);
  const release=candidates[candidates.length-1], parsed=parseTag(release.tag_name), version=parsed.versionName;
  const names=["PALAPA_TOSERBA_GROUP_v"+version+".apk","PALAPA_ASETTRACK_GROUP_v"+version+".apk"];
  const asset=(release.assets||[]).find(a=>names.includes(a.name));
  if (!asset) throw new Error("Official Group APK missing from "+release.tag_name);
  const digest=String(asset.digest||"").replace(/^sha256:/i,"");
  if (!/^[a-f0-9]{64}$/i.test(digest)) throw new Error("GitHub APK SHA-256 digest unavailable.");
  const apkResponse=await fetch(asset.browser_download_url);
  if (!apkResponse.ok) throw new Error("APK download failed: HTTP "+apkResponse.status);
  const bytes=Buffer.from(await apkResponse.arrayBuffer());
  const actual=crypto.createHash("sha256").update(bytes).digest("hex");
  if (actual.toLowerCase()!==digest.toLowerCase()) throw new Error("Downloaded APK SHA-256 mismatch.");
  const apkPath="/tmp/"+asset.name;
  fs.writeFileSync(apkPath,bytes);
  const aapt=process.env.ANDROID_HOME+"/build-tools/35.0.0/aapt";
  const badging=execFileSync(aapt,["dump","badging",apkPath],{encoding:"utf8"});
  const pkg=badging.match(/^package: name='([^']+)'/m);
  const vm=badging.match(/^package:.*versionCode='(\d+)'.*versionName='([^']+)'/m);
  if (!pkg || pkg[1]!=="com.palapa.toserba.group") throw new Error("Only com.palapa.toserba.group APK is permitted.");
  if (!vm || vm[2]!==version) throw new Error("APK versionName does not match release tag.");
  const code=Number(vm[1]), oldCode=Number(current.versionCode);
  if (!Number.isInteger(code)||code<1) throw new Error("APK versionCode invalid.");
  if (code<oldCode) throw new Error("Rollback blocked: release code "+code+" is older than live code "+oldCode+".");
  if (code===oldCode && String(current.sha256).toLowerCase()!==digest.toLowerCase()) throw new Error("Same versionCode has a different APK digest; refusing replacement.");

  const history=candidates.sort((a,b)=>compare(b,a)).map(r=>({
    packageName:"com.palapa.toserba.group",tag:r.tag_name,version:parseTag(r.tag_name).versionName,
    releaseDate:r.published_at||"",notes:r.body||r.name||"Pembaruan AsetTrack Group."
  }));
  const samePublishedApk = code===oldCode && String(current.sha256).toLowerCase()===digest.toLowerCase();
  const notes=String(samePublishedApk && current.releaseNotes
      ? current.releaseNotes
      : (release.body||("AsetTrack Group "+release.tag_name)))
    .replace(/\$\s*\{\s*VERSION_NAME\s*\}/g,version).replace(/\$\s*\{\s*VERSION_CODE\s*\}/g,String(code))
    .replace(/\{\s*VERSION_NAME\s*\}/g,version).replace(/\{\s*VERSION_CODE\s*\}/g,String(code));
  if (/\$?\s*\{\s*VERSION_(?:NAME|CODE)\s*\}/i.test(notes)) throw new Error("Unresolved version placeholder in release notes.");
  const manifest={appId:"group",packageName:"com.palapa.toserba.group",versionCode:code,versionName:version,
    apkUrl:asset.browser_download_url,sha256:digest.toUpperCase(),releaseNotes:notes,
    releaseDate:release.published_at||"",fileSize:Number(asset.size)||0,fileSizeBytes:Number(asset.size)||0,history};
  if (!manifest.fileSize) throw new Error("APK file size invalid.");
  fs.mkdirSync("public/updates",{recursive:true});
  fs.writeFileSync("public/updates/latest.json",JSON.stringify(manifest,null,2)+"\n");
  console.log("Verified "+release.tag_name+" | versionCode="+code+" | bytes="+manifest.fileSize+" | SHA-256="+manifest.sha256);
}
main().catch(e=>{console.error("GROUP RELEASE VALIDATION FAILED:",e);process.exit(1);});
