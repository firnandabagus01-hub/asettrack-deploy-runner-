(()=>{"use strict";
const $=id=>document.getElementById(id),views=[...document.querySelectorAll("[data-view]")],nav=[...document.querySelectorAll(".nav")];
const titles={dashboard:"Dashboard",android:"AsetTrack Android",website:"AsetTrack Website",build:"Build Center",code:"Code Studio",generator:"Generator",staging:"Staging",ai:"AI Assistant",backup:"Backup & Restore",security:"Security",activity:"Activity Log",team:"Account & Team",release:"Release Center"};
let session=null,toastTimer=null;
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),3000)}
function closeMenu(){$("sidebar").classList.remove("open");$("scrim").classList.remove("show");$("menu").setAttribute("aria-expanded","false")}

const plainLanguageGuides={
 dashboard:{intro:"Halaman utama untuk melihat keadaan DevStudio dan memilih pekerjaan. Mulai dari sini jika belum tahu menu mana yang harus dibuka.",steps:["Periksa ringkasan proyek dan status sumber.","Pilih AsetTrack Android atau Website untuk melihat proyek.","Buka Backup & Restore untuk memeriksa source dan cadangannya.","Lanjutkan ke Code Studio atau Build Center hanya jika status mengizinkan."],terms:"Source = kumpulan file asli proyek. B2 = tempat penyimpanan utama di cloud. Status terkunci berarti fitur belum siap atau belum aman digunakan.",buttons:{"Buka proyek":"Membuka ruang kerja proyek Android atau Website.","Lihat workspace":"Membuka rincian proyek yang dipilih.","Lihat kebijakan keamanan":"Menjelaskan aturan dan batas keamanan."}},
 android:{intro:"Tempat melihat source dan kesiapan aplikasi Android AsetTrack. Halaman ini tidak langsung mengubah aplikasi yang sedang dipakai pengguna.",steps:["Periksa apakah source Android terbaca dari B2.","Pilih file yang ingin diperiksa melalui Code Studio.","Buat perubahan sebagai revisi baru; source utama tidak ditimpa.","Tunggu pemeriksaan dan pengujian sebelum membuat APK."],terms:"APK = file aplikasi Android yang bisa dipasang. Revisi = satu versi perubahan yang disimpan terpisah. Read-only = hanya boleh dibaca, tidak boleh diubah.",buttons:{"Periksa source B2":"Membaca daftar file dari penyimpanan utama tanpa mengubahnya."}},
 website:{intro:"Tempat memeriksa source website AsetTrack dan kesiapan pembaruan website.",steps:["Periksa source website yang tersimpan di B2.","Lihat atau edit file melalui Code Studio sebagai perubahan baru.","Jalankan pemeriksaan dan Website Staging setelah fasilitas siap.","Publikasi ke website utama hanya setelah persetujuan khusus."],terms:"Staging = tempat uji coba terpisah dari website utama. Production = website yang benar-benar digunakan pelanggan.",buttons:{"Periksa source B2":"Memeriksa daftar file website yang tersimpan."}},
 build:{intro:"Tempat meminta DevStudio membuat file hasil jadi, seperti APK Android atau paket website. Saat ini proses masih dibatasi sampai pemeriksa otomatis siap.",steps:["Pilih proyek dan versi source yang sudah lolos pemeriksaan.","Pilih jenis hasil dan lingkungan uji.","Kirim permintaan; sistem mencatatnya dalam antrean.","Unduh hasil hanya setelah proses berhasil dan file diperiksa."],terms:"Build = proses mengubah source menjadi file siap diuji. Runner = komputer otomatis yang menjalankan build. Antrean = daftar pekerjaan yang menunggu giliran.",buttons:{"Masukkan ke antrean":"Mengirim permintaan build jika semua syarat keamanan terpenuhi."}},
 code:{intro:"Tempat membaca dan menyiapkan perubahan kode tanpa menimpa source utama.",steps:["Pilih proyek dan file yang ingin dibuka.","Buat perubahan pada salinan kerja, bukan source utama.","Periksa perbandingan sebelum dan sesudah perubahan.","Simpan sebagai revisi baru dan minta pemeriksaan."],terms:"Patch = paket perubahan kecil. Diff = perbandingan baris sebelum dan sesudah. Immutable = versi yang sudah disimpan tidak ditimpa.",buttons:{"Buka file":"Membuka file source untuk diperiksa atau diedit.","Simpan perubahan":"Menyimpan perubahan sebagai versi baru, bukan mengganti source utama."}},
 generator:{intro:"Pembuat dokumen bantu dari pola yang sudah disiapkan. Hasilnya hanya pratinjau dan tidak otomatis masuk ke source proyek.",steps:["Pilih jenis dokumen.","Isi nama proyek dan penjelasan singkat.","Tekan Buat preview untuk melihat hasil.","Salin hasil jika sesuai; source proyek tidak berubah."],terms:"Preview = pratinjau hasil sebelum disimpan. Template = pola dokumen siap pakai.",buttons:{"Buat preview":"Membuat pratinjau dokumen berdasarkan pilihan dan isian Anda."}},
 staging:{intro:"Tempat mencoba hasil perubahan sebelum digunakan sungguhan. Pengujian di sini terpisah dari sistem aktif.",steps:["Pastikan versi source dan hasil build sudah diperiksa.","Jalankan pengujian pada Staging saat gerbangnya dibuka.","Periksa hasil pengujian dan catat masalah.","Setujui hasil sebelum kandidat rilis disiapkan."],terms:"Staging = tempat latihan/pengujian. Production = sistem aktif. Gerbang = syarat wajib sebelum langkah berikutnya.",buttons:{"Jalankan pengujian":"Hanya aktif jika syarat keamanan dan runner sudah lulus."}},
 ai:{intro:"Asisten percakapan untuk bertanya, meminta penjelasan, atau menyusun rencana. AI tidak otomatis membaca atau mengubah source proyek.",steps:["Tulis pertanyaan atau tugas dengan bahasa biasa.","Tambahkan materi jika diperlukan; jangan tempel password atau token.","Baca jawaban dan periksa kembali hal penting.","Berikan persetujuan setiap kali sebelum materi dikirim ke layanan AI."],terms:"AI = asisten berbasis kecerdasan buatan. Materi tambahan = teks yang Anda tempel sendiri untuk dibahas.",buttons:{"Kirim ke AI":"Mengirim pertanyaan dan materi yang Anda setujui ke layanan AI.","Bersihkan percakapan":"Membersihkan tampilan percakapan dari halaman."}},
 backup:{intro:"Tempat memastikan source utama dan salinan cadangan tetap aman. B2 adalah sumber utama; Dropbox adalah salinan cadangan terpisah.",steps:["Periksa status source utama B2 dan sidik jari file (SHA-256).","Daftarkan revisi awal jika belum pernah berhasil.","Unduh snapshot B2 untuk membuat salinan cadangan Dropbox.","Gunakan permintaan pemulihan hanya jika benar-benar ingin memulihkan versi tertentu."],terms:"Backup = salinan cadangan. Restore = memulihkan file dari cadangan. SHA-256 = sidik jari digital untuk memastikan file tidak berubah. Manifest = daftar identitas versi source.",buttons:{"Muat ulang":"Meminta status terbaru dari server.","Validasi & daftarkan revisi awal dari B2":"Memeriksa source B2 dan mendaftarkan versi Android serta Website; tidak menjalankan pemulihan.","Unduh snapshot B2 terenkripsi terbaru":"Mengunduh salinan source utama dalam bentuk terenkripsi.","Ajukan permintaan restore":"Mengajukan pemulihan versi yang dipilih; bukan untuk mendaftarkan source."}},
 security:{intro:"Pusat pemeriksaan keamanan dan kesiapan layanan. Status ini menjelaskan mengapa fitur tertentu masih dikunci.",steps:["Periksa koneksi login, database, penyimpanan, dan runner.","Pastikan batas gratis dan biaya tetap dipatuhi.","Jangan aktifkan fitur yang belum terverifikasi.","Production tetap terkunci sampai semua pemeriksaan dan persetujuan selesai."],terms:"Feature flag = sakelar untuk mengaktifkan fitur. Verifier = pemeriksa otomatis. Default-deny = fitur ditolak sampai terbukti aman.",buttons:{"Periksa status":"Memuat ulang informasi pemeriksaan keamanan."}},
 activity:{intro:"Riwayat tindakan di DevStudio. Gunakan halaman ini untuk mengetahui apa yang terjadi dan kapan.",steps:["Pilih proyek jika tersedia.","Periksa urutan aktivitas dan waktu.","Buka rincian untuk memahami tindakan yang tercatat.","Riwayat adalah catatan pemeriksaan, bukan tombol untuk mengubah source."],terms:"Activity Log = buku catatan otomatis. Audit = pemeriksaan jejak tindakan.",buttons:{"Muat ulang":"Meminta riwayat terbaru dari server."}},
 release:{intro:"Tempat meninjau hasil yang sudah diuji sebelum dipublikasikan. Publikasi ke pengguna tidak dilakukan otomatis.",steps:["Pastikan build dan pengujian Staging lulus.","Periksa file hasil dan sidik jari digitalnya.","Minta pemeriksaan serta persetujuan terpisah.","Publikasikan hanya setelah semua gerbang lulus."],terms:"Release = versi yang siap dibagikan. Artifact = file hasil build. Rollback = kembali ke versi sebelumnya yang aman.",buttons:{"Muat ulang":"Memuat ulang daftar kandidat rilis."}}
};
function renderPlainLanguageGuide(page){
 const section=document.querySelector('[data-view="'+page+'"]');if(!section)return;
 const guide=plainLanguageGuides[page];if(!guide)return;
 let panel=section.querySelector('[data-plain-guide]');
 if(!panel){panel=element("details","plain-guide");panel.dataset.plainGuide="true";const anchor=section.querySelector(".page-title")||section.querySelector(".hero")||section.firstElementChild;if(anchor)anchor.after(panel);else section.prepend(panel)}
 panel.replaceChildren();
 const summary=element("summary","plain-guide-summary");
 summary.append(element("span","plain-guide-icon","?"),element("b","","Bantuan & cara menggunakan halaman ini"),element("span","plain-guide-hint","Buka jika diperlukan"));
 panel.append(summary);
 const body=element("div","plain-guide-body");
 body.append(element("p","plain-guide-intro",guide.intro));
 const columns=element("div","plain-guide-columns");
 const flow=element("div","plain-guide-block");flow.append(element("h3","","Langkah penggunaan"));const ol=element("ol","plain-guide-steps");guide.steps.forEach(step=>ol.append(element("li","",step)));flow.append(ol);columns.append(flow);
 const terms=element("div","plain-guide-block");terms.append(element("h3","","Istilah penting"),element("p","",guide.terms));columns.append(terms);
 body.append(columns);panel.append(body);
}
function navigate(page){if(page==="team"&&!session?.is_owner&&!session?.permissions?.includes("team.read"))page="dashboard";if(!titles[page])page="dashboard";views.forEach(v=>{const active=v.dataset.view===page;v.classList.toggle("active",active);v.setAttribute("aria-hidden",String(!active))});nav.forEach(n=>{const active=n.dataset.page===page;n.classList.toggle("active",active);if(active)n.setAttribute("aria-current","page");else n.removeAttribute("aria-current")});$("crumb").textContent=titles[page];document.title=titles[page]+" Â· PALAPA DevStudio";history.replaceState(null,"","#"+page);renderPlainLanguageGuide(page);closeMenu();$("content").focus({preventScroll:true});window.scrollTo({top:0,behavior:"smooth"})}
async function loadSession(){try{const response=await fetch("/whoami",{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}});if(!response.ok)throw Error("NO_SESSION");const data=await response.json();if(!data.authenticated||!data.csrf_token||!data.expires_at)throw Error("INVALID_SESSION");session=data;const teamNav=$("team-nav");if(teamNav)teamNav.hidden=!(data.is_owner||data.permissions?.includes("team.read"));const invitePanel=$("team-invite-panel");if(invitePanel)invitePanel.hidden=!(data.is_owner||data.permissions?.includes("team.invite"));const email=String(data.email||"Akun PALAPA");$("email").textContent=email;$("avatar").textContent=(email[0]||"P").toUpperCase();$("role").textContent=String(data.role||"viewer").replaceAll("_"," ");$("today").textContent=new Intl.DateTimeFormat("id-ID",{weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(new Date());const page=location.hash.slice(1);navigate(titles[page]?page:"dashboard");loadWorkspaceData();loadSecurityStatus()}catch{location.replace("/login")}}
async function logout(){const button=$("logout");if(!session)return location.replace("/login");button.disabled=true;try{const response=await fetch("/logout",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"x-csrf-token":session.csrf_token}});if(!response.ok)throw Error("LOGOUT_FAILED");session=null;location.replace("/login")}catch{button.disabled=false;toast("Tidak dapat mengakhiri sesi. Periksa koneksi lalu coba kembali.")}}

