(function(){
const ROLES=[
  {id:"pm",code:"PM",name:"Project Manager",desc:"Run the sprint, keep the backlog sharp, and make sure the team ships what the client actually needs.",tools:["Jira","Trello","Notion"]},
  {id:"uiux",code:"UI/UX",name:"UI/UX Designer",desc:"Interview users, sketch flows, and turn ideas into prototypes the developers can build from.",tools:["Figma","FigJam","user testing"]},
  {id:"fe",code:"FE",name:"Frontend Developer",desc:"Build the screens people use. Turn designs into responsive, accessible interfaces.",tools:["HTML/CSS","JavaScript","React"]},
  {id:"be",code:"BE",name:"Backend Developer",desc:"Design the data model, write the APIs, and handle auth so the app works behind the scenes.",tools:["Node.js","Python","SQL"]},
  {id:"qa",code:"QA",name:"QA Tester",desc:"Break things on purpose. Write test cases, file clear bug reports, and guard every release.",tools:["test plans","Postman","Playwright"]},
  {id:"devops",code:"OPS",name:"DevOps Engineer",desc:"Set up repos, CI pipelines and deployments so the team can ship safely and often.",tools:["Git","GitHub Actions","Docker"]}
];
const SUGGEST=["HTML","CSS","JavaScript","Python","Java","SQL","Figma","Git","React","Node.js","Excel","Canva"];
const KEY="sandbox-apply-draft";
const $=s=>document.querySelector(s);
const form=$("#appForm");
let selected=[],skills=[];

// role cards + chips
const cards=$("#roleCards"),chips=$("#roleChips");
ROLES.forEach(r=>{
  const b=document.createElement("button");
  b.type="button";b.className="role";b.dataset.role=r.id;b.setAttribute("aria-pressed","false");
  b.innerHTML=`<div class="top"><span class="code">${r.code}</span><span class="add">+ add to application</span></div><h3>${r.name}</h3><p>${r.desc}</p><div class="tools">${r.tools.map(t=>`<span>${t}</span>`).join("")}</div>`;
  b.addEventListener("click",()=>{toggleRole(r.id,true)});
  cards.appendChild(b);
  const l=document.createElement("label");l.className="chip";
  l.innerHTML=`<input type="checkbox" id="role-${r.id}" value="${r.id}"><span>${r.name}</span>`;
  l.querySelector("input").addEventListener("change",e=>toggleRole(r.id,false,e.target.checked));
  chips.appendChild(l);
});
function toggleRole(id,fromCard,force){
  const has=selected.includes(id);
  const want=force===undefined?!has:force;
  if(want&&!has){ if(selected.length>=3){ flash("roles","You can pick up to 3 roles. Remove one to add another."); syncRoles(); return;} selected.push(id);}
  if(!want&&has) selected=selected.filter(x=>x!==id);
  syncRoles(); update();
  if(fromCard&&want){ const card=cards.querySelector(`[data-role="${id}"] .add`); if(card) card.textContent="✓ added"; }
}
function syncRoles(){
  ROLES.forEach(r=>{
    const on=selected.includes(r.id);
    const c=cards.querySelector(`[data-role="${r.id}"]`);
    c.setAttribute("aria-pressed",on);c.querySelector(".add").textContent=on?"✓ added":"+ add to application";
    const i=$("#role-"+r.id);i.checked=on;i.disabled=!on&&selected.length>=3;
  });
}

// skills tags
const tagbox=$("#tagbox"),skillInput=$("#skillInput"),sug=$("#suggest");
function renderTags(){
  tagbox.querySelectorAll(".tag-pill").forEach(n=>n.remove());
  skills.forEach((s,i)=>{
    const p=document.createElement("span");p.className="tag-pill";p.textContent=s;
    const x=document.createElement("button");x.type="button";x.setAttribute("aria-label","Remove "+s);x.textContent="×";
    x.onclick=()=>{skills.splice(i,1);renderTags();update();};
    p.appendChild(x);tagbox.insertBefore(p,skillInput);
  });
  sug.innerHTML="";
  SUGGEST.filter(s=>!skills.some(k=>k.toLowerCase()===s.toLowerCase())).slice(0,8).forEach(s=>{
    const b=document.createElement("button");b.type="button";b.textContent="+ "+s;b.onclick=()=>addSkill(s);sug.appendChild(b);
  });
}
function addSkill(v){v=v.trim().replace(/,$/,"");if(!v||v.length>30)return;if(skills.length>=15)return;if(!skills.some(k=>k.toLowerCase()===v.toLowerCase()))skills.push(v);skillInput.value="";renderTags();update();}
skillInput.addEventListener("keydown",e=>{
  if(e.key==="Enter"||e.key===","){e.preventDefault();addSkill(skillInput.value);}
  else if(e.key==="Backspace"&&!skillInput.value&&skills.length){skills.pop();renderTags();update();}
});
skillInput.addEventListener("blur",()=>{if(skillInput.value.trim())addSkill(skillInput.value);});
tagbox.addEventListener("click",()=>skillInput.focus());

// motivation counter
const mot=$("#motivation"),motCount=$("#motCount");
const MIN=80;
function countMot(){const n=mot.value.trim().length;motCount.textContent=n<MIN?`${n} / ${MIN} min`:`${n} / 800`;motCount.classList.toggle("ok",n>=MIN);}

// validation
const emailRe=/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RULES={
  firstName:()=>$("#firstName").value.trim()?"":"Enter your first name.",
  lastName:()=>$("#lastName").value.trim()?"":"Enter your last name.",
  email:()=>{const v=$("#email").value.trim();if(!v)return"Enter your email so we can reach you.";return emailRe.test(v)?"":"That email looks incomplete. Check for a typo, like a missing @ or domain.";},
  school:()=>$("#school").value.trim()?"":"Enter the name of your school.",
  course:()=>$("#course").value?"":"Choose your course.",
  year:()=>$("#year").value?"":"Choose your year level.",
  roles:()=>selected.length?"":"Pick at least one role you want to try.",
  level:()=>form.querySelector('input[name=level]:checked')?"":"Choose the option closest to your experience.",
  skills:()=>"",
  hours:()=>$("#hours").value?"":"Tell us how many hours a week you can give.",
  portfolio:()=>{const v=$("#portfolio").value.trim();if(!v)return"";try{const u=new URL(v);return/^https?:$/.test(u.protocol)?"":"Use a link that starts with https://";}catch(e){return"Use a full link, like https://github.com/username";}},
  motivation:()=>{const n=mot.value.trim().length;if(!n)return"Tell us why you want to join.";return n<MIN?`Add a bit more detail: ${MIN-n} more characters to go.`:"";},
  agree:()=>$("#agree").checked?"":"Please confirm you can attend weekly meetings.",
  password:()=>{const v=$("#password").value;return !v||v.length>=8?"":"Use at least 8 characters, or leave it empty to set it up later.";},
  password2:()=>{const v=$("#password").value;if(!v)return"";return $("#password2").value===v?"":"The passwords don't match.";}
};
function setErr(k,msg){const f=form.querySelector(`[data-f="${k}"]`);if(!f)return;f.classList.toggle("invalid",!!msg);f.querySelector(".err").textContent=msg||"";}
function flash(k,msg){setErr(k,msg);setTimeout(()=>{if(RULES[k]()==="")setErr(k,"")},2600);}
const touched=new Set();
Object.keys(RULES).forEach(k=>{
  const el=form.querySelector(`[data-f="${k}"]`);if(!el)return;
  el.addEventListener("focusout",()=>{if(k==="roles"||k==="level")return;touched.add(k);setErr(k,RULES[k]());});
  el.addEventListener("input",()=>{if(touched.has(k))setErr(k,RULES[k]());});
  el.addEventListener("change",()=>{touched.add(k);setErr(k,RULES[k]());});
});

// summary
const kv=$("#kv");
const REQ=["firstName","lastName","email","school","course","year","roles","level","hours","motivation","agree"];
function data(){
  return{firstName:$("#firstName").value.trim(),lastName:$("#lastName").value.trim(),email:$("#email").value.trim(),school:$("#school").value.trim(),course:$("#course").value,year:$("#year").value,roles:selected.slice(),level:(form.querySelector('input[name=level]:checked')||{}).value||"",skills:skills.slice(),hours:$("#hours").value,portfolio:$("#portfolio").value.trim(),motivation:mot.value,agree:$("#agree").checked};
}
function esc(s){return String(s).replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));}
function update(){
  countMot();
  const d=data();
  const name=[d.firstName,d.lastName].filter(Boolean).join(" ");
  const rows=[["Name",name],["Email",d.email],["School",d.school],["Course",[d.course,d.year].filter(Boolean).join(" · ")],["Roles",d.roles.map(id=>ROLES.find(r=>r.id===id).name).join(", ")],["Level",d.level],["Skills",d.skills.join(", ")],["Hours",d.hours]];
  kv.innerHTML=rows.map(([k,v])=>`<dt>${k}</dt><dd class="${v?"":"empty"}">${v?esc(v):"not set"}</dd>`).join("");
  const done=REQ.filter(k=>RULES[k]()==="").length;
  const pct=Math.round(done/REQ.length*100);
  $("#bar").style.width=pct+"%";$("#pct").textContent=pct+"%";
  try{localStorage.setItem(KEY,JSON.stringify(d));}catch(e){}
}
form.addEventListener("input",update);form.addEventListener("change",update);

