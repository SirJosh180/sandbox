(function(){
const ROLES={pm:"Project Manager",uiux:"UI/UX Designer",fe:"Frontend Developer",be:"Backend Developer",qa:"QA Tester",devops:"DevOps Engineer"};
const SHORT={pm:"PM",uiux:"UI/UX",fe:"FE",be:"BE",qa:"QA",devops:"OPS"};
const STATUSES=["pending","shortlisted","accepted","rejected"];
const $=s=>document.querySelector(s);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const state={status:"",role:"",q:"",sort:"newest",cohort:"",apps:[],stats:{},roleCounts:{}};
let me={areas:[]};
const VIEWS=["overview","applicants","content","reviews","projects","messages","settings"];
const VIEW_AREA={overview:["overview"],applicants:["applicants"],content:["content"],reviews:["reviews"],projects:["projects"],messages:["messages"],settings:["settings","team","audit","backup"]};
const canView=v=>VIEW_AREA[v].some(a=>me.areas.includes(a));
const can=a=>me.areas.includes(a);
let lastFocus=null;

async function api(path,opts={}){
  const res=await fetch(path,{credentials:"same-origin",headers:{"Content-Type":"application/json"},...opts});
  const body=await res.json().catch(()=>({}));
  if(res.status===401&&path!=="/api/admin/login"){showLogin();throw new Error(body.error||"Sign in again.");}
  if(!res.ok)throw new Error(body.error||"Something went wrong.");
  return body;
}
function toast(msg){const t=$("#toast");t.textContent=msg;t.hidden=false;clearTimeout(toast._t);toast._t=setTimeout(()=>t.hidden=true,2400);}
const fmtDate=iso=>{const d=new Date(iso);return d.toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});};
const fmtDateTime=iso=>new Date(iso).toLocaleString(undefined,{dateStyle:"medium",timeStyle:"short"});

// ---------- auth ----------
const VIEW_EL={overview:"#overviewView",applicants:"#appView",content:"#contentView",messages:"#messagesView",reviews:"#reviewsView",projects:"#projectsView",settings:"#settingsView"};
function showLogin(){Object.values(VIEW_EL).concat(["#nav","#menuBtn"]).forEach(x=>$(x).hidden=true);closeNav();document.body.classList.remove("signed");$("#who").hidden=true;$("#loginView").hidden=false;closeDrawer();authForm(resetToken?"reset":"login");setTimeout(()=>(resetToken?$("#rsPass"):$("#lEmail")).focus(),50);}
function showApp(m){
  // mentors have their own portal; owners and officers can open it from the sidebar
  if(m.role==="mentor"){location.replace("/mentor");return;}
  $("#mentorLink").hidden=!m.areas.includes("mentoring");
  me=m;signedIn=true;
  $("#loginView").hidden=true;$("#nav").hidden=false;$("#menuBtn").hidden=false;$("#who").hidden=false;document.body.classList.add("signed");
  $("#whoEmail").textContent=m.email;$("#sideEmail").textContent=m.email+" · "+m.role;$("#whoEmail").title=m.role+(m.role==="mentor"&&m.paths.length?" · "+m.paths.map(p=>ROLES[p]).join(", "):"");
  document.querySelectorAll("#nav a[data-view]").forEach(a=>a.hidden=!canView(a.dataset.view));
  if(can("applicants"))loadCohorts();
  route();
}
let signedIn=false;
function route(){
  if(!signedIn)return;
  let [v,arg]=location.hash.slice(1).split("/");
  if(!VIEWS.includes(v)||!canView(v))v=VIEWS.find(canView)||"overview";
  if(window.AdminViews&&AdminViews.guard&&!AdminViews.guard(v))return;
  for(const [k,el] of Object.entries(VIEW_EL))$(el).hidden=k!==v;
  document.querySelectorAll("#nav a").forEach(a=>a.setAttribute("aria-current",a.dataset.view===v?"page":"false"));
  if(v==="applicants"){try{const f=sessionStorage.getItem("sbx-status-filter");if(f){state.status=f;sessionStorage.removeItem("sbx-status-filter");}}catch(e){}load();}else if(v==="messages"){if(window.AdminChat)AdminChat.messages(arg);}else if(v==="reviews"||v==="projects"){if(window.AdminWork)AdminWork[v]();}else if(v==="settings"){if(window.AdminTeam)AdminTeam.settings();}else if(window.AdminViews)AdminViews[v]();
  closeNav();window.scrollTo(0,0);
  if(window.AdminChat&&v!=="messages")AdminChat.refreshBadge();
}
window.addEventListener("hashchange",route);