const workspaceState={projects:[],loadedProjects:[],jobs:new Map(),revisions:new Map(),events:new Map(),eventCursors:new Map(),releaseCandidates:new Map(),codeChanges:new Map(),restoreRequests:new Map(),selectedProject:"all",api:"pending"};
let sourceRegistrationStatus="Belum dijalankan. Source utama tetap read-only; proses ini hanya menulis manifest immutable dan metadata revisi ke prefix workspace.";
function element(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=String(text);return node}
function sourceProjectForPath(path){
  const android=/^ANDROID\//i.test(String(path));
  const matcher=android?/(?:android|mobile|group)/i:/(?:web|website)/i;
  return workspaceState.loadedProjects.find(project=>matcher.test(project.slug+" "+project.display_name))||null;
}
function sourceRevisionQueryForPath(path){
  const project=sourceProjectForPath(path);
  if(!project)return "";
  const revision=(workspaceState.revisions.get(project.slug)||[]).find(item=>item.source_validated===true);
  if(!revision)return "";
  return "&project_slug="+encodeURIComponent(project.slug)+"&revision_id="+encodeURIComponent(revision.revision_id);
}
function sourceRevisionQueryForProject(project){
  if(!project)return "";
  const revision=(workspaceState.revisions.get(project.slug)||[]).find(item=>item.source_validated===true);
  return revision?"?project_slug="+encodeURIComponent(project.slug)+"&revision_id="+encodeURIComponent(revision.revision_id):"";
}
function simpleLineDiff(before,after){
  const oldLines=String(before??"").split("\n"),newLines=String(after??"").split("\n");
  let prefix=0;while(prefix<oldLines.length&&prefix<newLines.length&&oldLines[prefix]===newLines[prefix])prefix++;
  let suffix=0;while(suffix<oldLines.length-prefix&&suffix<newLines.length-prefix&&oldLines[oldLines.length-1-suffix]===newLines[newLines.length-1-suffix])suffix++;
  return [
    ...oldLines.slice(0,prefix).map(line=>"  "+line),
    ...oldLines.slice(prefix,oldLines.length-suffix).map(line=>"- "+line),
    ...newLines.slice(prefix,newLines.length-suffix).map(line=>"+ "+line),
    ...oldLines.slice(oldLines.length-suffix).map(line=>"  "+line)
  ].join("\n");
}
function workspacePanel(view,title,description){
  const section=document.querySelector('[data-view="'+view+'"]');if(!section)return null;
  let panel=section.querySelector('[data-live-panel]');
  if(!panel){panel=element("section","live-panel");panel.dataset.livePanel="true";const heading=section.querySelector(".page-title");if(heading)heading.after(panel);else section.prepend(panel)}
  panel.replaceChildren();const head=element("div","live-panel-head");head.append(element("div","live-kicker","LIVE WORKSPACE DATA"),element("h2","",title),element("p","",description));panel.append(head);return panel;
}
function appendRows(panel,rows,emptyText){
  if(!panel)return;
  const list=element("div","live-list");
  if(!rows.length){list.append(element("p","live-empty",emptyText))}
  else for(const row of rows){const item=element("article","live-row");item.append(element("b","",row.title||"?"),element("span","",row.detail||""));list.append(item)}
  panel.append(list);
}
function apiFailureMessage(error){
  const code=String(error?.code||error?.message||"request_failed").replace(/[^a-zA-Z0-9_.-]/g,"_").slice(0,100);
  if(error?.status===503)return "API masih terkunci atau layanan review belum tersedia (503 · "+code+"). Tidak ada data simulasi dan tidak ada keputusan yang disimpan.";
  if(error?.status===429)return "Batas permintaan tercapai (429 · "+code+"). Coba lagi setelah beberapa saat.";
  if(error?.status===401)return "Sesi tidak valid (401). Silakan masuk kembali.";
  if(error?.status===403)return "Izin review ditolak (403 · "+code+"). Periksa role akun dan keanggotaan proyek.";
  if(error?.status===404)return "Patch tidak ditemukan atau bukan berstatus submitted (404 · "+code+").";
  if(error?.status===409)return "Status patch berubah atau sudah diproses (409 · "+code+"). Muat ulang antrean review.";
  if(Number.isInteger(error?.status))return "Review gagal (HTTP "+error.status+" · "+code+"). Tidak ada keputusan yang diasumsikan berhasil.";
  return "Koneksi ke layanan review gagal ("+code+"). Tidak ada keputusan yang diasumsikan berhasil.";
}
async function apiPost(path,payload){
  const response=await fetch(path,{method:"POST",credentials:"same-origin",cache:"no-store",
    headers:{"content-type":"application/json","accept":"application/json","x-csrf-token":session?.csrf_token||""},
    body:JSON.stringify(payload)});
  if(response.status===401){location.replace("/login");throw Object.assign(Error("unauthorized"),{status:401})}
  let data={};try{data=await response.json()}catch{}
  if(!response.ok)throw Object.assign(Error(data.error||"request_failed"),{status:response.status,code:data.error||"request_failed",missing:Array.isArray(data.missing)?data.missing:[]});
  return data;
}
function renderBuildRequestForm(panel){
  if(!panel)return;
  const form=element("form","build-request");
  const heading=element("h3","","Buat permintaan build");
  const note=element("p","live-empty","Build Center memeriksa source B2, capsule dependency, dan sandbox sebelum membuat antrean.");
  const dispatchPanel=element("div","build-dispatch");
  form.append(heading,note);
  const canRequest=["operator","admin"].includes(session?.role);
  const eligible=workspaceState.projects.filter(project=>
    canRequest&&["operator","admin"].includes(project.role)&&
    ["asettrack-website","asettrack-android"].includes(project.slug));
  const field=(labelText,control)=>{
    const wrap=element("label","build-field");
    wrap.append(element("span","",labelText),control);
    return wrap;
  };
  const project=element("select","build-control");
  for(const item of eligible){const option=element("option","",projectLabel(item));option.value=item.slug;project.append(option)}
  const revision=element("select","build-control");
  const target=element("select","build-control");
  const websiteOption=element("option","","Website · Staging");websiteOption.value="website";target.append(websiteOption);
  const androidOption=element("option","","Android Group · menunggu capsule dan sandbox terverifikasi");
  androidOption.value="android-group";androidOption.disabled=true;target.append(androidOption);
  const environment=element("select","build-control");
  const stagingOption=element("option","","Staging");stagingOption.value="staging";environment.append(stagingOption);
  const developmentOption=element("option","","Development · belum ada workflow terisolasi");
  developmentOption.value="development";developmentOption.disabled=true;environment.append(developmentOption);
  const submit=element("button","button-primary","Masukkan ke antrean");
  submit.type="submit";
  const refreshTarget=()=>{
    const rows=workspaceState.revisions.get(project.value)||[];
    const selected=rows.find(item=>item.revision_id===revision.value);
    const isAndroid=project.value==="asettrack-android";
    const androidReady=!!(selected?.verified===true&&selected?.android_capsule_verified===true&&selected?.android_sandbox_image_verified===true);
    websiteOption.disabled=isAndroid;
    androidOption.disabled=!isAndroid||!androidReady;
    androidOption.textContent=androidReady
      ?"Android Group · siap staging"
      :"Android Group · menunggu capsule dan sandbox terverifikasi";
    target.value=isAndroid?"android-group":"website";
    if(isAndroid){
      if(!selected||selected.verified!==true)
        note.textContent="Revisi Android belum memiliki attestation source SHA-256 yang cocok.";
      else if(selected.android_capsule_verified!==true)
        note.textContent="Source B2 terverifikasi. Build tetap terkunci sampai dependency capsule tersimpan di B2 dan lolos read-back SHA-256.";
      else if(selected.android_sandbox_image_verified!==true)
        note.textContent="Dependency capsule terverifikasi. Build menunggu attestation sandbox Android JDK 21 / API 36 yang dipin digest.";
      else
        note.textContent="Android Group Staging siap antre untuk revisi ini. Worker akan memeriksa ulang capsule, image attestation, OIDC, dan identitas B2.";
    }else{
      note.textContent=selected?.verified===true
        ?"Website Staging tersedia untuk revisi B2 terverifikasi; Worker memeriksa ulang source immutable dan attestation sebelum antrean dibuat."
        :"Pilih revisi Website dengan attestation source SHA-256 yang cocok.";
    }
    submit.disabled=!canRequest||eligible.length===0||selected?.verified!==true||(isAndroid&&!androidReady);
  };
  const refreshRevisions=()=>{
    revision.replaceChildren();
    const rows=workspaceState.revisions.get(project.value)||[];
    const verifiedRows=rows.filter(item=>item.verified===true);
    const isAndroid=project.value==="asettrack-android";
    for(const item of rows){
      let state=item.verified===true?"BUILD VERIFIED":item.source_validated===true?"B2 SOURCE VALIDATED · BUILD LOCKED":"BELUM DIVERIFIKASI";
      if(isAndroid&&item.verified===true){
        state=item.android_capsule_verified!==true?"B2 SOURCE VERIFIED · CAPSULE MENUNGGU":
          item.android_sandbox_image_verified!==true?"CAPSULE VERIFIED · SANDBOX MENUNGGU":"ANDROID BUILD READY";
      }
      const option=element("option","",item.revision_id+" · "+String(item.source_sha256||"").slice(0,12)+" · "+state);
      option.value=item.revision_id;
      option.disabled=item.verified!==true;
      revision.append(option);
    }
    const firstVerified=rows.find(item=>item.verified===true);
    if(firstVerified)revision.value=firstVerified.revision_id;
    revision.disabled=verifiedRows.length===0;
    refreshTarget();
  };
  project.addEventListener("change",refreshRevisions);
  revision.addEventListener("change",refreshTarget);
  refreshRevisions();
  if(!canRequest)note.textContent="Akun ini belum memiliki peran operator/admin DevStudio.";
  else if(!eligible.length)note.textContent="Belum ada proyek Website atau Android dengan peran operator/admin yang dapat membuat build.";
  form.append(field("Proyek",project),field("Revisi immutable",revision),field("Target",target),field("Lingkungan",environment),submit,dispatchPanel);
  form.addEventListener("submit",async event=>{
    event.preventDefault();
    if(submit.disabled||!project.value||!revision.value)return;
    submit.disabled=true;submit.textContent="Mengirim…";
    const android=target.value==="android-group";
    const label=android?"Android Group Staging":"Website Staging";
    try{
      const result=await apiPost("/api/v1/projects/"+encodeURIComponent(project.value)+"/jobs",{
        revision_id:revision.value,target:target.value,environment:environment.value
      });
      toast("Permintaan "+label+" tercatat: "+result.job.job_id);
      await loadWorkspaceData();
      const activeDispatchPanel=document.querySelector(".build-dispatch")||dispatchPanel;
      activeDispatchPanel.replaceChildren(element("h4","",label+" · "+(result.source==="b2"?"B2 queue":"legacy intake")));
      const jobLine=element("p","build-dispatch-id","Job ID: "+result.job.job_id);
      activeDispatchPanel.append(jobLine);
      if(result.dispatch==="queued_for_runner_poll"){
        activeDispatchPanel.append(element("p","live-empty","Permintaan sudah tercatat. Runner mengambil antrean otomatis setiap 5 menit; source immutable tidak diubah."));
      }else{
        activeDispatchPanel.append(element("p","live-empty","Permintaan legacy tercatat. Jalur ini memerlukan dispatch workflow manual."));
        if(result.claim_id)activeDispatchPanel.append(element("p","build-dispatch-id","Source claim ID: "+result.claim_id));
      }
      const workflowLink=element("a","button-secondary","Pantau workflow "+label+" di GitHub");
      workflowLink.href="https://github.com/firnandabagus01-hub/asettrack-deploy-runner-/actions/workflows/"+(result.workflow||(android?"devstudio-b2-android-staging.yml":"devstudio-b2-website-staging.yml"));
      workflowLink.target="_blank";workflowLink.rel="noopener noreferrer";
      activeDispatchPanel.append(workflowLink);
    }catch(error){toast(apiFailureMessage(error))}
    finally{submit.textContent="Masukkan ke antrean";refreshTarget()}
  });
  panel.append(form);
}

