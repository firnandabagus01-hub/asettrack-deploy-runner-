(()=>{"use strict";
const $=id=>document.getElementById(id),views=[...document.querySelectorAll("[data-view]")],nav=[...document.querySelectorAll(".nav")];
const titles={dashboard:"Dashboard",android:"AsetTrack Android",website:"AsetTrack Website",build:"Build Center",code:"Code Studio",ai:"AI Assistant",backup:"Backup & Restore",security:"Security",activity:"Activity Log"};
let session=null,expiry=null,toastTimer=null;
function toast(message){const el=$("toast");el.textContent=message;el.classList.add("show");clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove("show"),3000)}
function closeMenu(){$("sidebar").classList.remove("open");$("scrim").classList.remove("show");$("menu").setAttribute("aria-expanded","false")}
function navigate(page){if(!titles[page])page="dashboard";views.forEach(v=>{const active=v.dataset.view===page;v.classList.toggle("active",active);v.setAttribute("aria-hidden",String(!active))});nav.forEach(n=>{const active=n.dataset.page===page;n.classList.toggle("active",active);if(active)n.setAttribute("aria-current","page");else n.removeAttribute("aria-current")});$("crumb").textContent=titles[page];document.title=titles[page]+" Â· PALAPA DevStudio";history.replaceState(null,"","#"+page);closeMenu();$("content").focus({preventScroll:true});window.scrollTo({top:0,behavior:"smooth"})}
async function loadSession(){try{const response=await fetch("/whoami",{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}});if(!response.ok)throw Error("NO_SESSION");const data=await response.json();if(!data.authenticated||!data.csrf_token||!data.expires_at)throw Error("INVALID_SESSION");session=data;const email=String(data.email||"Akun PALAPA");$("email").textContent=email;$("avatar").textContent=(email[0]||"P").toUpperCase();$("role").textContent=String(data.role||"viewer").replaceAll("_"," ");$("today").textContent=new Intl.DateTimeFormat("id-ID",{weekday:"long",day:"numeric",month:"long",year:"numeric"}).format(new Date());expiry=setTimeout(()=>{toast("Sesi berakhir. Silakan masuk kembali.");setTimeout(()=>location.replace("/login"),850)},Math.max(0,data.expires_at*1000-Date.now()));const page=location.hash.slice(1);navigate(titles[page]?page:"dashboard");loadWorkspaceData()}catch{location.replace("/login")}}
async function logout(){const button=$("logout");if(!session)return location.replace("/login");button.disabled=true;try{const response=await fetch("/logout",{method:"POST",credentials:"same-origin",cache:"no-store",headers:{"x-csrf-token":session.csrf_token}});if(!response.ok)throw Error("LOGOUT_FAILED");clearTimeout(expiry);session=null;location.replace("/login")}catch{button.disabled=false;toast("Tidak dapat mengakhiri sesi. Periksa koneksi lalu coba kembali.")}}