// ---------- sidebar (drawer on phone) ----------
const phoneNav=matchMedia("(max-width:960px)");
function openNav(){if(!phoneNav.matches)return;$("#nav").classList.add("open");$("#navScrim").hidden=false;$("#menuBtn").setAttribute("aria-expanded","true");const a=$("#nav a[aria-current=page]")||$("#nav a:not([hidden])");if(a)a.focus();}
function closeNav(){const n=$("#nav");if(!n.classList.contains("open"))return;n.classList.remove("open");$("#navScrim").hidden=true;$("#menuBtn").setAttribute("aria-expanded","false");if(n.contains(document.activeElement))$("#menuBtn").focus();}
$("#menuBtn").addEventListener("click",openNav);
$("#menuClose").addEventListener("click",closeNav);
$("#navScrim").addEventListener("click",closeNav);
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&$("#nav").classList.contains("open"))closeNav();});
phoneNav.addEventListener("change",closeNav);
$("#nav").addEventListener("click",e=>{const b=e.target.closest("[data-proxy]");if(b){closeNav();$("#"+b.dataset.proxy).click();}else if(e.target.closest("a"))closeNav();});
// keep the sidebar tucked under the top bar whatever its height
new ResizeObserver(()=>document.documentElement.style.setProperty("--top-h",$(".topbar").offsetHeight+"px")).observe($(".topbar"));
$("#loginForm").addEventListener("submit",async e=>{
  e.preventDefault();$("#loginErr").textContent="";
  const email=$("#lEmail").value.trim(),password=$("#lPass").value;
  if(!email||!password){$("#loginErr").textContent="Enter your email and password.";return;}
  try{const r=await api("/api/admin/login",{method:"POST",body:JSON.stringify({email,password})});$("#lPass").value="";showApp(r);}
  catch(err){$("#loginErr").textContent=err.message;}
});
// forgot password, and the reset / invite link: /admin#reset=<token>
const resetToken=(location.hash.match(/^#reset=([\w-]+)/)||[])[1];
if(resetToken)history.replaceState(null,"",location.pathname);
function authForm(which){$("#loginForm").hidden=which!=="login";$("#forgotForm").hidden=which!=="forgot";$("#resetForm").hidden=which!=="reset";$("#loginTitle").textContent={login:"Sign in",forgot:"Reset your password",reset:"Choose a password"}[which];}
document.querySelectorAll("#loginView [data-cubit]").forEach(el=>{if(window.Cubit)el.innerHTML=Cubit.svg(el.dataset.cubit);});
$("#forgotLink").onclick=()=>{$("#fgEmail").value=$("#lEmail").value;$("#fgOk").hidden=true;authForm("forgot");$("#fgEmail").focus();};
$("#fgBack").onclick=()=>{authForm("login");$("#lEmail").focus();};
$("#forgotForm").addEventListener("submit",async e=>{
  e.preventDefault();$("#fgErr").textContent="";$("#fgOk").hidden=true;
  const email=$("#fgEmail").value.trim();if(!email){$("#fgErr").textContent="Enter your admin email.";return;}
  try{const r=await api("/api/admin/forgot",{method:"POST",body:JSON.stringify({email})});$("#fgOk").textContent=r.emailOn?r.message:"Email isn't set up for SandBox yet, so no link was sent. Ask an owner to make you a reset link in Team & settings.";$("#fgOk").hidden=false;}
  catch(err){$("#fgErr").textContent=err.message;}
});
$("#resetForm").addEventListener("submit",async e=>{
  e.preventDefault();$("#rsErr").textContent="";
  const password=$("#rsPass").value;if(password.length<10){$("#rsErr").textContent="Use at least 10 characters.";return;}
  try{await api("/api/admin/reset",{method:"POST",body:JSON.stringify({token:resetToken,password})});$("#rsPass").value="";
    const m=await api("/api/admin/me");toast("Password saved");showApp(m);}
  catch(err){$("#rsErr").textContent=err.message;}
});
// cohorts for the applicants filter and the drawer
let cohorts=[];
async function loadCohorts(){
  try{const r=await api("/api/admin/settings");cohorts=r.cohorts.map(c=>c.name);
    $("#cohortSel").innerHTML=`<option value="">All cohorts</option>`+cohorts.map(c=>`<option value="${esc(c)}"${state.cohort===c?" selected":""}>${esc(c)}${c===r.currentCohort?" (current)":""}</option>`).join("");}
  catch(e){}
}
$("#logoutBtn").onclick=async()=>{await api("/api/admin/logout",{method:"POST"}).catch(()=>{});showLogin();};

// ---------- list ----------
function qs(){const p=new URLSearchParams();if(state.cohort)p.set("cohort",state.cohort);if(state.status)p.set("status",state.status);if(state.role)p.set("role",state.role);if(state.q)p.set("q",state.q);if(state.sort)p.set("sort",state.sort);return p.toString();}
async function load(){
  try{const r=await api("/api/admin/applications?"+qs());state.apps=r.applications;state.stats=r.stats;state.roleCounts=r.roleCounts;render();}
  catch(err){if(!$("#appView").hidden)toast(err.message);}
}
function render(){
  const s=state.stats;
  $("#stats").innerHTML=[["","All applicants",s.total]].concat(STATUSES.map(k=>[k,k,s[k]])).map(([k,label,n])=>
    `<button class="stat" type="button" data-status="${k}" aria-pressed="${state.status===k}"><span class="k">${k?`<span class="dot ${k}"></span>`:""}${esc(label)}</span><span class="n">${n||0}</span></button>`).join("");
  $("#rolebar").innerHTML=[["","All roles"]].concat(Object.entries(ROLES)).map(([k,label])=>
    `<button type="button" data-role="${k}" aria-pressed="${state.role===k}">${esc(label)}${k?`<b>${state.roleCounts[k]||0}</b>`:""}</button>`).join("");
  const rows=$("#rows");
  rows.innerHTML=state.apps.map(a=>`<tr tabindex="0" data-id="${a.id}">
    <td><div class="name">${esc(a.firstName+" "+a.lastName)}</div><div class="sub">${esc(a.email)}</div></td>
    <td><div>${esc(a.school)}</div><div class="sub">${esc(a.course)} · ${esc(a.year)}</div></td>
    <td>${a.roles.map(r=>`<span class="rtag" title="${esc(ROLES[r])}">${SHORT[r]}</span>`).join("")}</td>
    <td>${esc(a.level)}</td>
    <td><span class="status"><span class="dot ${a.status}"></span>${a.status}</span>${a.assignedPath?`<div class="sub" style="margin-top:.35rem">path: ${esc(ROLES[a.assignedPath])}</div>`:""}</td>
    <td class="ref">${esc(a.ref)}</td>
    <td class="date">${fmtDate(a.createdAt)}</td></tr>`).join("");
  const empty=$("#empty");
  const filtered=state.status||state.role||state.q;
  if(!state.apps.length){
    empty.hidden=false;
    empty.innerHTML=(window.Cubit?`<div class="cubit-inline" style="width:140px">${Cubit.svg(filtered?"hmm":"hello")}</div>`:"")+(filtered?`<strong>No applicants match these filters</strong><span>Try a different search, role or status.</span>`:`<strong>No applications yet</strong><span>When students submit the form on the public site, they'll show up here.</span>`);
  }else empty.hidden=true;
  $("#countLine").textContent=state.apps.length?`showing ${state.apps.length} of ${s.total} applicant${s.total===1?"":"s"}`:"";
}
$("#stats").addEventListener("click",e=>{const b=e.target.closest(".stat");if(!b)return;state.status=b.dataset.status;load();});
$("#rolebar").addEventListener("click",e=>{const b=e.target.closest("button");if(!b)return;state.role=b.dataset.role;load();});
let qt;$("#q").addEventListener("input",e=>{clearTimeout(qt);qt=setTimeout(()=>{state.q=e.target.value.trim();load();},250);});
$("#sort").addEventListener("change",e=>{state.sort=e.target.value;load();});
$("#cohortSel").addEventListener("change",e=>{state.cohort=e.target.value;load();});
$("#rows").addEventListener("click",e=>{const tr=e.target.closest("tr");if(tr)openDrawer(Number(tr.dataset.id));});
$("#rows").addEventListener("keydown",e=>{if(e.key==="Enter"){const tr=e.target.closest("tr");if(tr)openDrawer(Number(tr.dataset.id));}});
$("#csvBtn").onclick=()=>{location.href="/api/admin/applications.csv?"+qs();};

// ---------- detail drawer ----------
async function openDrawer(id){
  lastFocus=document.activeElement;
  let a;try{a=await api("/api/admin/applications/"+id);}catch(err){toast(err.message);return;}
  const d=$("#drawer");
  d.innerHTML=`<header><div><span class="label mono">${esc(a.ref)}</span><h2 id="dName" style="margin-top:.4rem">${esc(a.firstName+" "+a.lastName)}</h2>
      <div class="sub" style="color:var(--muted);margin-top:.3rem;font-size:.9rem">Applied ${fmtDateTime(a.createdAt)}</div></div>
      <button class="x" type="button" id="dClose" aria-label="Close">×</button></header>
    <div class="content">
      <div><span class="label">Status</span><div class="status-pick" id="dStatus" style="margin-top:.6rem">${STATUSES.map(s=>`<button type="button" data-s="${s}" aria-pressed="${a.status===s}"><span class="dot ${s}"></span>${s}</button>`).join("")}</div>
        <label class="check" style="display:flex;gap:.5rem;align-items:center;margin-top:.7rem;font-size:.88rem;color:var(--muted)"><input type="checkbox" id="dNotify" checked> Email ${esc(a.firstName)} when I change the status${me.emailOn?"":" (email isn't set up yet)"}</label></div>
      <div class="field"><label for="dCohort">Cohort</label><select id="dCohort">${[...new Set([a.cohort,...cohorts].filter(Boolean))].map(c=>`<option${c===a.cohort?" selected":""}>${esc(c)}</option>`).join("")}</select></div>
      <div class="field"><label for="dPath">Assigned path</label>
        <select id="dPath"><option value="">Not assigned yet</option>${Object.entries(ROLES).map(([k,v])=>`<option value="${k}"${a.assignedPath===k?" selected":""}>${esc(v)}${a.roles.includes(k)?" (chosen by student)":""}</option>`).join("")}</select>
        <span class="hint">The path sets the modules and workspace the student sees in their portal once they're accepted.${a.hasAccount?"":" This student hasn't set up a portal account yet."}</span></div>
      <dl class="kv">
        <dt>Email</dt><dd><span id="dEmail">${esc(a.email)}</span> <button class="btn btn-ghost btn-sm" type="button" id="copyEmail" style="padding:.2rem .55rem;font-size:.75rem;margin-left:.3rem">Copy</button></dd>
        <dt>School</dt><dd>${esc(a.school)}</dd>
        <dt>Course</dt><dd>${esc(a.course)} · ${esc(a.year)}</dd>
        <dt>Roles</dt><dd>${a.roles.map(r=>esc(ROLES[r])).join(", ")}</dd>
        <dt>Level</dt><dd>${esc(a.level)}</dd>
        <dt>Skills</dt><dd class="${a.skills.length?"":"empty"}">${a.skills.length?a.skills.map(s=>`<span class="rtag">${esc(s)}</span>`).join(""):"none listed"}</dd>
        <dt>Hours</dt><dd>${esc(a.hours)} per week</dd>
        <dt>Portfolio</dt><dd class="${a.portfolio?"":"empty"}">${a.portfolio?`<a href="${esc(a.portfolio)}" target="_blank" rel="noopener noreferrer nofollow" style="color:var(--sand)">${esc(a.portfolio)}</a>`:"not provided"}</dd>
      </dl>
      <div><span class="label">Why they want to join</span><div class="motivation" style="margin-top:.6rem">${esc(a.motivation)}</div></div>
      <div class="field"><label for="dNotes">Internal notes <span class="opt">(only admins see these)</span></label><textarea id="dNotes" maxlength="2000" placeholder="Interview notes, team placement ideas…" style="min-height:110px">${esc(a.notes)}</textarea>
        <div style="display:flex;gap:.7rem;align-items:center"><button class="btn btn-ghost btn-sm" type="button" id="saveNotes">Save notes</button><span class="saved" id="notesSaved"></span></div></div>
      ${a.studentId?`<div style="display:flex;gap:.5rem;flex-wrap:wrap"><button class="btn btn-ghost btn-sm" type="button" id="msgBtn">💬 Message ${esc(a.firstName)}</button><button class="btn btn-ghost btn-sm" type="button" id="resetBtn">Password reset link</button></div><div id="resetOut"></div>`:""}
      ${can("delete")?`<div class="danger-zone" id="dz"><button class="btn btn-danger btn-sm" type="button" id="delBtn">Delete application</button></div>`:""}
    </div>`;
  d.hidden=false;$("#scrim").hidden=false;document.body.style.overflow="hidden";
  $("#dClose").focus();
  $("#dClose").onclick=closeDrawer;
  $("#dStatus").onclick=async e=>{const b=e.target.closest("button");if(!b)return;
    try{const u=await api("/api/admin/applications/"+a.id,{method:"PATCH",body:JSON.stringify({status:b.dataset.s,notify:$("#dNotify").checked})});
      a.status=u.status;$("#dStatus").querySelectorAll("button").forEach(x=>x.setAttribute("aria-pressed",x.dataset.s===u.status));toast("Marked as "+u.status+(u.emailed?" · email sent":""));load();}
    catch(err){toast(err.message);}};
  $("#dPath").onchange=async e=>{
    try{const u=await api("/api/admin/applications/"+a.id,{method:"PATCH",body:JSON.stringify({assignedPath:e.target.value||null})});a.assignedPath=u.assignedPath;
      toast(u.assignedPath?`Path set to ${ROLES[u.assignedPath]}`+(u.status==="accepted"?"":". Mark them accepted so they can see it."):"Path cleared");load();}
    catch(err){toast(err.message);}
  };
  $("#saveNotes").onclick=async()=>{try{await api("/api/admin/applications/"+a.id,{method:"PATCH",body:JSON.stringify({notes:$("#dNotes").value})});$("#notesSaved").textContent="saved";setTimeout(()=>$("#notesSaved").textContent="",2000);}catch(err){toast(err.message);}};
  if($("#msgBtn"))$("#msgBtn").onclick=()=>{closeDrawer();location.hash="messages/"+a.studentId;};
  $("#dCohort").onchange=async e=>{try{const u=await api("/api/admin/applications/"+a.id,{method:"PATCH",body:JSON.stringify({cohort:e.target.value})});a.cohort=u.cohort;toast("Moved to "+u.cohort);load();}catch(err){toast(err.message);}};
  if($("#resetBtn"))$("#resetBtn").onclick=async()=>{
    try{const r=await api(`/api/admin/students/${a.studentId}/reset-link`,{method:"POST"});
      $("#resetOut").innerHTML=`<div class="field" style="margin-top:.4rem"><label for="resetUrl">Send this link to ${esc(a.firstName)}. It works once, for ${r.expiresInHours} hours.</label><input id="resetUrl" type="text" readonly value="${esc(r.url)}"></div>`;
      $("#resetUrl").select();try{await navigator.clipboard.writeText(r.url);toast("Link copied");}catch(e){}}
    catch(err){toast(err.message);}};
  $("#copyEmail").onclick=async()=>{try{await navigator.clipboard.writeText(a.email);toast("Email copied");}catch{const r=document.createRange();r.selectNodeContents($("#dEmail"));const s=getSelection();s.removeAllRanges();s.addRange(r);}};
  if($("#delBtn"))$("#delBtn").onclick=()=>{
    $("#dz").innerHTML=`<span style="font-size:.9rem">Delete this application for good?</span><button class="btn btn-danger btn-sm" type="button" id="delYes">Yes, delete</button><button class="btn btn-ghost btn-sm" type="button" id="delNo">Keep it</button>`;
    $("#delNo").onclick=()=>openDrawer(a.id);
    $("#delYes").onclick=async()=>{try{await api("/api/admin/applications/"+a.id,{method:"DELETE"});closeDrawer();toast("Application deleted");load();}catch(err){toast(err.message);}};
  };
}
function closeDrawer(){$("#drawer").hidden=true;$("#scrim").hidden=true;document.body.style.overflow="";if(lastFocus&&document.contains(lastFocus))lastFocus.focus();}
$("#scrim").onclick=closeDrawer;
document.addEventListener("keydown",e=>{if(e.key==="Escape"){if(!$("#modal").hidden)closeModal();else if(!$("#drawer").hidden)closeDrawer();}});

// ---------- change password ----------
function closeModal(){$("#modal").hidden=true;$("#scrim").hidden=$("#drawer").hidden;}
$("#pwBtn").onclick=()=>{
  const m=$("#modal");
  m.innerHTML=`<form class="card" id="pwForm" novalidate><h3>Change password</h3>
    <div class="field"><label for="pwCur">Current password</label><input id="pwCur" type="password" autocomplete="current-password"></div>
    <div class="field"><label for="pwNew">New password</label><input id="pwNew" type="password" autocomplete="new-password"><span class="hint">At least 10 characters.</span></div>
    <div class="form-err" id="pwErr" role="alert"></div>
    <div style="display:flex;gap:.6rem;justify-content:flex-end"><button class="btn btn-ghost btn-sm" type="button" id="pwCancel">Cancel</button><button class="btn btn-primary btn-sm" type="submit">Update password</button></div></form>`;
  m.hidden=false;$("#scrim").hidden=false;$("#pwCur").focus();
  $("#pwCancel").onclick=closeModal;
  $("#pwForm").onsubmit=async e=>{e.preventDefault();
    try{await api("/api/admin/password",{method:"POST",body:JSON.stringify({current:$("#pwCur").value,next:$("#pwNew").value})});closeModal();toast("Password updated");}
    catch(err){$("#pwErr").textContent=err.message;}};
};

window.SBX={api,toast,esc,ROLES,openApplicant:openDrawer,go:v=>{location.hash=v;},me:()=>me,refreshCohorts:loadCohorts};
// ---------- boot ----------
if(resetToken)showLogin();
else fetch("/api/admin/me",{credentials:"same-origin"}).then(r=>r.ok?r.json():null).then(m=>m?showApp(m):showLogin()).catch(showLogin);
})();