async function apiGet(path){
  const response=await fetch(path,{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}});
  if(response.status===401){location.replace("/login");throw Object.assign(Error("unauthorized"),{status:401})}
  let data={};try{data=await response.json()}catch{}
  if(!response.ok)throw Object.assign(Error(data.error||"request_failed"),{status:response.status});
  return data;
}
async function apiPatch(path,payload){
  const response=await fetch(path,{method:"PATCH",credentials:"same-origin",cache:"no-store",
    headers:{"content-type":"application/json","accept":"application/json","x-csrf-token":session?.csrf_token||""},
    body:JSON.stringify(payload)});
  if(response.status===401){location.replace("/login");throw Object.assign(Error("unauthorized"),{status:401})}
  let data={};try{data=await response.json()}catch{}
  if(!response.ok)throw Object.assign(Error(data.error||"request_failed"),{status:response.status});
  return data;
}
async function loadTeam(){
  const root=$("team-account-list");if(!root)return;
  root.replaceChildren(element("p","live-empty","Memuat daftar akun…"));
  try{
    const data=await apiGet("/api/v1/team/accounts"),accounts=Array.isArray(data.accounts)?data.accounts:[],canManageTeam=session?.is_owner||session?.role==="admin"||session?.permissions?.includes("team.manage");
    root.replaceChildren();
    if(!accounts.length){root.append(element("p","live-empty","Belum ada akun terdaftar di D1."));return}
    for(const account of accounts){
      const card=element("article","panel"),head=element("div","project-head"),identity=element("div");
      identity.append(element("b","",account.display_name||account.email),element("p","live-empty",account.email));
      const state=element("span","",String(account.status||"unknown").toUpperCase());
      head.append(identity,state);card.append(head);
      card.append(element("p","live-empty","Peran: "+account.role+" · UID: "+account.user_id));
      if(Array.isArray(account.permissions))card.append(element("p","live-empty","Izin operasional: "+account.permissions.join(", ")));
      if(account.status!=="active"&&canManageTeam){
        const approve=element("button","live-refresh","Setujui & aktifkan");
        approve.type="button";approve.addEventListener("click",async()=>{approve.disabled=true;try{await apiPatch("/api/v1/team/accounts/"+encodeURIComponent(account.user_id),{status:"active"});toast("Akun diaktifkan.");await loadTeam()}catch(error){toast("Gagal mengaktifkan akun: "+String(error.message||"request_failed"))}finally{approve.disabled=false}});
        card.append(approve);
      }else if(account.status==="active"&&canManageTeam&&account.role!=="owner"&&account.user_id!==session?.uid){
        const suspend=element("button","live-refresh","Tangguhkan akun");
        suspend.type="button";suspend.addEventListener("click",async()=>{if(!confirm("Tangguhkan akses akun "+account.email+"?"))return;suspend.disabled=true;try{await apiPatch("/api/v1/team/accounts/"+encodeURIComponent(account.user_id),{status:"suspended"});toast("Akses akun ditangguhkan.");await loadTeam()}catch(error){toast("Gagal menangguhkan akun: "+String(error.message||"request_failed"))}finally{suspend.disabled=false}});
        card.append(suspend);
      }
      if(session?.is_owner&&account.role!=="owner"){
        const roleSelect=element("select","live-refresh");for(const role of ["technician","admin"]){const option=element("option","",role);option.value=role;roleSelect.append(option)}roleSelect.value=account.role;
        const saveRole=element("button","live-refresh","Simpan peran");saveRole.type="button";saveRole.addEventListener("click",async()=>{saveRole.disabled=true;try{await apiPatch("/api/v1/team/accounts/"+encodeURIComponent(account.user_id),{role:roleSelect.value});toast("Peran akun diperbarui.");await loadTeam()}catch(error){toast("Gagal mengubah peran: "+String(error.message||"request_failed"))}finally{saveRole.disabled=false}});
        card.append(roleSelect,saveRole);
      }
      if(session?.is_owner){
        const permissionLabel=element("label","","Override izin (JSON; true=aktif, false=nonaktif)");
        const permissionInput=element("textarea","live-refresh");permissionInput.rows=4;permissionInput.value=JSON.stringify(account.permission_overrides||{},null,2);
        const savePermissions=element("button","live-refresh","Simpan override izin");savePermissions.type="button";
        savePermissions.addEventListener("click",async()=>{let overrides;try{overrides=JSON.parse(permissionInput.value);if(!overrides||typeof overrides!=="object"||Array.isArray(overrides))throw Error("Format harus objek JSON")}catch(error){toast("JSON izin tidak valid: "+String(error.message));return}
          savePermissions.disabled=true;try{await apiPatch("/api/v1/team/accounts/"+encodeURIComponent(account.user_id),{permission_overrides:overrides});toast("Override izin disimpan.");await loadTeam()}catch(error){toast("Gagal menyimpan izin: "+String(error.message||"request_failed"))}finally{savePermissions.disabled=false}});
        card.append(permissionLabel,permissionInput,savePermissions);
      }
      root.append(card);
    }
  }catch(error){root.replaceChildren(element("p","live-empty","Daftar akun belum dapat dimuat: "+String(error.message||"service_unavailable")))}
}
$("team-refresh")?.addEventListener("click",loadTeam);
$("team-invite-create")?.addEventListener("click",async()=>{
  const button=$("team-invite-create"),email=$("team-invite-email")?.value.trim().toLowerCase(),output=$("team-invite-result");
  if(!email){if(output)output.textContent="Masukkan email teknisi.";return}
  button.disabled=true;if(output)output.textContent="Membuat undangan aman…";
  try{
    const data=await apiPost("/api/v1/team/invites",{email,role:"technician"});
    const link=location.origin+"/login?invite="+encodeURIComponent(data.invite.token);
    if(output){output.replaceChildren(element("span","","Undangan siap. Kirim tautan ini hanya kepada pemilik email tujuan: "),element("a","","Buka tautan undangan"));const anchor=output.querySelector("a");anchor.href=link;anchor.target="_blank";anchor.rel="noopener noreferrer"}
    toast("Undangan teknisi berhasil dibuat.");
  }catch(error){if(output)output.textContent="Gagal membuat undangan: "+String(error.message||"request_failed")}
  finally{button.disabled=false}
});
function renderWorkspaceFailure(error){
  workspaceState.api="locked";
  const message=apiFailureMessage(error);
  for(const view of ["dashboard","android","website","build","code","generator","staging","backup","activity","release"]){
    const panel=workspacePanel(view,"Koneksi metadata belum aktif",message);
    if(panel)panel.dataset.state="locked";
    if(view==="backup" && panel){
      const actions=element("div","backup-actions");
      const refresh=element("button","button-secondary","Muat ulang status");
      refresh.type="button";
      refresh.addEventListener("click",async()=>{
        refresh.disabled=true;refresh.textContent="Memuat…";
        try{await loadWorkspaceData()}finally{refresh.disabled=false;refresh.textContent="Muat ulang status"}
      });
      actions.append(refresh);
      if(session?.role==="admin"){
        const snapshot=element("a","button-secondary","Unduh snapshot terenkripsi");
        snapshot.href="/api/v1/admin/source-vault/download";
        snapshot.download="CURRENT-source-bundle-sanitized-20261217T080614Z-50006674928.enc";
        snapshot.rel="noreferrer";
        actions.append(snapshot);
      }
      panel.append(actions);
      if(session?.role==="admin"){
        panel.append(element("p","backup-lock-note","Pendaftaran revisi B2 dan pemulihan memerlukan koneksi metadata aktif. Source B2 tetap aman dan tidak disentuh selama API terkunci."));
        const restoreForm=element("section","restore-request-form restore-locked");
        restoreForm.append(element("h3","","Pemulihan source (Restore)"));
        restoreForm.append(element("p","live-empty","Belum ada daftar revisi dari D1, sehingga target pemulihan belum dapat dipilih. Tidak ada file yang akan ditimpa."));
        const revisionSelect=element("select","build-control");revisionSelect.disabled=true;
        const placeholder=element("option","","Daftar revisi tersedia setelah metadata aktif");placeholder.value="";revisionSelect.append(placeholder);
        const restoreButton=element("button","button-secondary","Ajukan permintaan restore");restoreButton.type="button";restoreButton.disabled=true;
        restoreForm.append(revisionSelect,restoreButton);
        restoreForm.append(element("p","restore-locked-hint","Terkunci · tombol akan aktif setelah koneksi metadata, daftar revisi, dan pemeriksaan izin tersedia."));
        panel.append(restoreForm);
      }
    }
  }
}
function dateLabel(value){if(!value)return "Waktu belum tersedia";const date=new Date(value);return Number.isNaN(date.getTime())?String(value):new Intl.DateTimeFormat("id-ID",{dateStyle:"medium",timeStyle:"short"}).format(date)}
function projectLabel(project){return project.display_name||project.slug}
function addProjectControls(panel){
  if(!panel)return;
  const controls=element("div","live-controls");
  const label=element("label","live-control-label","Filter proyek");
  const select=element("select","live-project-select");
  select.setAttribute("aria-label","Filter data berdasarkan proyek");
  const all=element("option","", "Semua proyek");all.value="all";select.append(all);
  for(const project of workspaceState.loadedProjects){const option=element("option","",projectLabel(project));option.value=project.slug;select.append(option)}
  if(!workspaceState.loadedProjects.some(project=>project.slug===workspaceState.selectedProject))workspaceState.selectedProject="all";
  select.value=workspaceState.selectedProject;
  select.addEventListener("change",()=>{workspaceState.selectedProject=select.value;renderWorkspaceData()});
  label.append(select);
  const refresh=element("button","live-refresh","Muat ulang");
  refresh.type="button";refresh.addEventListener("click",async()=>{refresh.disabled=true;refresh.textContent="Memuat…";try{await loadWorkspaceData()}finally{refresh.disabled=false;refresh.textContent="Muat ulang"}});
  controls.append(label,refresh);panel.append(controls);
}
async function loadSecurityStatus(){
  const panel=workspacePanel("security","Status keamanan live","Ringkasan konfigurasi tanpa nilai rahasia atau detail akun penyedia.");
  try{
    const result=await apiGet("/api/v1/security/status");
    const rows=(result.checks||[]).map(item=>({title:item.id,detail:item.status}));
    appendRows(panel,rows,"Status keamanan belum tersedia.");
    if(session?.role==="admin"){
      const probe=element("button","button-secondary","Uji koneksi B2 Workspace (read-only)");
      const output=element("pre","live-empty","Belum diuji. Probe hanya membaca daftar nama file pada prefix workspace; tidak mengunggah atau mengubah source.");
      probe.type="button";
      probe.addEventListener("click",async()=>{
        probe.disabled=true;probe.textContent="Memeriksa B2…";output.textContent="Memvalidasi scope key dan koneksi B2…";
        try{
          const result=await apiPost("/api/v1/admin/workspace-vault/probe",{});
          output.textContent=JSON.stringify(result,null,2);
          toast("Koneksi B2 Workspace terverifikasi read-only.");
        }catch(error){output.textContent="Probe gagal: "+apiFailureMessage(error)+" ("+String(error.message||"unknown")+")"}
        finally{probe.disabled=false;probe.textContent="Uji ulang koneksi B2 Workspace"}
      });
      panel.append(probe,output);
    }
    panel.dataset.state="ready";
  }catch(error){
    appendRows(panel,[{title:"Status live belum tersedia",detail:apiFailureMessage(error)}],"");
    panel.dataset.state="locked";
  }
}