// restore draft
try{
  const d=JSON.parse(localStorage.getItem(KEY)||"null");
  if(d){
    ["firstName","lastName","email","school","course","year","hours","portfolio"].forEach(k=>{if(d[k])$("#"+k).value=d[k];});
    if(d.motivation)mot.value=d.motivation;
    if(d.agree)$("#agree").checked=true;
    if(d.level){const r=form.querySelector(`input[name=level][value="${d.level}"]`);if(r)r.checked=true;}
    if(Array.isArray(d.roles))selected=d.roles.filter(id=>ROLES.some(r=>r.id===id)).slice(0,3);
    if(Array.isArray(d.skills))skills=d.skills.slice(0,15);
  }
}catch(e){}
syncRoles();renderTags();update();

// submit
const submitBtn=form.querySelector('button[type=submit]');
form.addEventListener("submit",async e=>{
  e.preventDefault();
  let first=null;
  Object.keys(RULES).forEach(k=>{const m=RULES[k]();setErr(k,m);touched.add(k);if(m&&!first)first=k;});
  if(first){focusField(first);$("#formNote").textContent="Some fields need attention. They're marked in red.";return;}
  const d=data();
  d.website=$("#website").value;
  if($("#password").value)d.password=$("#password").value;
  submitBtn.disabled=true;submitBtn.firstChild.textContent="Submitting… ";
  let res,body={};
  try{
    res=await fetch("/api/applications",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(d)});
    body=await res.json().catch(()=>({}));
  }catch(err){
    submitBtn.disabled=false;submitBtn.firstChild.textContent="Submit application ";
    $("#formNote").textContent="We couldn't reach the server. Check your connection and try again. Your answers are still here.";
    return;
  }
  submitBtn.disabled=false;submitBtn.firstChild.textContent="Submit application ";
  if(!res.ok){
    const fields=body.fields||{};let f1=null;
    Object.entries(fields).forEach(([k,m])=>{setErr(k,m);if(!f1)f1=k;});
    if(f1)focusField(f1);
    $("#formNote").textContent=body.error||"Something went wrong. Try again.";
    return;
  }
  const id=body.ref;
  try{localStorage.removeItem(KEY);}catch(e){}
  const roleNames=d.roles.map(r=>ROLES.find(x=>x.id===r).name);
  $("#formArea").innerHTML=`<div class="done" tabindex="-1" id="done">
    <div class="cubit-inline">${window.Cubit?Cubit.svg("build",{title:"Cubit celebrating your application"}):""}</div>
    <span class="badge">● application received</span>
    <h3>You're in the queue, ${esc(d.firstName)}.</h3>
    <p class="lede">Thanks for applying to SandBox. We'll review your application and email <strong>${esc(d.email)}</strong> with your team placement.</p>
    <div><span class="label">Reference number</span><br><span class="id">${esc(id)}</span></div>
    <div><span class="label">What happens next</span>
      <ol style="margin-top:.6rem">
        <li>The SandBox team reviews your application.</li>
        <li>You're matched to a team based on your roles: ${esc(roleNames.join(", "))}.</li>
        <li>You get an invite to your team's kickoff meeting.</li>
      </ol></div>
    <div style="display:flex;gap:.8rem;flex-wrap:wrap;align-items:center">${body.account==="created"||body.account==="existing"
      ?`<a class="btn btn-primary" href="/portal">Open my student portal →</a><span class="note" style="color:var(--muted);font-size:.9rem">${body.account==="created"?"Your account is ready and you're signed in.":"Sign in with your existing password."}</span>`
      :`<a class="btn btn-ghost" href="/portal#setup">Set up my student portal</a><span style="color:var(--muted);font-size:.9rem">Use your email and reference number.</span>`}</div>
  </div>`;
  const done=$("#done");done.scrollIntoView({behavior:"smooth",block:"start"});done.focus({preventScroll:true});
});
function focusField(k){
  const f=form.querySelector(`[data-f="${k}"]`);if(!f)return;
  f.scrollIntoView({behavior:"smooth",block:"center"});
  const inp=f.querySelector("input,select,textarea");if(inp)setTimeout(()=>inp.focus({preventScroll:true}),300);
}
})();