const workspaceState={projects:[],loadedProjects:[],jobs:new Map(),revisions:new Map(),events:new Map(),selectedProject:"all",api:"pending"};
function element(tag,className,text){const node=document.createElement(tag);if(className)node.className=className;if(text!==undefined)node.textContent=String(text);return node}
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
  if(error.status===503)return "API masih terkunci. D1, rate limiter, dan feature flag belum diaktifkan; tidak ada data simulasi.";
  if(error.status===429)return "Batas permintaan tercapai. Coba lagi setelah beberapa saat.";
  if(error.status===401)return "Sesi tidak valid. Silakan masuk kembali.";
  return "Data belum dapat dimuat. Tidak ada status yang diasumsikan berhasil.";
}
async function apiGet(path){
  const response=await fetch(path,{credentials:"same-origin",cache:"no-store",headers:{accept:"application/json"}});
  if(response.status===401){location.replace("/login");throw Object.assign(Error("unauthorized"),{status:401})}
  let data={};try{data=await response.json()}catch{}
  if(!response.ok)throw Object.assign(Error(data.error||"request_failed"),{status:response.status});
  return data;
}
function renderWorkspaceFailure(error){
  workspaceState.api="locked";
  const message=apiFailureMessage(error);
  for(const view of ["dashboard","android","website","build","code","activity"]){
    const panel=workspacePanel(view,"Koneksi metadata belum aktif",message);
    if(panel)panel.dataset.state="locked";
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
  refresh.type="button";refresh.addEventListener("click",async()=>{refresh.disabled=true;refresh.textContent="Memuat…";await loadWorkspaceData()});
  controls.append(label,refresh);panel.append(controls);
}
async function loadWorkspaceData(){
  try{
    const result=await apiGet("/api/v1/projects");
    workspaceState.projects=Array.isArray(result.projects)?result.projects:[];
    workspaceState.loadedProjects=workspaceState.projects.slice(0,5);
    workspaceState.jobs.clear();workspaceState.revisions.clear();workspaceState.events.clear();
    // Bound fan-out to avoid exhausting free-tier API rate limits on a large workspace.
    for(const project of workspaceState.loadedProjects){
      const [jobs,revisions,events]=await Promise.all([
        apiGet("/api/v1/projects/"+encodeURIComponent(project.slug)+"/jobs"),
        apiGet("/api/v1/projects/"+encodeURIComponent(project.slug)+"/revisions"),
        apiGet("/api/v1/projects/"+encodeURIComponent(project.slug)+"/audit-events")
      ]);
      workspaceState.jobs.set(project.slug,jobs.jobs||[]);
      workspaceState.revisions.set(project.slug,revisions.revisions||[]);
      workspaceState.events.set(project.slug,events.events||[]);
    }
    workspaceState.api="ready";renderWorkspaceData();
  }catch(error){renderWorkspaceFailure(error)}
}
function renderWorkspaceData(){
  const projects=workspaceState.projects;
  const loaded=workspaceState.loadedProjects;
  const allJobs=loaded.flatMap(project=>(workspaceState.jobs.get(project.slug)||[]).map(job=>({...job,project_slug:project.slug,project_name:projectLabel(project)})));
  const allRevisions=loaded.flatMap(project=>(workspaceState.revisions.get(project.slug)||[]).map(revision=>({...revision,project_slug:project.slug,project_name:projectLabel(project)})));
  const allEvents=loaded.flatMap(project=>(workspaceState.events.get(project.slug)||[]).map(event=>({...event,project_slug:project.slug,project_name:projectLabel(project)})));
  const selected=workspaceState.selectedProject;
  const filterRows=rows=>selected==="all"?rows:rows.filter(row=>row.project_slug===selected);
  const metricCards=document.querySelectorAll(".metrics article");
  const metricValues=document.querySelectorAll(".metrics article b");
  if(metricCards[1]){const label=metricCards[1].querySelector("small");const detail=metricCards[1].querySelector("p");if(label)label.textContent="REGISTERED REVISIONS";if(detail)detail.textContent="Metadata SHA-256 terdaftar"}
  if(metricValues[0])metricValues[0].textContent=String(projects.length).padStart(2,"0");
  if(metricValues[1])metricValues[1].textContent=String(allRevisions.length).padStart(2,"0");
  if(metricValues[2])metricValues[2].textContent=String(allJobs.filter(job=>["queued","running"].includes(job.status)).length).padStart(2,"0");
  const projectRows=projects.map(project=>({title:projectLabel(project),detail:"Slug: "+project.slug+" · Role: "+project.role}));
  for(const view of ["dashboard","android","website"]){
    const panel=workspacePanel(view,view==="dashboard"?"Proyek terdaftar":view==="android"?"Metadata Android terverifikasi":"Metadata Website terverifikasi","Data dibaca dari API DevStudio dengan keanggotaan proyek.");
    appendRows(panel,view==="dashboard"?projectRows:projects.filter(project=>view==="android"?/android|mobile|group/i.test(project.slug+" "+project.display_name):/web|website/i.test(project.slug+" "+project.display_name)).map(project=>({title:projectLabel(project),detail:"Role: "+project.role+" · "+project.slug})),"Belum ada proyek aktif yang dapat diakses akun ini.");
  }
  const buildPanel=workspacePanel("build","Riwayat build","Hanya metadata job yang dikembalikan API; belum ada tombol eksekusi build.");
  addProjectControls(buildPanel);
  const jobRows=filterRows(allJobs).map(job=>({title:job.project_name+" · "+job.target+" · "+job.status,detail:job.environment+" · "+dateLabel(job.created_at)+" · "+job.job_id}));
  appendRows(buildPanel,jobRows,"Belum ada riwayat build untuk filter ini. Build tetap nonaktif sampai sumber, runner, dan gate Staging terverifikasi.");
  const codePanel=workspacePanel("code","Revisi source terdaftar","Mode hanya-baca. Tidak ada editor yang menulis ke source lokal atau membuat patch otomatis.");
  addProjectControls(codePanel);
  const revisionRows=filterRows(allRevisions).map(revision=>({title:revision.project_name+" · Revisi "+revision.revision_id,detail:"Source SHA-256: "+revision.source_sha256+" · Manifest: "+revision.manifest_sha256+" · "+dateLabel(revision.created_at)}));
  appendRows(codePanel,revisionRows,"Belum ada revisi source untuk filter ini. Editor dan penyimpanan patch masih terkunci.");
  const activityPanel=workspacePanel("activity","Audit events","Catatan audit dibatasi ke anggota proyek dan metadata yang telah diminimalkan.");
  addProjectControls(activityPanel);
  const eventRows=filterRows(allEvents).map(event=>({title:event.project_name+" · "+event.action+" · "+event.resource_type,detail:event.actor_id+" · "+event.resource_id+" · "+dateLabel(event.created_at)}));
  appendRows(activityPanel,eventRows,"Belum ada event audit untuk filter ini.");
  const backup=workspacePanel("backup","Status kesiapan backup","Tidak ada operasi upload atau restore yang dijalankan dari dashboard.");
  appendRows(backup,[{title:"B2 primary vault · menunggu verifikasi biaya",detail:"Smoke test objek uji saja; source belum diunggah."},{title:"Dropbox secondary · kuota belum diverifikasi",detail:"Tidak ada payload backup yang dikirim."},{title:"Restore · hanya ke direktori kosong baru",detail:"Butuh review independen dan checksum cocok."}],"");
}
document.addEventListener("click",event=>{const item=event.target.closest("[data-page]");if(item)navigate(item.dataset.page)});
$("menu").addEventListener("click",()=>{const open=$("sidebar").classList.toggle("open");$("scrim").classList.toggle("show",open);$("menu").setAttribute("aria-expanded",String(open))});$("scrim").addEventListener("click",closeMenu);$("logout").addEventListener("click",logout);document.addEventListener("keydown",event=>{if(event.key==="Escape")closeMenu()});window.addEventListener("hashchange",()=>{const page=location.hash.slice(1);if(titles[page])navigate(page)});loadSession();
})();