async function saveWorkspacePatch(path, beforeContent, afterContent, button) {
  if (afterContent === beforeContent) { toast("Tidak ada perubahan pada file."); return; }
  const expectedProject = path.startsWith("ANDROID/") ? /android|mobile|group/i : /web|website/i;
  const project = workspaceState.loadedProjects.find(item =>
    expectedProject.test(item.slug + " " + item.display_name) &&
    (workspaceState.revisions.get(item.slug) || []).some(revision => (revision.verified === true || revision.source_validated === true)));
  if (!project) { toast("Belum ada proyek dengan revisi terverifikasi."); return; }
  const revision = (workspaceState.revisions.get(project.slug) || []).find(item => item.verified === true || item.source_validated === true);
  if (!revision) { toast("Revisi dasar belum terverifikasi."); return; }
  button.disabled = true;
  const originalLabel = button.textContent;
  button.textContent = "Menyimpan patch…";
  try {
    const digest = async value => {
      const bytes = new TextEncoder().encode(value);
      const hash = await crypto.subtle.digest("SHA-256", bytes);
      return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, "0")).join("");
    };
    const created = await apiPost("/api/v1/projects/" + encodeURIComponent(project.slug) + "/code-changes", {
      base_revision_id: revision.revision_id,
      files: [{ path, operation: "modify", before_sha256: await digest(beforeContent), content: afterContent }]
    });
    await apiPost("/api/v1/projects/" + encodeURIComponent(project.slug) + "/code-changes/" +
      encodeURIComponent(created.change.change_id) + "/submit", {});
    toast("Patch tersimpan di B2 dan diajukan untuk review: " + created.change.change_id);
    // Refresh only the affected project's review queue. Reloading the entire
    // workspace fans out across up to 30 endpoints and can hit the Free-tier
    // rate limiter, leaving the newly submitted patch temporarily invisible.
    try {
      const refreshed = await apiGet("/api/v1/projects/" + encodeURIComponent(project.slug) + "/code-changes");
      workspaceState.codeChanges.set(project.slug, Array.isArray(refreshed.changes) ? refreshed.changes : []);
      renderWorkspaceData();
    } catch (refreshError) {
      console.warn("[DevStudio review queue refresh]", JSON.stringify({
        project: project.slug, status: refreshError?.status || 0,
        error: String(refreshError?.message || "refresh_failed").slice(0, 80)
      }));
      toast("Patch berhasil diajukan. Antrean review belum tersinkron; gunakan Muat ulang antrean, tanpa mengajukan patch lagi.");
    }
  } catch (error) {
    const detail = error.status === 503
      ? (error.missing && error.missing.length ? "Konfigurasi belum lengkap: " + error.missing.join(", ") : "Layanan penyimpanan patch belum tersedia (" + (error.code || "503") + ").")
      : error.status === 429 ? "Batas permintaan tercapai. Coba lagi sebentar."
      : error.code || error.message || "Terjadi kesalahan saat menyimpan patch.";
    toast("Patch belum tersimpan: " + detail);
  } finally {
    button.disabled = false;
    button.textContent = originalLabel;
  }
}
function addPatchControls(row, editor, path, originalContent) {
  editor.readOnly = false;
  editor.spellcheck = false;
  editor.setAttribute("aria-label", "Editor patch " + path);
  const save = element("button", "button-primary", "Simpan & ajukan patch untuk review");
  save.type = "button";
  save.addEventListener("click", () => saveWorkspacePatch(path, originalContent, editor.value, save));
  row.append(save);
}
async function validateB2SourceBundle(){
  const button=$("validate-b2-source"), output=$("b2-validation-result");
  if(!button||!output)return;
  if(session?.role!=="admin"){output.textContent="Akses khusus admin.";return}
  button.disabled=true;button.textContent="Memvalidasi…";
  output.textContent="Memeriksa bundle terenkripsi langsung dari B2. Source tidak dikirim ke browser.";
  try{
    const response=await fetch("/api/v1/admin/source-vault/validate-bundle",{
      method:"POST",credentials:"same-origin",cache:"no-store",
      headers:{accept:"application/json","x-csrf-token":session.csrf_token}
    });
    let data={};try{data=await response.json()}catch{}
    if(!response.ok){
      const messages={
        401:"Sesi admin tidak valid. Login ulang lalu coba lagi.",
        403:"Ditolak: periksa role admin dan sesi/CSRF.",
        422:data.error==="dvb2_authentication_failed"?"Passphrase B2 tidak cocok atau autentikasi bundle gagal.":data.error==="source_archive_rejected"?"Arsip ditolak pemeriksaan keamanan: "+String(data.reason||"alasan tidak tersedia")+"\n"+(Array.isArray(data.excludedCandidates)&&data.excludedCandidates.length?"Kandidat pengecualian ("+String(data.excludedCandidateCount||data.excludedCandidates.length)+"):\n"+data.excludedCandidates.map(item=>"- "+String(item.path||"?")+" ["+String(item.category||"review_required")+"]").join("\n")+(data.excludedCandidatesTruncated?"\n…daftar dibatasi 100 entri":""):(data.rejectedComponent?"Komponen: "+String(data.rejectedComponent).slice(0,120):"Nama komponen belum tersedia")):"Validasi gagal: "+String(data.error||"422"),
        429:"Terlalu banyak permintaan. Tunggu sebentar lalu coba lagi.",
        503:"Validasi gagal ("+String(data.error||"service_unavailable")+"). Source tidak diubah."
      };
      throw Error(messages[response.status]||("Validasi gagal: "+String(data.error||response.status)));
    }
    output.textContent=JSON.stringify(data,null,2);
  }catch(error){
    output.textContent=String(error?.message||"Validasi gagal. Tidak ada status sukses yang diasumsikan.");
  }finally{
    button.disabled=false;button.textContent="Validasi Source B2";
  }
}
async function loadWorkspaceData(){
  try{
    const result=await apiGet("/api/v1/projects");
    workspaceState.projects=Array.isArray(result.projects)?result.projects:[];
    workspaceState.loadedProjects=workspaceState.projects.slice(0,5);
    workspaceState.jobs.clear();workspaceState.revisions.clear();workspaceState.events.clear();workspaceState.eventCursors.clear();workspaceState.releaseCandidates.clear();workspaceState.codeChanges.clear();workspaceState.restoreRequests.clear();
    const jobsResults=[];
    // Bound fan-out to avoid exhausting free-tier API rate limits on a large workspace.
    for(const project of workspaceState.loadedProjects){
      const endpoints=[["jobs","/jobs"],["revisions","/revisions"],["events","/audit-events"],["releases","/release-candidates"],["changes","/code-changes"],["restores","/restore-requests"]];
      const settled=await Promise.allSettled(endpoints.map(([,suffix])=>apiGet("/api/v1/projects/"+encodeURIComponent(project.slug)+suffix)));
      const values={};
      settled.forEach((item,index)=>{
        const key=endpoints[index][0];
        if(item.status==="fulfilled") values[key]=item.value;
        else {values[key]=null;console.warn("[DevStudio workspace endpoint unavailable]",JSON.stringify({project:project.slug,endpoint:key,status:item.reason?.status||0,error:String(item.reason?.message||"request_failed").slice(0,80)}));}
      });
      jobsResults.push({project,jobs:values.jobs?.jobs||[],revisions:values.revisions?.revisions||[],events:values.events?.events||[],nextCursor:values.events?.next_cursor||null,releases:values.releases?.candidates||[],changes:values.changes?.changes||[],restoreRequests:values.restores?.restore_requests||[],failedEndpoints:endpoints.filter(([key])=>values[key]===null).map(([key])=>key)});
    }
    for(const item of jobsResults){workspaceState.jobs.set(item.project.slug,item.jobs);workspaceState.revisions.set(item.project.slug,item.revisions);workspaceState.events.set(item.project.slug,item.events);workspaceState.eventCursors.set(item.project.slug,item.nextCursor);workspaceState.releaseCandidates.set(item.project.slug,item.releases);workspaceState.codeChanges.set(item.project.slug,item.changes);workspaceState.restoreRequests.set(item.project.slug,item.restoreRequests)}
    workspaceState.api="ready";renderWorkspaceData();
    const failed=jobsResults.reduce((count,item)=>count+item.failedEndpoints.length,0);
    if(failed) toast("Workspace aktif; "+failed+" endpoint tambahan gagal dimuat. Proyek dan data yang berhasil tetap ditampilkan.");
  }catch(error){renderWorkspaceFailure(error)}
}
async function loadMoreAuditEvents(){
  const projects=workspaceState.projects.slice(0,5).filter(project=>workspaceState.eventCursors.get(project.slug));
  if(!projects.length)return;
  try{
    for(const project of projects){
      const cursor=workspaceState.eventCursors.get(project.slug);
      const page=await apiGet("/api/v1/projects/"+encodeURIComponent(project.slug)+"/audit-events?cursor="+encodeURIComponent(cursor));
      const current=workspaceState.events.get(project.slug)||[];
      workspaceState.events.set(project.slug,current.concat(page.events||[]));
      workspaceState.eventCursors.set(project.slug,page.next_cursor||null);
    }
    renderWorkspaceData();
  }catch(error){toast(apiFailureMessage(error))}
}

