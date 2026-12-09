(function(){
const ROLE_NAMES={pm:"Project Manager",uiux:"UI/UX Designer",fe:"Frontend Developer",be:"Backend Developer",qa:"QA Tester",devops:"DevOps Engineer"};
const $=s=>document.querySelector(s);
const esc=s=>String(s??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const fmt=iso=>new Date(iso).toLocaleDateString(undefined,{month:"short",day:"numeric",year:"numeric"});
function toast(m){const t=$("#toast");t.textContent=m;t.hidden=false;clearTimeout(toast.t);toast.t=setTimeout(()=>t.hidden=true,2200);}
function drawCubits(root){(root||document).querySelectorAll("[data-cubit]").forEach(el=>{el.innerHTML=Cubit.svg(el.dataset.cubit);});}
async function api(path,opts={}){
  const res=await fetch(path,{credentials:"same-origin",headers:{"Content-Type":"application/json"},...opts});
  const body=await res.json().catch(()=>({}));
  if(!res.ok){const e=new Error(body.error||"Something went wrong. Try again.");e.status=res.status;throw e;}
  return body;
}
function setAccent(path){
  const r=document.documentElement.style;
  if(path){r.setProperty("--accent",path.accent);r.setProperty("--accent-ink",path.accentInk);$("#tag").textContent=path.code+" path";}
  else{r.removeProperty("--accent");r.removeProperty("--accent-ink");$("#tag").textContent="Student portal";}
}

// ---------- auth ----------
function showAuth(){if(window.CubitBuddy)CubitBuddy.hide();if(window.VOffice)VOffice.unmount();setAccent(null);$("#dashView").hidden=true;$("#who").hidden=true;$("#authView").hidden=false;drawCubits($("#authView"));}
function tab(which){
  const setup=which==="setup";
  $("#tabIn").setAttribute("aria-selected",!setup);$("#tabSetup").setAttribute("aria-selected",setup);
  $("#inForm").hidden=which!=="in";$("#setupForm").hidden=!setup;$("#forgotForm").hidden=which!=="forgot";$("#resetForm").hidden=which!=="reset";
}
$("#tabIn").onclick=()=>tab("in");$("#tabSetup").onclick=()=>tab("setup");
$("#forgotLink").onclick=()=>{$("#fgEmail").value=$("#inEmail").value;$("#fgOk").hidden=true;tab("forgot");$("#fgEmail").focus();};
$("#fgBack").onclick=()=>tab("in");
if(location.hash==="#setup")tab("setup");
// a reset link from email: /portal#reset=<token>
const resetToken=(location.hash.match(/^#reset=([\w-]+)/)||[])[1];
if(resetToken){history.replaceState(null,"",location.pathname);tab("reset");}
$("#forgotForm").addEventListener("submit",async e=>{
  e.preventDefault();$("#fgErr").textContent="";$("#fgOk").hidden=true;
  const email=$("#fgEmail").value.trim();
  if(!email){$("#fgErr").textContent="Enter the email you applied with.";return;}
  try{const r=await api("/api/student/forgot",{method:"POST",body:JSON.stringify({email})});$("#fgOk").textContent=r.message;$("#fgOk").hidden=false;}
  catch(err){$("#fgErr").textContent=err.message;}
});
$("#resetForm").addEventListener("submit",async e=>{
  e.preventDefault();$("#rsErr").textContent="";
  const password=$("#rsPass").value;
  if(password.length<8){$("#rsErr").textContent="Use at least 8 characters for your password.";return;}
  try{await api("/api/student/reset",{method:"POST",body:JSON.stringify({token:resetToken,password})});$("#rsPass").value="";tab("in");toast("Password saved");load();}
  catch(err){$("#rsErr").textContent=err.message;}
});
$("#inForm").addEventListener("submit",async e=>{
  e.preventDefault();$("#inErr").textContent="";
  const email=$("#inEmail").value.trim(),password=$("#inPass").value;
  if(!email||!password){$("#inErr").textContent="Enter your email and password.";return;}
  try{await api("/api/student/login",{method:"POST",body:JSON.stringify({email,password})});$("#inPass").value="";load();}
  catch(err){$("#inErr").textContent=err.message;}
});
$("#setupForm").addEventListener("submit",async e=>{
  e.preventDefault();$("#suErr").textContent="";
  const email=$("#suEmail").value.trim(),ref=$("#suRef").value.trim(),password=$("#suPass").value;
  if(!email||!ref){$("#suErr").textContent="Enter your email and reference number.";return;}
  if(password.length<8){$("#suErr").textContent="Use at least 8 characters for your password.";return;}
  try{await api("/api/student/claim",{method:"POST",body:JSON.stringify({email,ref,password})});$("#suPass").value="";toast("Account created");load();}
  catch(err){$("#suErr").textContent=err.message;}
});
$("#logoutBtn").onclick=async()=>{stopChat();if(window.VOffice)VOffice.unmount();chat.msgs=[];chat.lastId=0;await api("/api/student/logout",{method:"POST"}).catch(()=>{});showAuth();};

// ---------- dashboard ----------
let state=null;
async function load(){
  try{state=await api("/api/student/me");}
  catch(err){if(err.status===401)return showAuth();toast(err.message);return;}
  $("#authView").hidden=true;$("#who").hidden=false;$("#whoEmail").textContent=state.email;
  render();
  if(!chat.timer)startChat();
  clearInterval(load.t);load.t=setInterval(()=>{if(!document.hidden)refreshMe();},60000);
}
// pick up grades, returns and new projects without a reload
const sig=st=>JSON.stringify([st.application&&st.application.status,st.application&&st.application.assignedPath,st.progress,Object.values(st.submissions||{}).map(x=>[x.id,x.status,x.reviewedAt]),(st.projects||[]).map(x=>[x.id,x.updatedAt,x.members.length])]);
async function refreshMe(){
  if(!state)return;
  let next;try{next=await api("/api/student/me");}catch(err){if(err.status===401){clearInterval(load.t);showAuth();}return;}
  if(sig(next)===sig(state))return;
  const busy=document.querySelector(".sub-form")||document.querySelector(".player:not([hidden])")||(document.activeElement&&document.activeElement.closest&&document.activeElement.closest(".vo-form"));
  state=next;
  if(busy){if(window.CubitBuddy)CubitBuddy.setContext({first:state.application?state.application.firstName:"",application:state.application,path:state.path,progress:state.progress,submissions:state.submissions||{},projects:state.projects||[],studentId:state.studentId});}
  else render();
}
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&state)refreshMe();});

function appSummary(a){
  return `<dl class="kv">
    <dt>Reference</dt><dd class="mono">${esc(a.ref)}</dd>
    <dt>Applied</dt><dd>${fmt(a.createdAt)}</dd>
    <dt>School</dt><dd>${esc(a.school)}</dd>
    <dt>Course</dt><dd>${esc(a.course)} · ${esc(a.year)}</dd>
    <dt>Roles</dt><dd>${a.roles.map(r=>esc(ROLE_NAMES[r])).join(", ")}</dd>
    <dt>Level</dt><dd>${esc(a.level)}</dd>
    <dt>Hours</dt><dd>${esc(a.hours)} / week</dd>
  </dl>`;
}
function timeline(a){
  const steps=[["Applied","We received your application."],["Under review","The SandBox team is reading applications."],["Shortlisted","You're on the shortlist for this cohort."],["Accepted","Welcome to SandBox!"],["Path assigned","Your role for this cohort is set."]];
  const at={pending:1,shortlisted:2,accepted:a.assignedPath?4:3}[a.status]??1;
  return `<ol class="timeline">${steps.map(([t,d],i)=>{const cls=i<at?"is-done":i===at?"is-now":"";return `<li class="${cls}"><span class="dotx">${i<at?"✓":""}</span><div><strong>${t}</strong><span>${d}</span></div></li>`;}).join("")}</ol>`;
}

function render(){
  const v=$("#dashView");const a=state.application;const p=state.path;
  setAccent(p);
  const first=a?esc(a.firstName):"there";
  if(!a){
    v.innerHTML=`<div class="hello"><div><span class="label">Hi ${first}</span><h1>No application yet</h1><p class="lede">We couldn't find an application for ${esc(state.email)}.</p><div class="meta"><a class="btn btn-primary btn-sm" href="/#apply">Apply now</a></div></div><div class="cubit-wrap" data-cubit="hmm"></div></div>`;
  } else if(p){
    v.innerHTML=pathView(a,p);
    bindModules();
  } else {
    const msg={
      pending:["Your application is in review","We'll email you when there's news. You can check back here any time.","hmm"],
      shortlisted:["You're on the shortlist","Nice! The team is putting cohorts together. Watch your email for next steps.","build"],
      accepted:["You're in! Your path is coming","You've been accepted. The team is choosing your path now, and your workspace will appear here once it's set.","build"],
      rejected:["Not this cohort","Thanks for applying. We couldn't place you this time, but you're welcome to apply for the next cohort.","oops"]
    }[a.status];
    v.innerHTML=`<div class="hello"><div><span class="label">Hi ${first}</span><h1>${msg[0]}</h1><p class="lede">${msg[1]}</p>
        <div class="meta"><span class="chip">${esc(a.ref)}</span><span class="chip accent">${esc(a.status)}</span>${a.status==="rejected"?`<a class="btn btn-primary btn-sm" href="/#apply">Apply again</a>`:""}</div></div>
        <div class="cubit-wrap" data-cubit="${msg[2]}"></div></div>
      ${a.status==="accepted"?officeHtml():""}
      <div class="grid"><div class="panel"><h2>Where you are</h2>${a.status==="rejected"?`<p class="muted">Your application ${esc(a.ref)} was reviewed on ${fmt(a.updatedAt)}.</p>`:timeline(a)}</div>
      <div class="panel"><h2>Your application</h2>${appSummary(a)}</div></div>`;
  }
  v.hidden=false;drawCubits(v);bindOffice();
  if(window.CubitBuddy)CubitBuddy.setContext({first:a?a.firstName:"",application:a,path:p,progress:state.progress,submissions:state.submissions||{},projects:state.projects||[],studentId:state.studentId});
}

function pathView(a,p){
  const done=new Set(state.progress);
  const pct=Math.round(p.modules.filter(m=>done.has(m.id)).length/p.modules.length*100);
  let panel="";
  if(p.panel.kind==="rituals")panel=`<div class="rituals">${p.panel.items.map(i=>`<div><strong>${esc(i.label)}</strong><p>${esc(i.detail)}</p></div>`).join("")}</div>`;
  else if(p.panel.kind==="pipeline")panel=`<div class="pipeline">${p.panel.items.map(i=>`<div><strong>${esc(i.label)}</strong><p>${esc(i.detail)}</p></div>`).join("")}</div>`;
  else panel=`<ul class="checks">${p.panel.items.map(i=>`<li>${esc(i.label)}</li>`).join("")}</ul>`;
  const panelHtml=`<div class="panel"><h2>${esc(p.panel.title)}</h2>${panel}</div>`;
  const wide=p.panel.kind==="pipeline";
  return `<div class="hello"><div><span class="label">Hi ${esc(a.firstName)} · ${esc(p.code)} path</span>
      <h1>You're our <em>${esc(p.name)}</em></h1><p class="lede">${esc(p.mission)}</p>
      <div class="meta"><span class="chip accent">● accepted</span><span class="chip">${esc(a.ref)}</span><span class="chip" id="pctChip">${pct}% of modules done</span></div></div>
      <div class="cubit-wrap" data-cubit="${pct===100?"hello":"build"}"></div></div>
    ${officeHtml()}
    ${wide?panelHtml.replace('class="panel"','class="panel" style="margin-bottom:1.5rem"'):""}
    <div class="grid">
      <div class="panel"><h2>Your modules <span class="label">${p.modules.length} modules</span></h2>
        <div class="prog"><div class="bar"><i id="bar" style="width:${pct}%"></i></div><span id="pctNum">${pct}%</span></div>
        <ol class="modules">${p.modules.map(m=>`<li class="module${done.has(m.id)?" is-done":""}" data-id="${m.id}">
          <button type="button" class="tick" aria-pressed="${done.has(m.id)}" aria-label="Mark ${esc(m.title)} as done">✓</button>
          <div><h3>${esc(m.title)}</h3><p>${esc(m.desc)}</p><div class="deliv">deliverable › ${esc(m.deliverable)}${m.due?` <span class="due${!done.has(m.id)&&new Date(m.due+"T23:59")<Date.now()?" late":""}">· due ${new Date(m.due+"T12:00").toLocaleDateString(undefined,{month:"short",day:"numeric"})}</span>`:""}</div>${activityHtml(m)}${m.video?`<button type="button" class="watch" aria-expanded="false"><span class="pl"></span>Watch video</button><div class="player" hidden></div>`:""}<div class="sub-box" data-mid="${esc(m.id)}">${subHtml(m)}</div></div>
          <span class="wk">week ${m.week}</span></li>`).join("")}</ol></div>
      <div class="stack">
        ${meetingsHtml()}
        ${announcementsHtml()}
        ${wide?"":panelHtml}
        <div class="panel"><h2>Your toolkit</h2><div class="tools">${p.tools.map(t=>`<span>${esc(t)}</span>`).join("")}</div></div>
        <div class="panel"><h2>Your application</h2>${appSummary(a)}</div>
      </div>
    </div>`;
}

// the module's activity instructions and materials from the mentor
function activityHtml(m){
  const files=m.files||[],links=m.resources||[];
  if(!m.instructions&&!files.length&&!links.length)return "";
  const icon=u=>({pdf:"📄",pptx:"📊",docx:"📝",xlsx:"📈",zip:"🗜️",png:"🖼️",jpg:"🖼️"})[(u.split(".").pop()||"").toLowerCase()]||"📎";
  return `<details class="act"><summary>Activity and materials</summary>${m.instructions?`<p class="act-ins">${esc(m.instructions)}</p>`:""}
    ${files.length||links.length?`<div class="act-mat">${files.map(f=>`<a href="${esc(f.url)}" target="_blank" rel="noopener">${icon(f.url)} ${esc(f.name)}</a>`).join("")}${links.map(r=>`<a href="${esc(r.url)}" target="_blank" rel="noopener">🔗 ${esc(r.label)}</a>`).join("")}</div>`:""}</details>`;
}
// upcoming meetings for the path, with a Join button
function meetingsHtml(){
  const list=state.meetings||[];
  if(!list.length)return "";
  const now=Date.now();
  const day=iso=>new Date(iso).toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"});
  const tm=iso=>new Date(iso).toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"});
  return `<div class="panel" id="meetings"><h2>Upcoming meetings <span class="label">${list.length>4?"Next 4":list.length+" scheduled"}</span></h2><ul class="meets">${list.slice(0,4).map(o=>{
    const live=new Date(o.startsAt)<=now&&new Date(o.endsAt)>=now,soon=!live&&new Date(o.startsAt)-now<15*60e3;
    return `<li class="${live?"live":""}"><div class="mwhen"><span>${new Date(o.startsAt).toLocaleDateString(undefined,{month:"short"})}</span><b>${new Date(o.startsAt).getDate()}</b></div>
      <div class="mbody"><strong>${esc(o.title)}</strong><small>${live?"Happening now":day(o.startsAt)+" · "+tm(o.startsAt)+" to "+tm(o.endsAt)}${o.repeat==="weekly"?" · weekly":""}</small>${o.notes?`<p>${esc(o.notes)}</p>`:""}</div>
      ${o.link?`<a class="btn btn-sm ${live||soon?"btn-accent":"btn-ghost"}" href="${esc(o.link)}" target="_blank" rel="noopener">Join</a>`:""}</li>`;}).join("")}</ul></div>`;
}

// posts from the path's mentors: sessions still to come first, then the latest notes
function announcementsHtml(){
  const list=(state.announcements||[]).slice();
  if(!list.length)return "";
  const now=Date.now(),up=a=>a.eventAt&&new Date(a.eventAt)>now-3600e3;
  list.sort((a,b)=>(up(b)-up(a))||(up(a)?new Date(a.eventAt)-new Date(b.eventAt):new Date(b.createdAt)-new Date(a.createdAt)));
  const when=iso=>new Date(iso).toLocaleString(undefined,{weekday:"short",month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  return `<div class="panel" id="mentorNews"><h2>From your mentors <span class="label">${list.length} post${list.length===1?"":"s"}</span></h2><ul class="anns">${list.slice(0,4).map(a=>`<li class="ann${up(a)?" is-up":""}">
    <strong>${esc(a.title)}</strong>${a.body?`<p>${esc(a.body)}</p>`:""}
    <div class="ann-meta">${a.eventAt?`<span class="chip accent">📅 ${when(a.eventAt)}</span>`:""}${a.link?`<a class="chip accent" href="${esc(a.link)}" target="_blank" rel="noopener">↗ Join</a>`:""}<span class="ann-by">${esc(a.by)} · ${fmt(a.createdAt)}</span></div></li>`).join("")}</ul></div>`;
}

function playerHtml(v,title){
  if(v.kind==="youtube")return `<iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(v.id)}?rel=0&autoplay=1" title="${esc(title)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen loading="lazy"></iframe>`;
  if(v.kind==="vimeo")return `<iframe src="https://player.vimeo.com/video/${encodeURIComponent(v.id)}?autoplay=1" title="${esc(title)}" allow="autoplay; fullscreen; picture-in-picture" allowfullscreen loading="lazy"></iframe>`;
  return `<video src="${esc(v.url)}" controls autoplay playsinline preload="metadata" aria-label="${esc(title)}"></video>`;
}
function bindModules(){
  document.querySelectorAll(".module .watch").forEach(btn=>{
    btn.addEventListener("click",()=>{
      const li=btn.closest(".module");const m=state.path.modules.find(x=>x.id===li.dataset.id);const pl=li.querySelector(".player");
      const open=pl.hidden;
      if(open){pl.innerHTML=playerHtml(m.video,m.title);pl.hidden=false;btn.lastChild.textContent="Hide video";}
      else{pl.innerHTML="";pl.hidden=true;btn.lastChild.textContent="Watch video";}
      btn.setAttribute("aria-expanded",open);
    });
  });
  document.querySelectorAll(".module .tick").forEach(btn=>{
    btn.addEventListener("click",async()=>{
      const li=btn.closest(".module");const id=li.dataset.id;const done=!li.classList.contains("is-done");
      li.classList.toggle("is-done",done);btn.setAttribute("aria-pressed",done);
      try{await api("/api/student/modules/"+encodeURIComponent(id),{method:"PUT",body:JSON.stringify({done})});
        if(done)state.progress.push(id);else state.progress=state.progress.filter(x=>x!==id);
        const p=state.path;const pct=Math.round(p.modules.filter(m=>state.progress.includes(m.id)).length/p.modules.length*100);
        $("#bar").style.width=pct+"%";$("#pctNum").textContent=pct+"%";$("#pctChip").textContent=pct+"% of modules done";
        if(window.CubitBuddy)CubitBuddy.setProgress(state.progress);
      }catch(err){li.classList.toggle("is-done",!done);btn.setAttribute("aria-pressed",!done);toast(err.message);}
    });
  });
}


// ---------- output submissions ----------
const editing=new Set();
const fmtShort=iso=>new Date(iso).toLocaleDateString(undefined,{month:"short",day:"numeric"});
function linkLabel(u){try{const x=new URL(u);return x.hostname.replace(/^www\./,"")+(x.pathname.length>1?x.pathname.slice(0,28)+(x.pathname.length>28?"…":""):"");}catch{return u;}}
function subHtml(m){
  const sb=(state.submissions||{})[m.id];
  if(editing.has(m.id)){
    return `<form class="sub-form" novalidate data-mid="${esc(m.id)}">
      <div class="field"><label for="sl-${esc(m.id)}">Link to your output</label><input id="sl-${esc(m.id)}" type="url" name="link" placeholder="https://github.com/… or Figma, Google Drive, a live site" value="${esc(sb?sb.link:"")}" required></div>
      <div class="field"><label for="sn-${esc(m.id)}">Note for the reviewer <span class="opt">(optional)</span></label><textarea id="sn-${esc(m.id)}" name="note" maxlength="1000" placeholder="What did you build? Anything you want feedback on?">${esc(sb&&sb.status!=="graded"?sb.note:"")}</textarea></div>
      <div class="form-err" role="alert"></div>
      <div class="sub-acts"><button class="btn btn-accent btn-sm" type="submit">${sb?"Submit again":"Submit for review"}</button><button class="btn btn-ghost btn-sm" type="button" data-sact="cancel">Cancel</button></div></form>`;
  }
  if(!sb)return `<button type="button" class="sub-btn" data-sact="edit">⇪ Submit output</button>`;
  const link=`<a class="sub-link" href="${esc(sb.link)}" target="_blank" rel="noopener noreferrer">🔗 ${esc(linkLabel(sb.link))}</a>`;
  if(sb.status==="submitted")return `<div class="sub-card s-submitted"><div class="sub-head"><span class="sub-pill">⏳ Waiting for review</span><span class="sub-meta">sent ${fmtShort(sb.submittedAt)}${sb.attempt>1?` · attempt ${sb.attempt}`:""}</span></div>${link}
    <div class="sub-acts"><button type="button" class="btn btn-ghost btn-sm" data-sact="edit">Edit</button>${sb.attempt===1?`<button type="button" class="btn btn-ghost btn-sm" data-sact="withdraw">Withdraw</button>`:""}</div></div>`;
  if(sb.status==="returned")return `<div class="sub-card s-returned"><div class="sub-head"><span class="sub-pill">🔁 Returned with a comment</span><span class="sub-meta">${sb.reviewedAt?fmtShort(sb.reviewedAt):""}</span></div>
    <blockquote class="sub-fb">${esc(sb.feedback)}</blockquote>${link}<div class="sub-acts"><button type="button" class="btn btn-accent btn-sm" data-sact="edit">Fix and resubmit</button></div></div>`;
  return `<div class="sub-card s-graded"><div class="sub-head"><span class="sub-pill">🏅 Graded <b>${sb.score}</b>/100</span><span class="sub-meta">${sb.reviewedAt?fmtShort(sb.reviewedAt):""}</span></div>
    ${sb.feedback?`<blockquote class="sub-fb">${esc(sb.feedback)}</blockquote>`:""}${link}</div>`;
}
function redrawSub(mid){
  const box=document.querySelector(`.sub-box[data-mid="${CSS.escape(mid)}"]`);const m=state.path&&state.path.modules.find(x=>x.id===mid);
  if(box&&m)box.innerHTML=subHtml(m);
  if(window.CubitBuddy)CubitBuddy.setContext({first:state.application.firstName,application:state.application,path:state.path,progress:state.progress,submissions:state.submissions||{},projects:state.projects||[],studentId:state.studentId});
  return box;
}
document.addEventListener("click",async e=>{
  const b=e.target.closest("[data-sact]");if(!b)return;
  const mid=b.closest(".sub-box").dataset.mid;
  if(b.dataset.sact==="edit"){editing.add(mid);const box=redrawSub(mid);const inp=box&&box.querySelector("input");if(inp)inp.focus();}
  if(b.dataset.sact==="cancel"){editing.delete(mid);redrawSub(mid);}
  if(b.dataset.sact==="withdraw"){
    try{await api("/api/student/submissions/"+encodeURIComponent(mid),{method:"DELETE"});delete state.submissions[mid];redrawSub(mid);toast("Submission withdrawn");}catch(err){toast(err.message);}
  }
});
document.addEventListener("submit",async e=>{
  const f=e.target.closest(".sub-form");if(!f)return;e.preventDefault();
  const mid=f.dataset.mid;const err=f.querySelector(".form-err");err.textContent="";
  const link=f.link.value.trim(),note=f.note.value.trim();
  if(!/^https?:\/\/\S+\.\S+/.test(link)){err.textContent="Paste the full link to your work, starting with https://";f.link.focus();return;}
  const btn=f.querySelector("[type=submit]");btn.disabled=true;
  try{const sb=await api("/api/student/submissions/"+encodeURIComponent(mid),{method:"PUT",body:JSON.stringify({link,note})});
    state.submissions=state.submissions||{};state.submissions[mid]=sb;editing.delete(mid);redrawSub(mid);toast("Sent! The team will review it soon.");}
  catch(ex){err.textContent=ex.message;btn.disabled=false;}
});

// ---------- virtual office ----------
function officeHtml(){
  if(!state.path)return `<section class="panel office empty-office" id="office"><h2>🏢 Virtual office</h2><div class="office-wait"><div class="cubit-sm" data-cubit="hmm"></div><p class="muted">Your office opens once the team sets your path. Then you can walk around, meet your teammates and grab a coffee.</p></div></section>`;
  const ps=state.projects||[];const p=ps.find(x=>x.status==="active")||ps[0];
  const me=p&&p.members.find(x=>x.studentId===state.studentId);
  return `<section class="panel office${p&&p.status==="completed"?" is-completed":""}" id="office">
    <div class="office-head"><div><span class="label">🏢 Virtual office${p?(p.status==="completed"?" · completed project":" · your project"):""}</span><h2 class="office-name">${p?esc(p.name):"SandBox HQ"}</h2>
      ${p&&p.client?`<div class="office-client">for ${esc(p.client)}</div>`:""}</div>
      ${me&&me.role?`<p class="office-you">Your role: <b>${esc(me.role)}</b>${me.isLead?" · ⭐ team lead":""}</p>`:""}</div>
    ${p&&p.description?`<p class="office-desc">${esc(p.description)}</p>`:!p?`<p class="office-desc">You’re not on a project yet, but the office is open. Walk around, meet people on your path and pin ideas. Your team shows up here once you’re on a project.</p>`:""}
    <div id="voMount"></div></section>`;
}
function deskInfo(){
  const p=state.path;if(!p)return null;
  const subs=state.submissions||{},done=new Set(state.progress);
  const returned=p.modules.find(m=>subs[m.id]&&subs[m.id].status==="returned");
  const next=p.modules.find(m=>!done.has(m.id)&&!subs[m.id]);
  const waiting=Object.values(subs).filter(s=>s.status==="submitted").length;
  return {returned:returned&&{id:returned.id,title:returned.title},next:next&&{id:next.id,title:next.title},waiting};
}
function bindOffice(){const m=$("#voMount");if(window.VOffice){if(m)VOffice.mount(m,{desk:deskInfo});else VOffice.unmount();}}
function showOffice(){const o=$("#office");if(!o)return;o.scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"start"});o.classList.remove("flash");void o.offsetWidth;o.classList.add("flash");}

// ---------- actions Cubit can take ----------
function showModule(id){
  const li=document.querySelector(`.module[data-id="${CSS.escape(id)}"]`);if(!li)return null;
  li.scrollIntoView({behavior:matchMedia("(prefers-reduced-motion: reduce)").matches?"auto":"smooth",block:"center"});
  li.classList.remove("flash");void li.offsetWidth;li.classList.add("flash");
  const t=li.querySelector(".tick");if(t)t.focus({preventScroll:true});return li;
}
function playModule(id){const li=showModule(id);const w=li&&li.querySelector(".watch");if(w&&w.getAttribute("aria-expanded")!=="true")w.click();}
window.Portal={openChat:()=>openChat(),showModule,playModule,showOffice};

// ---------- messages ----------
const PROMPTS=[["📅","When is our next team meeting?"],["🙋","I'm stuck on a module. Can someone help?"],["📦","How do I submit my deliverable?"],["👥","Who is on my team?"]];
const EMOJI=["👋","😀","😂","😊","🥳","😅","🤔","😮","😢","🙏","👍","👏","🙌","💪","🔥","✨","🎉","❤️","💯","✅","❓","📚","💻","🚀"];
const chat={msgs:[],lastId:0,open:false,timer:null,sending:false,lastFocus:null};
const hm=iso=>new Date(iso).toLocaleTimeString(undefined,{hour:"numeric",minute:"2-digit"});
function setBadge(n){const b=$("#msgBadge");b.hidden=!n;b.textContent=n>99?"99+":n;$("#msgBtn").setAttribute("aria-label",n?`Messages, ${n} unread`:"Messages");}
function msgsHtml(list,prev){
  let out="",lastDay=prev?new Date(prev.createdAt).toDateString():null;
  for(const m of list){
    const day=new Date(m.createdAt).toDateString();
    if(day!==lastDay){out+=`<div class="day-sep">${new Date(m.createdAt).toLocaleDateString(undefined,{weekday:"short",month:"short",day:"numeric"})}</div>`;lastDay=day;}
    const me=m.from==="student";
    out+=`<div class="msg ${me?"me":"them"}" data-id="${m.id}">${esc(m.body)}</div><div class="msg-meta ${me?"me":""}">${me?"":"SandBox team · "}${hm(m.createdAt)}</div>`;
  }
  return out;
}
function renderMsgs(fresh){
  const box=$("#msgs");const near=box.scrollHeight-box.scrollTop-box.clientHeight<120;
  if(!chat.msgs.length){box.innerHTML=`<div class="chat-empty"><div style="width:110px" data-cubit="hello"></div><strong>Say hi to the team</strong><span>Ask about your application, your path or a module. The SandBox team replies here.</span>
    <div class="prompts"><span class="prompts-lbl">Cubit's ideas</span>${PROMPTS.map((q,i)=>`<button type="button" class="prompt" data-q="${i}">${q[0]} ${esc(q[1])}</button>`).join("")}</div></div>`;drawCubits(box);
    box.querySelectorAll(".prompt").forEach(b=>b.onclick=()=>{ta.value=PROMPTS[b.dataset.q][1];ta.dispatchEvent(new Event("input"));ta.focus();});return;}
  if(fresh&&box.querySelector(".msg")){const prev=chat.msgs[chat.msgs.indexOf(fresh[0])-1];box.insertAdjacentHTML("beforeend",msgsHtml(fresh,prev));}
  else box.innerHTML=msgsHtml(chat.msgs);
  if(near||!fresh)box.scrollTop=box.scrollHeight;
}
function markSeen(){
  const box=$("#msgs");box.querySelectorAll(".seen-mark").forEach(el=>el.remove());
  const mine=[...box.querySelectorAll(".msg.me")].filter(el=>Number(el.dataset.id)<=(chat.seenUpTo||0));const last=mine[mine.length-1];
  if(last&&last.nextElementSibling)last.nextElementSibling.insertAdjacentHTML("beforeend",'<span class="seen-mark"> · seen</span>');
}
async function pollMsgs(first){
  try{
    const r=await api(`/api/student/messages?after=${first?0:chat.lastId}${chat.open?"&read=1":""}`);
    const fresh=first?[]:r.messages.filter(m=>!chat.msgs.some(x=>x.id===m.id));
    if(fresh.length)chatQuietSince=Date.now();
    if(first)chat.msgs=r.messages;else chat.msgs.push(...fresh);
    if(chat.msgs.length)chat.lastId=chat.msgs[chat.msgs.length-1].id;
    setBadge(chat.open?0:r.unread);
    const unread=chat.open?0:r.unread;
    document.title=(unread?`(${unread}) `:"")+"SandBox Student Portal";
    if(window.CubitBuddy){
      CubitBuddy.setUnread(unread,[...chat.msgs].reverse().find(m=>m.from==="admin"));
      const news=fresh.filter(m=>m.from==="admin");
      if(news.length&&!chat.open)CubitBuddy.newMessage(news[news.length-1]);
    }
    chat.seenUpTo=r.seenUpTo||0;
    if(chat.open){if(first)renderMsgs();else if(r.messages.length)renderMsgs(r.messages);markSeen();}
  }catch(err){if(err.status===401){stopChat();showAuth();}}
}
// open chat: every 4 s, slowing to every 12 s after a minute with no new messages or typing; closed: every 30 s
let chatQuietSince=Date.now(),chatTick=0;
function startChat(){clearInterval(chat.timer);pollMsgs(true);chatQuietSince=Date.now();
  chat.timer=setInterval(()=>{if(document.hidden)return;chatTick++;if(!chat.open||Date.now()-chatQuietSince<60000||chatTick%3===0)pollMsgs(false);},chat.open?4000:30000);}
document.addEventListener("input",e=>{if(e.target.id==="msgIn")chatQuietSince=Date.now();});
function stopChat(){clearInterval(chat.timer);chat.timer=null;closeChat(true);}
function openChat(){
  chat.lastFocus=document.activeElement;chat.open=true;
  $("#chatbox").hidden=false;$("#scrim").hidden=false;document.body.style.overflow="hidden";drawCubits($("#chatbox"));
  renderMsgs();startChat();if(window.CubitBuddy)CubitBuddy.chatOpen(true);
  if(matchMedia("(min-width:700px)").matches)$("#msgIn").focus();else $("#chatClose").focus();
}
function closeChat(silent){
  if(!chat.open)return;chat.open=false;$("#chatbox").hidden=true;$("#scrim").hidden=true;document.body.style.overflow="";closeEmoji();
  if(window.CubitBuddy)CubitBuddy.chatOpen(false);
  if(!silent){startChat();if(chat.lastFocus&&document.contains(chat.lastFocus))chat.lastFocus.focus();}
}
$("#msgBtn").onclick=openChat;$("#chatClose").onclick=()=>closeChat();$("#scrim").onclick=()=>closeChat();
document.addEventListener("keydown",e=>{if(e.key==="Escape"&&chat.open){if(!pop.hidden)closeEmoji();else closeChat();}});
document.addEventListener("visibilitychange",()=>{if(!document.hidden&&chat.timer)pollMsgs(false);});
const ta=$("#msgIn");
const pop=$("#emojiPop");
pop.innerHTML=EMOJI.map(e=>`<button type="button" data-e="${e}" aria-label="${e}">${e}</button>`).join("");
function closeEmoji(){pop.hidden=true;$("#emojiBtn").setAttribute("aria-expanded","false");}
$("#emojiBtn").onclick=()=>{pop.hidden=!pop.hidden;$("#emojiBtn").setAttribute("aria-expanded",String(!pop.hidden));if(!pop.hidden)pop.querySelector("button").focus();};
pop.addEventListener("click",e=>{const b=e.target.closest("[data-e]");if(!b)return;
  const st=ta.selectionStart??ta.value.length,en=ta.selectionEnd??ta.value.length;
  ta.value=ta.value.slice(0,st)+b.dataset.e+ta.value.slice(en);const c=st+b.dataset.e.length;
  closeEmoji();ta.focus();ta.setSelectionRange(c,c);ta.dispatchEvent(new Event("input"));});
pop.addEventListener("keydown",e=>{if(e.key==="Escape"){e.stopPropagation();closeEmoji();$("#emojiBtn").focus();}});
document.addEventListener("click",e=>{if(!pop.hidden&&!pop.contains(e.target)&&e.target!==$("#emojiBtn"))closeEmoji();});
ta.addEventListener("input",()=>{ta.style.height="auto";ta.style.height=Math.min(150,ta.scrollHeight)+"px";});
ta.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey&&!e.isComposing){e.preventDefault();$("#composer").requestSubmit();}});
$("#composer").addEventListener("submit",async e=>{
  e.preventDefault();const body=ta.value.trim();if(!body||chat.sending)return;chat.sending=true;
  try{const m=await api("/api/student/messages",{method:"POST",body:JSON.stringify({body})});ta.value="";ta.style.height="auto";
    if(!chat.msgs.some(x=>x.id===m.id)){chat.msgs.push(m);renderMsgs(chat.msgs.length>1?[m]:null);}chat.lastId=Math.max(chat.lastId,m.id);$("#msgs").scrollTop=$("#msgs").scrollHeight;}
  catch(err){toast(err.message);}
  chat.sending=false;ta.focus();
});

load();
})();