function addProjectSourceBrowser(panel,view){
  const prefix=view==="android"?"ANDROID/04_PRODUCTION_WORK/":"WEBSITE/02_WORKING/";
  const section=element("section","project-source-browser");
  const heading=element("h3","",view==="android"?"Source Android di B2":"Source Website di B2");
  const status=element("p","live-empty","Source utama B2 privat · belum dimuat · read-only.");
  const load=element("button","button-secondary","Muat source dari B2");load.type="button";
  const search=element("input","build-control");search.type="search";search.placeholder="Cari file source…";search.setAttribute("aria-label","Cari file source");search.disabled=true;
  const listing=element("div","live-list");
  let paths=[];
  const readable=path=>/\.(?:kt|kts|java|xml|gradle|pro|md|txt|js|jsx|ts|tsx|css|html|json|mjs|cjs|toml|yml|yaml|svg)$/i.test(path)&&
    !/(?:^|\/)(?:\.git|\.wrangler|node_modules|_BACKUP[^/]*|_DROPBOX_UPLOAD|backups?)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|local\.properties|google-services\.json|credentials\.json|service-account\.json|firebase-adminsdk\.json|keystore\.properties|gradle\.properties|[^/]+\.(?:bak|backup|old|orig)(?:\.[^/]*)?)$/i.test(path);
  const render=()=>{
    listing.replaceChildren();
    const query=search.value.trim().toLowerCase();
    const matches=paths.filter(path=>!query||path.toLowerCase().includes(query)).slice(0,200);
    if(!matches.length){listing.append(element("p","live-empty",paths.length?"Tidak ada file yang cocok.":"Belum ada daftar file."));return}
    for(const path of matches){
      const row=element("article","live-row");
      row.append(element("span","",path.slice(prefix.length)));
      if(readable(path)){
        const open=element("button","button-secondary","Buka isi");open.type="button";
        open.addEventListener("click",async()=>{
          open.disabled=true;open.textContent="Membaca…";
          try{
            const response=await fetch("/api/v1/admin/source-vault/file?path="+encodeURIComponent(path)+sourceRevisionQueryForPath(path),{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}});
            const result=await response.json().catch(()=>({}));
            if(!response.ok)throw Error(result.error||"source_file_read_failed");
            const content=element("textarea","build-control");content.readOnly=true;content.value=result.content;content.style.minHeight="18rem";content.style.width="100%";content.style.fontFamily="monospace";
            const close=element("button","button-secondary","Tutup isi");close.type="button";close.addEventListener("click",()=>{content.remove();close.remove()});
            row.append(close,content);status.textContent="File terbaca dari B2 · "+path+" · "+result.bytes+" byte · read-only. Perubahan dilakukan melalui Code Studio.";
          }catch(error){status.textContent="File belum dapat dibuka: "+String(error.message||"unknown")}
          finally{open.disabled=false;open.textContent="Buka isi"}
        });
        row.append(open);
      }else row.append(element("small","","Metadata saja · tipe file dibatasi"));
      listing.append(row);
    }
  };
  search.addEventListener("input",render);
  load.addEventListener("click",async()=>{
    load.disabled=true;load.textContent="Memuat…";status.textContent="Memeriksa SHA-256 dan membaca daftar source B2…";listing.replaceChildren();
    try{
      const response=await fetch("/api/v1/admin/source-vault/tree",{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw Error(data.error||"source_tree_read_failed");
      paths=(Array.isArray(data.paths)?data.paths:[]).filter(path=>String(path).startsWith(prefix));
      search.disabled=false;
      status.textContent="B2 terhubung · "+paths.length+" entri proyek · "+(data.archiveEntries||0)+" entri arsip · SHA-256 tervalidasi · read-only.";
      render();
    }catch(error){status.textContent="Source B2 belum dapat dimuat: "+String(error.message||"unknown")}
    finally{load.disabled=false;load.textContent="Muat ulang source B2"}
  });
  section.append(heading,status,load,search,listing);panel.append(section);
}

function renderWorkspaceData(){
  const projects=workspaceState.projects;
  const loaded=workspaceState.loadedProjects;
  const allJobs=loaded.flatMap(project=>(workspaceState.jobs.get(project.slug)||[]).map(job=>({...job,project_slug:project.slug,project_name:projectLabel(project)})));
  const allRevisions=loaded.flatMap(project=>(workspaceState.revisions.get(project.slug)||[]).map(revision=>({...revision,project_slug:project.slug,project_name:projectLabel(project)})));
  const allEvents=loaded.flatMap(project=>(workspaceState.events.get(project.slug)||[]).map(event=>({...event,project_slug:project.slug,project_name:projectLabel(project)})));
  const allChanges=loaded.flatMap(project=>(workspaceState.codeChanges.get(project.slug)||[]).map(change=>({...change,project_slug:project.slug,project_name:projectLabel(project)})));
  const selected=workspaceState.selectedProject;
  const filterRows=rows=>selected==="all"?rows:rows.filter(row=>row.project_slug===selected);
  const metricCards=document.querySelectorAll(".metrics article");
  const metricValues=document.querySelectorAll(".metrics article b");
  if(metricCards[1]){const label=metricCards[1].querySelector("small");const detail=metricCards[1].querySelector("p");if(label)label.textContent="REGISTERED REVISIONS";if(detail)detail.textContent="Metadata SHA-256 terdaftar"}
  if(metricValues[0])metricValues[0].textContent=String(projects.length).padStart(2,"0");
  if(metricValues[1])metricValues[1].textContent=String(allRevisions.length).padStart(2,"0");
  if(metricValues[2])metricValues[2].textContent=String(allJobs.filter(job=>["queued","running"].includes(job.status)).length).padStart(2,"0");
  const projectRows=projects.map(project=>({title:projectLabel(project),detail:"Slug: "+project.slug+" ? Role: "+project.role}));
  for(const view of ["dashboard","android","website"]){
    const panel=workspacePanel(view,view==="dashboard"?"Proyek terdaftar":view==="android"?"Metadata Android terverifikasi":"Metadata Website terverifikasi","Data dibaca dari API DevStudio dengan keanggotaan proyek.");
    appendRows(panel,view==="dashboard"?projectRows:projects.filter(project=>view==="android"?/android|mobile|group/i.test(project.slug+" "+project.display_name):/web|website/i.test(project.slug+" "+project.display_name)).map(project=>({title:projectLabel(project),detail:"Role: "+project.role+" ? "+project.slug})),"Belum ada proyek aktif yang dapat diakses akun ini.");
    if(view!=="dashboard" && session?.role==="admin") addProjectSourceBrowser(panel,view);
  }
  const buildPanel=workspacePanel("build","Riwayat build","Metadata job dan unduhan artefak staging yang lolos verifikasi SHA-256.");
  addProjectControls(buildPanel);
  const targetLabel=target=>target==="android-group"?"Android Group":target==="website"?"Website":String(target||"");
  const jobRows=filterRows(allJobs).map(job=>({title:job.project_name+" · "+targetLabel(job.target)+" · "+job.status,detail:job.environment+" · "+dateLabel(job.created_at)+" · "+job.job_id}));
  appendRows(buildPanel,jobRows,"Belum ada riwayat build untuk filter ini.");
  const downloadableJobs=filterRows(allJobs).filter(job=>job.artifact_available===true&&job.artifact_sha256);
  if(downloadableJobs.length){
    const artifacts=element("section","review-queue");
    artifacts.append(element("h3","","Artefak build terverifikasi"));
    artifacts.append(element("p","live-empty","Unduhan hanya tersedia untuk job staging yang berhasil dan keanggotaan proyek yang sah. Worker memeriksa ulang SHA-256 dari B2 sebelum mengirim file."));
    for(const job of downloadableJobs){
      const card=element("article","live-row");
      card.append(element("b","","Unduh "+targetLabel(job.target)+" · "+job.job_id));
      card.append(element("span","","SHA-256: "+job.artifact_sha256));
      const artifactUrl="/api/v1/projects/"+encodeURIComponent(job.project_slug)+
        "/jobs/"+encodeURIComponent(job.job_id)+"/artifact";
      if(job.target==="android-group"){
        card.append(element("small","live-empty","APK staging belum ditandatangani; perlu proses signing terpisah sebelum instalasi."));
        const link=element("a","button-primary","Unduh APK Staging · unsigned");
        link.href=artifactUrl;
        link.download="palapa-android-group-"+job.job_id+".apk";
        link.title="APK belum ditandatangani. Worker mengirim langsung dari B2 setelah receipt read-back SHA-256 terverifikasi; signing memerlukan persetujuan terpisah.";
        card.append(link);
      }else{
        const button=element("button","button-primary","Unduh artefak");
        button.type="button";
        button.addEventListener("click",async()=>{
          button.disabled=true;button.textContent="Memverifikasi dan mengunduh…";
          try{
            const response=await fetch(artifactUrl,{credentials:"same-origin",cache:"no-store",headers:{accept:"application/octet-stream"}});
            if(response.status===401){location.replace("/login");throw Error("Sesi berakhir. Silakan masuk kembali.")}
            if(!response.ok)throw Error("Unduhan ditolak ("+response.status+"). Artefak belum tersedia atau pemeriksaan keamanan gagal.");
            const digest=response.headers.get("x-artifact-sha256");
            if(digest!==job.artifact_sha256)throw Error("Checksum respons tidak cocok dengan metadata job; file tidak disimpan.");
            const blob=await response.blob();
            if(!blob.size)throw Error("Artefak kosong; file tidak disimpan.");
            const objectUrl=URL.createObjectURL(blob);
            const link=element("a");
            link.href=objectUrl;
            link.download="palapa-website-"+job.job_id+".zip";
            document.body.append(link);link.click();link.remove();
            setTimeout(()=>URL.revokeObjectURL(objectUrl),1000);
            toast("Checksum cocok. Unduhan dimulai.");
          }catch(error){toast(String(error?.message||"Unduhan gagal."))}
          finally{button.disabled=false;button.textContent="Unduh artefak"}
        });
        card.append(button);
      }
      artifacts.append(card);
    }
    buildPanel.append(artifacts);
  }
  renderBuildRequestForm(buildPanel);
  const releaseRows=[...workspaceState.releaseCandidates.values()].flat().map(item=>({
    title:item.target+" · "+item.status,
    detail:"Revision: "+item.revision_id+" · Artifact SHA-256: "+item.artifact_sha256+" · Publication: "+item.publication
  }));
  const releasePanel=workspacePanel("release","Kandidat rilis terverifikasi","Hanya kandidat staging yang lolos attestation revisi dan checksum artefak. Publikasi memerlukan persetujuan terpisah.");

  appendRows(releasePanel,releaseRows,"Belum ada artefak staging terverifikasi yang memenuhi syarat. Tidak ada rilis yang dipublikasikan.");

  const codePanel=workspacePanel("code","Editor, patch, dan review Code Studio","Source asli B2 tetap immutable. Pemilik DevStudio dapat memutuskan patch miliknya sendiri; keputusan tetap tercatat dalam audit.");
  addProjectControls(codePanel);
  const revisionRows=filterRows(allRevisions).map(revision=>({title:revision.project_name+" · Revisi "+revision.revision_id,detail:"Status: "+(revision.verified===true?"BUILD VERIFIED":revision.source_validated===true?"B2 SOURCE VALIDATED · BUILD LOCKED":"BELUM DIVERIFIKASI")+" · Source SHA-256: "+revision.source_sha256+" · Manifest: "+revision.manifest_sha256+" · "+dateLabel(revision.created_at)}));
  const changeStatusLabel=status=>({submitted:"Menunggu review",approved:"Disetujui",rejected:"Ditolak",draft:"Draft"}[status]||status);
  const changeRows=filterRows(allChanges).map(change=>({title:change.project_name+" · Perubahan "+change.change_id+" · "+changeStatusLabel(change.status),detail:"Base: "+change.base_revision_id+" · Patch SHA-256: "+change.patch_sha256+" · Diff SHA-256: "+change.diff_sha256+" · Pemohon: "+change.requested_by+" · Reviewer: "+(change.reviewed_by||"Belum ada")+" · "+dateLabel(change.created_at)}));
  appendRows(codePanel,revisionRows.concat(changeRows),"Belum ada revisi terverifikasi atau permintaan patch untuk proyek yang dipilih.");
  const reviewQueue=element("section","review-queue");
  reviewQueue.append(element("h3","","Antrean review patch"));
  const pendingChanges=filterRows(allChanges).filter(change=>change.status==="submitted");
  if(!pendingChanges.length)reviewQueue.append(element("p","live-empty","Tidak ada patch yang menunggu review."));
  for(const change of pendingChanges){
    const card=element("article","live-row");
    card.append(element("b","","Perubahan "+change.change_id+" · "+change.project_name));
    card.append(element("span","","Revisi dasar: "+change.base_revision_id+" · Pemohon: "+change.requested_by));
    const inspect=element("button","button-secondary","Buka patch dan manifest SHA-256");inspect.type="button";
    const detail=element("div","review-detail");
    inspect.addEventListener("click",async()=>{
      inspect.disabled=true;inspect.textContent="Memuat patch…";detail.replaceChildren();
      try{
        const result=await apiGet("/api/v1/projects/"+encodeURIComponent(change.project_slug)+"/code-changes/"+encodeURIComponent(change.change_id)+"/patch");
        for(const file of result.patch.files||[]){
          const manifest=(result.files||[]).find(item=>item.file_path===file.path)||{};
          const fileCard=element("article","review-file");
          fileCard.append(element("b","",file.operation.toUpperCase()+" · "+file.path));
          fileCard.append(element("small","", "Sebelum SHA-256: "+(manifest.before_sha256||"—")+" · Sesudah SHA-256: "+(manifest.after_sha256||"—")));
          if(session?.role==="admin"){
            let beforeContent="";
            if(file.operation!=="create"){
              try{
                const base=await apiGet("/api/v1/admin/source-vault/file?path="+encodeURIComponent(file.path)+
                  "&project_slug="+encodeURIComponent(change.project_slug)+"&revision_id="+encodeURIComponent(change.base_revision_id));
                beforeContent=base.content;
              }catch(error){beforeContent="[Konten dasar tidak dapat dibaca: "+apiFailureMessage(error)+"]"}
            }
            fileCard.append(element("small","","Diff (baris unchanged / dihapus / ditambahkan)"));
            fileCard.append(element("pre","",simpleLineDiff(beforeContent,file.content===null?"":String(file.content||""))));
          }else{
            fileCard.append(element("pre","",file.content===null?"[File akan dihapus]":String(file.content||"")));
          }
          detail.append(fileCard);
        }
        const canReviewPatches=session?.is_owner===true || session?.permissions?.includes("patches.review") || ["admin","reviewer"].includes(session?.role);
        if((change.requested_by!==session?.uid || session?.is_owner===true) && canReviewPatches){
          const reason=element("textarea","build-control");reason.rows=3;reason.maxLength=1000;reason.placeholder="Alasan keputusan review (wajib)…";
          const actions=element("div","live-controls");
          for(const [decision,label] of [["approved","Setujui patch"],["rejected","Tolak patch"]]){
            const button=element("button",decision==="approved"?"button-primary":"button-secondary",label);button.type="button";
            button.addEventListener("click",async()=>{
              if(reason.value.trim().length<3){toast("Isi alasan review minimal 3 karakter.");return}
              button.disabled=true;button.textContent="Menyimpan keputusan…";
              actions.querySelectorAll("button").forEach(item=>{item.disabled=true});
              let saveError=null;
              try{
                await apiPost("/api/v1/projects/"+encodeURIComponent(change.project_slug)+"/code-changes/"+encodeURIComponent(change.change_id)+"/review",{decision,reason:reason.value.trim()});
              }catch(error){saveError=error}
              if(saveError){
                toast("Gagal menyimpan keputusan: "+apiFailureMessage(saveError));
                actions.querySelectorAll("button").forEach(item=>{item.disabled=false});
                button.textContent=label;
                return;
              }
              // The server confirmed the decision. From this point onward, UI
              // refresh/render errors must never be reported as save failures.
              const current=workspaceState.codeChanges.get(change.project_slug)||[];
              workspaceState.codeChanges.set(change.project_slug,current.map(item=>
                item.change_id===change.change_id?{...item,status:decision}:item
              ));
              try{renderWorkspaceData()}catch(renderError){
                console.error("[DevStudio review decision render]",renderError);
              }
              toast(decision==="approved"
                ?"Patch berhasil disetujui. Keputusan tersimpan."
                :"Patch berhasil ditolak. Keputusan tersimpan.");
              // Reconcile only this project's metadata queue in the background.
              try{
                const refreshed=await apiGet("/api/v1/projects/"+encodeURIComponent(change.project_slug)+"/code-changes");
                if(Array.isArray(refreshed.changes)){
                  workspaceState.codeChanges.set(change.project_slug,refreshed.changes);
                  renderWorkspaceData();
                }else{
                  throw Error("Respons antrean tidak memuat daftar changes yang valid.");
                }
              }catch(refreshError){
                console.warn("[DevStudio review decision refresh]",JSON.stringify({
                  project:change.project_slug,status:refreshError?.status||0,
                  error:String(refreshError?.message||"refresh_failed").slice(0,80)
                }));
                toast("Keputusan sudah tersimpan dan antrean lokal diperbarui. Sinkronisasi server tertunda.");
              }
            });
            actions.append(button);
          }
          detail.append(reason,actions);
        }else detail.append(element("p","live-empty",session?.is_owner===true?"Akun pemilik memiliki hak keputusan review untuk patch ini.":"Keputusan patch sendiri hanya tersedia bagi pemilik DevStudio yang terverifikasi."));
      }catch(error){detail.append(element("p","live-empty","Patch belum dapat dibaca: "+apiFailureMessage(error)))}
      finally{inspect.disabled=false;inspect.textContent="Muat ulang patch"}
    });
    card.append(inspect,detail);reviewQueue.append(card);
  }
  const approvedChanges=filterRows(allChanges).filter(change=>change.status==="approved"&&!change.applied_revision_id);
  const appliedChanges=filterRows(allChanges).filter(change=>change.applied_revision_id);
  if(appliedChanges.length){
    const appliedSection=element("section","review-queue");appliedSection.append(element("h3","","Patch yang sudah menjadi revisi"));
    for(const change of appliedChanges)appliedSection.append(element("p","live-empty",change.change_id+" → "+change.applied_revision_id));
    reviewQueue.append(appliedSection);
  }
  if(approvedChanges.length && session?.role==="admin"){
    const applySection=element("section","review-queue");applySection.append(element("h3","","Patch disetujui · siap diterapkan"));
    applySection.append(element("p","live-empty","Menerapkan patch membuat revisi delta immutable baru di B2 workspace. Source baseline tidak ditimpa; Build tetap terkunci."));
    for(const change of approvedChanges){
      const card=element("article","live-row");
      card.append(element("b","","Patch "+change.change_id+" · "+change.project_name));
      card.append(element("span","","Revisi dasar: "+change.base_revision_id+" · SHA-256: "+change.patch_sha256));
      const applyButton=element("button","button-primary","Terapkan sebagai revisi baru");applyButton.type="button";
      applyButton.addEventListener("click",async()=>{
        applyButton.disabled=true;applyButton.textContent="Memvalidasi dan menerapkan…";
        try{
          const result=await apiPost("/api/v1/projects/"+encodeURIComponent(change.project_slug)+"/code-changes/"+encodeURIComponent(change.change_id)+"/apply",{});
          toast("Patch diterapkan sebagai revisi "+(result.revision?.revision_id||result.revision_id)+". Build tetap terkunci.");
          await loadWorkspaceData();
        }catch(error){toast("Penerapan patch gagal: "+apiFailureMessage(error));applyButton.disabled=false;applyButton.textContent="Coba terapkan kembali"}
      });
      card.append(applyButton);applySection.append(card);
    }
    reviewQueue.append(applySection);
  }
  codePanel.append(reviewQueue);

  if(session?.role==="admin"){
    const sourceTree=element("section","source-tree");
    const treeButton=element("button","button-secondary","Muat struktur source dari B2");
    treeButton.type="button";
    const treeStatus=element("p","live-empty","Source B2 sudah tervalidasi. Muat daftar file untuk memeriksa struktur Android dan Website.");
    const treeList=element("div","live-list");
    treeButton.addEventListener("click",async()=>{
      treeButton.disabled=true;treeButton.textContent="Membaca B2…";
      treeStatus.textContent="Worker membaca arsip tervalidasi. Isi file tidak dikirim.";
      treeList.replaceChildren();
      try{
        const selectedProject=workspaceState.loadedProjects.find(project=>project.slug===workspaceState.selectedProject)||null;
        const treeUrl="/api/v1/admin/source-vault/tree"+sourceRevisionQueryForProject(selectedProject);
        const response=await fetch(treeUrl,{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}});
        const data=await response.json().catch(()=>({}));
        if(!response.ok)throw Object.assign(Error(data.error||"source_tree_read_failed"),{status:response.status});
        treeStatus.textContent="Terhubung · "+data.archiveEntries+" entri · read-only · "+(data.appliedDeltas||0)+" patch diterapkan · SHA-256 cocok.";
        let paths=Array.isArray(data.paths)?data.paths:[];
        if(selectedProject){
          const androidProject=/(?:android|mobile|group)/i.test(selectedProject.slug+" "+selectedProject.display_name);
          paths=paths.filter(path=>androidProject?String(path).startsWith("ANDROID/04_PRODUCTION_WORK/"):String(path).startsWith("WEBSITE/02_WORKING/"));
        }
        const root={folders:new Map(),files:[]};
        for(const fullPath of paths){
          const parts=String(fullPath).split("/");
          let node=root;
          for(let i=0;i<parts.length;i++){
            const name=parts[i];
            if(i===parts.length-1)node.files.push({name,path:fullPath});
            else{
              if(!node.folders.has(name))node.folders.set(name,{folders:new Map(),files:[]});
              node=node.folders.get(name);
            }
          }
        }
        const search=element("input","build-control");
        search.type="search";search.placeholder="Cari file atau folder…";search.setAttribute("aria-label","Cari file atau folder");
        const breadcrumb=element("nav","live-controls");breadcrumb.setAttribute("aria-label","Lokasi folder");
        const listing=element("div","live-list");
        treeList.replaceChildren(search,breadcrumb,listing);
        let current=[];
        const isReadable=path=>/\.(?:kt|kts|java|xml|gradle|pro|md|txt|js|jsx|ts|tsx|css|html|json|mjs|cjs|toml|yml|yaml|svg)$/i.test(path) &&
          !/(?:^|\/)(?:\.git|\.wrangler|node_modules|_BACKUP[^/]*|_DROPBOX_UPLOAD|backups?)(?:\/|$)|(?:^|\/)(?:\.env[^/]*|local\.properties|google-services\.json|credentials\.json|service-account\.json|firebase-adminsdk\.json|keystore\.properties|gradle\.properties|[^/]+\.(?:bak|backup|old|orig)(?:\.[^/]*)?)$/i.test(path);
        const getNode=parts=>parts.reduce((node,name)=>node?.folders.get(name),root);
        const addButton=(parent,label,iconName,handler)=>{
          const button=element("button","button-secondary",label);button.type="button";
          button.addEventListener("click",handler);parent.append(button);
        };
        const renderBreadcrumb=()=>{
          breadcrumb.replaceChildren();
          addButton(breadcrumb,"Source B2","folder",()=>{current=[];render()});
          let prefix=[];
          for(const part of current){prefix.push(part);const captured=prefix.slice();addButton(breadcrumb,part,"folder",()=>{current=captured;render()})}
        };
        const render=()=>{
          listing.replaceChildren();renderBreadcrumb();
          const node=getNode(current);
          if(!node){current=[];return render()}
          const folders=[...node.folders.keys()].sort((a,b)=>a.localeCompare(b));
          const files=node.files.slice().sort((a,b)=>a.name.localeCompare(b.name));
          if(!folders.length&&!files.length)listing.append(element("p","live-empty","Folder ini kosong."));
          for(const name of folders){
            const row=element("article","live-row");
            const open=element("button","button-secondary","📁 "+name);open.type="button";
            open.addEventListener("click",()=>{current.push(name);render()});
            row.append(open,element("span","","Folder"));
            listing.append(row);
          }
          for(const file of files){
            const row=element("article","live-row");
            row.append(element("b","",file.name));
            if(isReadable(file.path)){
              const open=element("button","button-secondary","Buka isi");open.type="button";
              open.addEventListener("click",async()=>{
                open.disabled=true;open.textContent="Membaca…";
                try{
                  const response=await fetch("/api/v1/admin/source-vault/file?path="+encodeURIComponent(file.path)+sourceRevisionQueryForPath(file.path),{
                    credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}
                  });
                  const result=await response.json().catch(()=>({}));
                  if(!response.ok)throw Error(result.error||"source_file_read_failed");
                  const editor=element("textarea","build-control");editor.value=result.content;editor.readOnly=false;
                  editor.setAttribute("aria-label","Isi file read-only "+file.path);editor.style.minHeight="24rem";editor.style.width="100%";editor.style.fontFamily="monospace";
                  const close=element("button","button-secondary","Tutup editor");close.type="button";
                  close.addEventListener("click",()=>{editor.remove();close.remove()});
                  row.append(close,editor);addPatchControls(row,editor,file.path,result.content);
                  treeStatus.textContent="File terbuka read-only · "+file.path+" · "+result.bytes+" byte · SHA-256 bundle cocok.";
                }catch(error){treeStatus.textContent="Isi file belum dapat dibuka ("+error.message+")."}
                finally{open.disabled=false;open.textContent="Buka isi"}
              });
              row.append(open);
            }else row.append(element("span","","Metadata saja · tipe file dibatasi"));
            listing.append(row);
          }
        };
        search.addEventListener("input",()=>{
          const query=search.value.trim().toLowerCase();
          if(!query){render();return}
          listing.replaceChildren();breadcrumb.replaceChildren(element("span","","Hasil pencarian seluruh source"));
          const matches=paths.filter(path=>path.toLowerCase().includes(query)).slice(0,100);
          if(!matches.length)listing.append(element("p","live-empty","Tidak ada file atau folder yang cocok."));
          for(const path of matches){
            const row=element("article","live-row");row.append(element("b","",path));
            if(isReadable(path)){
              const open=element("button","button-secondary","Buka isi");open.type="button";
              open.addEventListener("click",async()=>{
                open.disabled=true;
                try{
                  const response=await fetch("/api/v1/admin/source-vault/file?path="+encodeURIComponent(path)+sourceRevisionQueryForPath(path),{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}});
                  const result=await response.json().catch(()=>({}));if(!response.ok)throw Error(result.error||"source_file_read_failed");
                  const editor=element("textarea","build-control");editor.value=result.content;editor.readOnly=false;editor.style.minHeight="24rem";editor.style.width="100%";editor.style.fontFamily="monospace";
                  const close=element("button","button-secondary","Tutup editor");close.type="button";close.addEventListener("click",()=>{editor.remove();close.remove()});
                  row.append(close,editor);addPatchControls(row,editor,path,result.content);treeStatus.textContent="File terbuka read-only · "+path+" · SHA-256 bundle cocok.";
                }catch(error){treeStatus.textContent="Isi file belum dapat dibuka ("+error.message+")."}
                finally{open.disabled=false}
              });
              row.append(open);
            }else row.append(element("span","","Metadata saja"));
            listing.append(row);
          }
        });
        render();
      }catch(error){
        treeStatus.textContent=error.message==="unauthorized"?"Sesi berakhir. Silakan masuk kembali.":"Struktur B2 belum dapat dimuat ("+error.message+").";
      }finally{treeButton.disabled=false;treeButton.textContent="Muat ulang struktur source B2"}
    });
    sourceTree.append(treeButton,treeStatus,treeList);codePanel.append(sourceTree);
  }
  const activityPanel=workspacePanel("activity","Audit events","Catatan audit dibatasi ke anggota proyek dan metadata yang telah diminimalkan.");
  addProjectControls(activityPanel);
  const eventRows=filterRows(allEvents).map(event=>({title:event.project_name+" · "+event.action+" · "+event.resource_type,detail:event.actor_id+" · "+event.resource_id+" · "+dateLabel(event.created_at)}));
  appendRows(activityPanel,eventRows,"Belum ada event audit untuk filter ini.");
  if([...workspaceState.eventCursors.values()].some(Boolean)){
    const more=element("button","button-secondary","Muat aktivitas sebelumnya");
    more.type="button";
    more.addEventListener("click",async()=>{more.disabled=true;more.textContent="Memuat…";try{await loadMoreAuditEvents()}finally{more.disabled=false;more.textContent="Muat aktivitas sebelumnya"}});
    activityPanel.append(more);
  }
  const generatorPanel=workspacePanel("generator","Generator template aman","Preview dokumen dibuat di browser dari template tetap. Tidak ada file source yang ditulis.");
  appendRows(generatorPanel,[{title:"Registry",detail:"3 template statis versi 1: README, rencana perubahan, acceptance checklist."},{title:"Validasi",detail:"Input dibatasi panjang; template dan nama file tidak dapat diubah pengguna."},{title:"Eksekusi",detail:"Preview saja; tanpa shell, upload, commit, atau overwrite."}],"");
  const stagingPanel=workspacePanel("staging","Gerbang Staging","Status dihitung dari job dan receipt yang tercatat di D1. Staging tidak memublikasikan perubahan ke produksi.");
  const scopedJobs=filterRows(allJobs);
  const latestWebsiteJob=scopedJobs.filter(job=>job.target==="website").sort((a,b)=>String(b.created_at||"").localeCompare(String(a.created_at||"")))[0];
  const websiteStageDetail=latestWebsiteJob
    ? "Job "+latestWebsiteJob.job_id+" · "+latestWebsiteJob.status+" · "+latestWebsiteJob.environment+" · "+dateLabel(latestWebsiteJob.created_at)+(latestWebsiteJob.artifact_available===true?" · artifact B2 tersedia · SHA-256 "+latestWebsiteJob.artifact_sha256:" · artifact belum dinyatakan tersedia.")
    : "Belum ada job Website Staging pada filter proyek ini. Runner B2 memeriksa antrean otomatis setiap 5 menit.";
  const latestAndroidJob=scopedJobs.filter(job=>job.target==="android-group").sort((a,b)=>String(b.created_at||"").localeCompare(String(a.created_at||"")))[0];
  const androidStageDetail=latestAndroidJob
    ? "Job "+latestAndroidJob.job_id+" · "+latestAndroidJob.status+" · "+latestAndroidJob.environment
    : "Source attestation Android bukan bukti APK terbangun. Android APK staging tetap terkunci sampai dependency capsule, SDK/JDK sandbox, dan runner khusus tervalidasi.";
  appendRows(stagingPanel,[{title:"Website · B2 queue otomatis",detail:websiteStageDetail},{title:"Android Group · APK staging",detail:androidStageDetail},{title:"Production",detail:"Terkunci. Tidak ada deploy Website atau APK produksi dari jalur staging."}],"");
  appendRows(releasePanel,releaseRows,"Belum ada artefak staging terverifikasi yang memenuhi syarat. Tidak ada rilis yang dipublikasikan.");
  const backup=workspacePanel("backup","Backup, restore points, dan permintaan pemulihan","Tidak ada operasi upload atau restore yang dijalankan dari dashboard. B2 adalah source utama dan tetap hanya-baca; permintaan pemulihan hanya melalui persetujuan sampai restore runner terintegrasi.");
  addProjectControls(backup);
  const allRestores=loaded.flatMap(project=>(workspaceState.restoreRequests.get(project.slug)||[]).map(item=>({...item,project_slug:project.slug,project_name:projectLabel(project)})));
  const restoreRows=filterRows(allRestores).map(item=>({
    title:item.project_name+" · "+item.restore_request_id+" · "+item.status,
    detail:"Revision: "+item.revision_id+" · Manifest: "+item.manifest_sha256+" · Pemohon: "+item.requested_by+" · Reviewer: "+(item.reviewed_by||"Belum ada")
  }));
  const registeredB2Revisions=filterRows(allRevisions).filter(revision=>revision.source_validated===true);
  appendRows(backup,[
    {title:"Primary source · B2 VERIFIED",detail:"Bundle sanitized tersimpan di palapa-devstudio-vault/devstudio/source/ · 7.731.112 byte · SHA-256 4c597b6ecdc73199da1be7988e1df672cb25b7094291e429fbe9f08c73219e12 · Gradle 9.3.1 checksum pinned · B2 read-back/HMAC/ZIP PASS · "+registeredB2Revisions.length+" revisi B2 tervalidasi pada metadata proyek yang dimuat."},
    {title:"Independent backup · Dropbox last-known STALE",detail:"Salinan terakhir yang tercatat: /DevStudio-Backups/CURRENT-source-bundle.enc · sekitar 3,5 MB · belum ada bukti hash-match dengan bundle B2 tersanitasi terbaru; jangan jadikan salinan ini sumber utama."},
    {title:"Restore verification · historical local PASS",detail:"Uji restore historis lulus: Android 125 file dan Website 178 file. Ini bukan klaim bahwa restore otomatis dari dashboard sudah aktif; local folders hanya backup."},
    ...restoreRows
  ],"Belum ada permintaan restore. Revisi terverifikasi akan tampil sebagai restore point.");

  const backupActions=element("div","backup-actions");
  const refreshBackup=element("button","button-secondary","Muat ulang status");
  refreshBackup.type="button";
  refreshBackup.addEventListener("click",async()=>{refreshBackup.disabled=true;refreshBackup.textContent="Memuat…";try{await loadWorkspaceData();toast("Status Backup & Restore diperbarui.")}finally{refreshBackup.disabled=false;refreshBackup.textContent="Muat ulang status"}});
  backupActions.append(refreshBackup);
  if(session?.is_owner===true){
    const canaryButton=element("button","button-primary","Uji koneksi tulis & baca-balik B2");
    const canaryStatus=element("pre","backup-registration-status","Canary belum dijalankan. Hanya menulis marker kecil ke devstudio/artifacts/artifact-canary/; tidak menyentuh source dan tidak menghapus objek.");
    canaryButton.type="button";
    canaryButton.addEventListener("click",async()=>{
      if(!session?.is_owner||!session?.csrf_token)return;
      canaryButton.disabled=true;canaryButton.textContent="Menjalankan canary…";
      canaryStatus.textContent="Mengirim marker canary, membaca ulang objek, mencocokkan SHA-256, dan mencatat audit…";
      try{
        const result=await apiPost("/api/v1/admin/artifact-vault/canary",{});
        if(result.status!=="verified"||result.readback_verified!==true||result.deleted!==false)throw Error("canary_response_not_verified");
        canaryStatus.textContent=JSON.stringify(result,null,2);
        toast("Canary B2 lulus: upload dan read-back SHA-256 terverifikasi.");
      }catch(error){
        canaryStatus.textContent="Canary belum berhasil: "+apiFailureMessage(error)+" ("+String(error.code||error.message||"unknown")+")";
      }finally{canaryButton.disabled=false;canaryButton.textContent="Ulangi uji B2"}
    });
    backupActions.append(canaryButton,canaryStatus);
  }
  if(session?.role==="admin"){
    const snapshotLink=element("a","button-secondary","Unduh snapshot terenkripsi");
    snapshotLink.href="/api/v1/admin/source-vault/download";
    snapshotLink.download="CURRENT-source-bundle-sanitized-20261220T053517Z-50586662985.enc";
    snapshotLink.rel="noreferrer";backupActions.append(snapshotLink);
    const registerButton=element("button","button-primary","Validasi & daftarkan revisi B2");
    const registerStatus=element("pre","backup-registration-status",sourceRegistrationStatus);
    registerButton.type="button";
    registerButton.addEventListener("click",async()=>{
      registerButton.disabled=true;registerButton.textContent="Memvalidasi…";
      sourceRegistrationStatus="Memeriksa bundle B2 dan mendaftarkan manifest Android serta Website…";registerStatus.textContent=sourceRegistrationStatus;
      try{
        const result=await apiPost("/api/v1/admin/source-vault/register-revisions",{confirm:"REGISTER_B2_SOURCE_REVISIONS"});
        sourceRegistrationStatus=JSON.stringify(result,null,2);registerStatus.textContent=sourceRegistrationStatus;
        toast("Revisi source B2 terdaftar. Build tetap terkunci sampai runner verifier lulus.");await loadWorkspaceData();
      }catch(error){sourceRegistrationStatus="Registrasi gagal: "+apiFailureMessage(error)+" ("+String(error.message||"unknown")+")";registerStatus.textContent=sourceRegistrationStatus}
      finally{registerButton.disabled=false;registerButton.textContent="Ulangi registrasi B2"}
    });
    backupActions.append(registerButton,registerStatus);
  }
  backup.append(backupActions);
  const restoreForm=element("form","restore-request-form");
  const restoreLabel=element("label","","Minta pemulihan revisi terverifikasi");
  const revisionSelect=element("select","build-control");revisionSelect.required=true;
  const placeholder=element("option","","Pilih proyek dan revisi");placeholder.value="";revisionSelect.append(placeholder);
  const revisionLookup=new Map();
  for(const project of loaded){
    for(const revision of workspaceState.revisions.get(project.slug)||[]){
      if(revision.verified!==true && revision.source_validated!==true)continue;
      const key=project.slug+"|"+revision.revision_id;
      const option=element("option","",projectLabel(project)+" · "+revision.revision_id);option.value=key;revisionSelect.append(option);
      revisionLookup.set(key,{project,revision});
    }
  }
  restoreLabel.append(revisionSelect);
  const restoreSubmit=element("button","button-secondary","Ajukan permintaan restore");restoreSubmit.type="submit";
  const restoreNote=element("p","live-empty","Permintaan hanya membuat tiket persetujuan dan destination ID baru. Belum ada file yang dipulihkan atau ditimpa.");
  restoreForm.append(restoreLabel,restoreSubmit,restoreNote);
  restoreForm.addEventListener("submit",async event=>{
    event.preventDefault();
    const selectedRevision=revisionLookup.get(revisionSelect.value);
    if(!selectedRevision){toast("Pilih revisi yang sudah terverifikasi.");return}
    restoreSubmit.disabled=true;
    try{
      const result=await apiPost("/api/v1/projects/"+encodeURIComponent(selectedRevision.project.slug)+"/restore-requests",{
        revision_id:selectedRevision.revision.revision_id,manifest_sha256:selectedRevision.revision.manifest_sha256
      });
      toast("Permintaan restore tercatat: "+result.restore_request.restore_request_id);
      await loadWorkspaceData();
    }catch(error){toast("Permintaan restore gagal: "+apiFailureMessage(error))}
    finally{restoreSubmit.disabled=false}
  });
  backup.append(restoreForm);
  const pendingRestores=allRestores.filter(item=>item.status==="pending");
  if(pendingRestores.length && ["admin","reviewer"].includes(session?.role)){
    const reviewSection=element("section","review-queue");reviewSection.append(element("h3","","Persetujuan restore"));
    for(const item of pendingRestores){
      if(item.requested_by===session?.uid)continue;
      const card=element("article","live-row");card.append(element("b","","Restore "+item.restore_request_id+" · "+item.revision_id));
      const reason=element("textarea","build-control");reason.rows=2;reason.maxLength=1000;reason.placeholder="Alasan keputusan restore (wajib)…";
      const actions=element("div","live-controls");
      for(const [decision,label] of [["approved","Setujui permintaan"],["rejected","Tolak permintaan"]]){
        const button=element("button",decision==="approved"?"button-primary":"button-secondary",label);button.type="button";
        button.addEventListener("click",async()=>{
          if(reason.value.trim().length<3){toast("Isi alasan minimal 3 karakter.");return}
          button.disabled=true;
          try{await apiPost("/api/v1/projects/"+encodeURIComponent(item.project_slug)+"/restore-requests/"+encodeURIComponent(item.restore_request_id)+"/review",{decision,reason:reason.value.trim()});toast("Keputusan restore tercatat.");await loadWorkspaceData()}
          catch(error){toast("Review restore gagal: "+apiFailureMessage(error));button.disabled=false}
        });
        actions.append(button);
      }
      card.append(reason,actions);reviewSection.append(card);
    }
    backup.append(reviewSection);
  }
}


function buildGeneratorPreview(template, project, scope){
  const name=String(project||"").trim();
  const detail=String(scope||"").trim()||"Belum ditentukan.";
  if(!name||name.length>80||/[\r\n<>]/.test(name))throw Error("Nama proyek tidak valid.");
  if(detail.length>1200)throw Error("Ringkasan terlalu panjang.");
  const registry={
    readme:{file:"README.md"},
    "change-plan":{file:"CHANGE_PLAN.md"},
    acceptance:{file:"ACCEPTANCE_CHECKLIST.md"}
  };
  const item=registry[template];
  if(!item)throw Error("Template tidak terdaftar.");
  const content=template==="readme"?`# ${name}\n\n## Tujuan\n${detail}\n\n## Batasan\n- Source otoritatif tidak diubah oleh preview.\n- Perubahan harus melalui review dan persetujuan.\n\n## Verifikasi\nCatat pengujian dan hasil sebelum rilis.\n`:
    template==="change-plan"?`# Rencana Perubahan — ${name}\n\n## Ruang lingkup\n${detail}\n\n## Risiko dan mitigasi\n- Identifikasi file dan dampak sebelum mengubah source.\n- Jangan memasukkan rahasia atau data produksi.\n\n## Verifikasi\n- [ ] Uji otomatis\n- [ ] Diff ditinjau\n- [ ] Rollback disiapkan\n`:`# Acceptance Checklist — ${name}\n\n## Tujuan\n${detail}\n\n## Pemeriksaan\n- [ ] Persyaratan terpenuhi\n- [ ] Uji regresi lulus\n- [ ] Tidak ada rahasia pada artefak\n- [ ] Source revision dan checksum diverifikasi\n- [ ] Persetujuan independen dicatat\n`;
  return {file:item.file,content};
}
$("generator-form").addEventListener("submit",event=>{
  event.preventDefault();
  const status=$("generator-status"),output=$("generator-output"),button=$("generator-preview");
  button.disabled=true;
  try{
    const result=buildGeneratorPreview($("generator-template").value,$("generator-project").value,$("generator-scope").value);
    output.value=result.content;
    status.textContent="Preview siap · file virtual: "+result.file+" · tidak disimpan.";
  }catch(error){output.value="";status.textContent=error.message}
  finally{button.disabled=false}
});

const aiHistory=[];
function renderAiMessage(role,content){
  const wrap=element("article","ai-message "+(role==="user"?"ai-user":"ai-assistant"));
  wrap.append(element("b","",role==="user"?"Anda":"PALAPA AI"),element("pre","",content));
  $("ai-conversation").append(wrap);
  $("ai-conversation").scrollTop=$("ai-conversation").scrollHeight;
}
$("ai-form").addEventListener("submit",async event=>{
  event.preventDefault();
  if(!session||!$("ai-consent").checked)return;
  const question=$("ai-question").value.trim(),code=$("ai-code").value;
  if(!question)return;
  const send=$("ai-send");send.disabled=true;send.textContent="Memproses…";
  if(!$("ai-conversation").querySelector(".ai-message"))$("ai-conversation").replaceChildren();
  renderAiMessage("user",question+(code?"\n\n[Kode/log terpilih dikirim]":""));
  try{
    const result=await apiPost("/api/v1/ai/chat",{task:"general",question,code,history:aiHistory.slice(-6),consent:true});
    const answer=String(result.answer||"Model tidak mengembalikan jawaban.");
    aiHistory.push({role:"user",content:question+(code?"\n\nKode/log terpilih:\n"+code:"")},{role:"assistant",content:answer});
    renderAiMessage("assistant",answer);
    $("ai-question").value="";$("ai-code").value="";
  }catch(error){
    const message=error.status===503?"AI belum aktif atau kuota gratis harian telah habis. Tidak ada biaya yang dialihkan.":error.status===429?"Batas penggunaan sementara tercapai. Tunggu sebentar lalu coba lagi.":error.status===403?"Sesi atau izin tidak memenuhi syarat.":error.status===413?"Permintaan terlalu besar. Kurangi panjang kode/log.":"AI tidak dapat memproses permintaan saat ini.";
    renderAiMessage("assistant",message);
  }finally{
    $("ai-consent").checked=false;
    send.disabled=false;send.textContent="Kirim pesan";
  }
});
$("ai-clear").addEventListener("click",()=>{
  aiHistory.length=0;
  $("ai-question").value="";
  $("ai-code").value="";
  $("ai-consent").checked=false;
  $("ai-conversation").replaceChildren(element("p","live-empty","Percakapan dan materi lokal dibersihkan. Tidak ada riwayat percakapan yang disimpan."));
});

$("validate-b2-source")?.addEventListener("click",validateB2SourceBundle);
document.addEventListener("click",event=>{const item=event.target.closest("[data-page]");if(item){navigate(item.dataset.page);if(item.dataset.page==="team")loadTeam()}});
$("menu").addEventListener("click",()=>{const open=$("sidebar").classList.toggle("open");$("scrim").classList.toggle("show",open);$("menu").setAttribute("aria-expanded",String(open))});$("scrim").addEventListener("click",closeMenu);$("logout").addEventListener("click",logout);document.addEventListener("keydown",event=>{if(event.key==="Escape")closeMenu()});window.addEventListener("hashchange",()=>{const page=location.hash.slice(1);if(titles[page])navigate(page)});loadSession();
})();