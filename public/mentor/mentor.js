/* Mentor portal: home, students (+ one student's progress, notes and team), review queue,
   messages and announcements. Signs in with the admin account; the server limits every list
   to the paths this mentor is assigned. */
(function () {
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (iso) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  const fmtFull = (iso) => new Date(iso).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const time = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  function ago(iso) {
    if (!iso) return 'never';
    const s = (Date.now() - new Date(iso)) / 1000;
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago';
    if (s < 86400 * 30) return Math.floor(s / 86400) + 'd ago';
    return fmt(iso);
  }
  const initials = (n) => String(n || '?').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');
  function toast(m) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), 2400); }
  const cubit = (mood, cls = 'cubit-sm') => `<div class="${cls}" data-cubit="${mood}"></div>`;
  function drawCubits(root) { (root || document).querySelectorAll('[data-cubit]').forEach((el) => { if (!el.firstChild) el.innerHTML = Cubit.svg(el.dataset.cubit); }); }

  async function api(path, opts = {}) {
    const res = await fetch(path, { credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, ...opts });
    const body = await res.json().catch(() => ({}));
    if (res.status === 401 && path !== '/api/admin/login') { showAuth(); throw new Error(body.error || 'Sign in again.'); }
    if (!res.ok) throw new Error(body.error || 'Something went wrong. Try again.');
    return body;
  }

  const S = { me: null, home: null, path: '', view: 'home', arg: null, sub: 'submitted', q: '', sort: 'attention', timers: [] };
  const pathOf = (id) => S.home?.paths.find((p) => p.id === id);
  const accentOf = (id) => pathOf(id)?.accent || 'var(--sand)';
  const visiblePaths = () => (S.path ? S.home.paths.filter((p) => p.id === S.path) : S.home.paths);
  const inPath = (x) => !S.path || x.path === S.path || x.pathId === S.path;

  function setAccent() {
    const r = document.documentElement.style;
    const only = S.path ? pathOf(S.path) : S.home?.paths.length === 1 ? S.home.paths[0] : null;
    if (only) { r.setProperty('--accent', only.accent); r.setProperty('--accent-ink', only.accentInk || '#10141b'); $('#tag').textContent = only.code + ' mentor'; }
    else { r.removeProperty('--accent'); r.removeProperty('--accent-ink'); $('#tag').textContent = 'Mentor portal'; }
  }

  /* ---------- auth ---------- */
  function showAuth() {
    stopTimers();
    S.me = null; S.home = null;
    $('#appView').hidden = true; $('#who').hidden = true; $('#authView').hidden = false;
    form('in'); drawCubits($('#authView'));
    setTimeout(() => $('#inEmail').focus(), 50);
  }
  const form = (w) => { $('#inForm').hidden = w !== 'in'; $('#forgotForm').hidden = w !== 'forgot'; };
  $('#forgotLink').onclick = () => { $('#fgEmail').value = $('#inEmail').value; $('#fgOk').hidden = true; form('forgot'); $('#fgEmail').focus(); };
  $('#fgBack').onclick = () => form('in');
  $('#inForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('#inErr').textContent = '';
    const email = $('#inEmail').value.trim(), password = $('#inPass').value;
    if (!email || !password) { $('#inErr').textContent = 'Enter your email and password.'; return; }
    try { const m = await api('/api/admin/login', { method: 'POST', body: JSON.stringify({ email, password }) }); $('#inPass').value = ''; start(m); }
    catch (err) { $('#inErr').textContent = err.message; }
  });
  $('#forgotForm').addEventListener('submit', async (e) => {
    e.preventDefault(); $('#fgErr').textContent = ''; $('#fgOk').hidden = true;
    const email = $('#fgEmail').value.trim();
    if (!email) { $('#fgErr').textContent = 'Enter your mentor email.'; return; }
    try { const r = await api('/api/admin/forgot', { method: 'POST', body: JSON.stringify({ email }) }); $('#fgOk').textContent = r.emailOn ? r.message : "Email isn't set up for SandBox yet, so no link was sent. Ask an owner to make you a reset link."; $('#fgOk').hidden = false; }
    catch (err) { $('#fgErr').textContent = err.message; }
  });
  $('#logoutBtn').onclick = async () => { await api('/api/admin/logout', { method: 'POST' }).catch(() => {}); showAuth(); };

  async function start(me) {
    if (!me.areas.includes('mentoring')) { $('#inErr').textContent = 'This account isn’t set up for mentoring. Use the admin dashboard instead.'; return; }
    S.me = me;
    $('#authView').hidden = true; $('#who').hidden = false; $('#appView').hidden = false;
    $('#whoEmail').textContent = me.name || me.email;
    $('#adminLink').hidden = me.role === 'mentor';
    try { S.path = localStorage.getItem('sbx-mentor-path') || ''; } catch (e) { S.path = ''; }
    await refresh();
    route();
    window.scrollTo(0, 0);
    startTimers();
  }
  async function refresh() {
    S.home = await api('/api/admin/mentor/home');
    if (S.path && !pathOf(S.path)) S.path = '';
    setAccent(); badges(); pathbar();
  }

  /* ---------- polling: badges every 30s, slower when the tab is hidden ---------- */
  function stopTimers() { S.timers.forEach(clearTimeout); S.timers = []; }
  function startTimers() {
    stopTimers();
    const tick = async () => {
      if (!S.me) return;
      try {
        const u = await api('/api/admin/unread');
        const changed = u.toReview !== S.home.counts.toReview || u.unread !== S.home.counts.unread;
        S.home.counts.toReview = u.toReview; S.home.counts.unread = u.unread; badges();
        if (changed && S.view === 'home') { await refresh(); render(); }
      } catch (e) {}
      S.timers.push(setTimeout(tick, document.hidden ? 120000 : 30000));
    };
    S.timers.push(setTimeout(tick, 30000));
  }
  function badges() {
    const c = S.home.counts;
    const set = (el, n) => { el.textContent = n > 99 ? '99+' : n; el.hidden = !n; };
    set($('#nReviews'), c.toReview); set($('#nMessages'), c.unread);
    document.title = (c.toReview + c.unread ? `(${c.toReview + c.unread}) ` : '') + 'SandBox Mentor Portal';
  }

  /* ---------- path filter ---------- */
  function pathbar() {
    const el = $('#pathbar');
    if (S.home.paths.length < 2) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    el.innerHTML = `<button type="button" data-p="" aria-pressed="${!S.path}" style="--c:var(--sand)">All paths</button>` +
      S.home.paths.map((p) => `<button type="button" data-p="${p.id}" aria-pressed="${S.path === p.id}" style="--c:${p.accent}"><i></i>${esc(p.name)}</button>`).join('');
  }
  $('#pathbar').addEventListener('click', (e) => {
    const b = e.target.closest('[data-p]'); if (!b) return;
    if (S.view === 'modules' && window.MentorModules && MentorModules.busy()) { toast('Save or discard your module changes first'); return; }
    S.path = b.dataset.p;
    try { localStorage.setItem('sbx-mentor-path', S.path); } catch (err) {}
    setAccent(); pathbar(); render();
  });

  /* ---------- routing ---------- */
  const VIEWS = ['home', 'students', 'modules', 'schedule', 'reviews', 'messages', 'announcements'];
  function route() {
    if (!S.home) return;
    const [v, arg] = location.hash.slice(1).split('/');
    // unsaved module edits: stay put until they are saved or discarded
    if (S.view === 'modules' && v !== 'modules' && window.MentorModules && MentorModules.busy()) {
      history.replaceState(null, '', '#modules'); toast('Save or discard your module changes first'); return;
    }
    S.view = VIEWS.includes(v) ? v : 'home';
    S.arg = arg || null;
    document.querySelectorAll('#tabs a').forEach((a) => a.setAttribute('aria-current', a.dataset.view === S.view ? 'page' : 'false'));
    const cur = $(`#tabs a[data-view="${S.view}"]`); if (cur) { const t = $('#tabs'); t.scrollLeft = cur.offsetLeft - (t.clientWidth - cur.offsetWidth) / 2; }
    if (msgTimer) { clearTimeout(msgTimer); msgTimer = null; }
    render();
  }
  window.addEventListener('hashchange', () => { route(); window.scrollTo(0, 0); });
  new ResizeObserver(() => document.documentElement.style.setProperty('--top-h', $('.topbar').offsetHeight + 'px')).observe($('.topbar'));
  new ResizeObserver(() => document.documentElement.style.setProperty('--tabs-h', $('#tabs').offsetHeight + 'px')).observe($('#tabs'));

  function render() {
    // the greeting only on home; a student's page has its own header
    $('#hero').hidden = S.view !== 'home';
    $('#pathbar').hidden = S.home.paths.length < 2 || (S.view === 'students' && !!S.arg);
    if (S.view === 'home') hero();
    const v = $('#view');
    v.onclick = null; v.style.removeProperty('--accent'); v.style.removeProperty('--accent-ink');
    ({ home: homeView, students: S.arg ? studentView : studentsView, modules: (el) => MentorModules.view(el, ctx), schedule: (el) => MentorSchedule.view(el, ctx), reviews: reviewsView, messages: messagesView, announcements: annView })[S.view](v);
  }

  function hero() {
    const h = S.home, c = h.counts, first = esc((h.me.name || h.me.email).split(/[\s@]/)[0]);
    const studs = h.students.filter(inPath);
    const hr = new Date().getHours();
    const greet = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    const todo = [];
    if (c.toReview) todo.push(`<b>${c.toReview}</b> output${c.toReview > 1 ? 's' : ''} to review`);
    if (c.unread) todo.push(`<b>${c.unread}</b> unread message${c.unread > 1 ? 's' : ''}`);
    const quiet = studs.filter((s) => s.quiet).length;
    if (quiet) todo.push(`<b>${quiet}</b> student${quiet > 1 ? 's have' : ' has'} gone quiet`);
    const lede = !h.paths.length ? 'You don’t have a path yet. Ask an owner to assign the paths you mentor in Team &amp; settings.'
      : todo.length ? `You have ${todo.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : 'You’re all caught up. Your students are moving along nicely.';
    const mood = !h.paths.length ? 'hmm' : todo.length ? 'build' : 'hello';
    $('#hero').innerHTML = `<div class="hello"><div><span class="label">${h.me.role === 'mentor' ? 'Mentor' : h.me.role === 'owner' ? 'Owner · mentor view' : 'Officer · mentor view'}</span>
      <h1>${greet}, <em>${first}</em></h1><p class="lede">${lede}</p>
      <div class="meta">${h.paths.map((p) => `<span class="chip" style="--c:${p.accent}"><i></i>${esc(p.name)}</span>`).join('')}<span class="chip">${studs.length} student${studs.length === 1 ? '' : 's'}</span></div></div>
      <div class="cubit-wrap" data-cubit="${mood}"></div></div>`;
    drawCubits($('#hero'));
  }

  /* ---------- home ---------- */
  async function homeView(v) {
    const h = S.home, studs = h.students.filter(inPath);
    const quiet = studs.filter((s) => s.quiet);
    const avg = studs.length ? Math.round(studs.reduce((n, s) => n + s.pct, 0) / studs.length) : 0;
    const toReview = studs.reduce((n, s) => n + s.toReview, 0), unread = studs.reduce((n, s) => n + s.unread, 0);
    const now = Date.now();
    void now;
    const sessions = (h.sessions || []).filter(inPath).slice(0, 4);
    v.innerHTML = `<div class="stats">
        <a class="stat" href="#students"><b>${studs.length}</b><span>Students</span></a>
        <a class="stat ${toReview ? 'hot' : ''}" href="#reviews"><b>${toReview}</b><span>To review</span></a>
        <a class="stat ${unread ? 'hot' : ''}" href="#messages"><b>${unread}</b><span>Unread messages</span></a>
        <a class="stat ${quiet.length ? 'warn' : ''}" href="#students" data-sort="quiet"><b>${quiet.length}</b><span>Quiet ${h.quietDays}+ days</span></a>
        <a class="stat" href="#students"><b>${avg}%</b><span>Average progress</span></a>
      </div>
      <div class="grid">
        <div class="panel"><h2>Needs you <span class="label">Oldest first</span></h2><div id="todo"><p class="muted">Loading…</p></div></div>
        <div class="stack">
          <div class="panel"><h2>Path progress</h2>${pathProgress(studs)}</div>
          <div class="panel"><h2>Upcoming meetings <a class="link-btn" href="#schedule">Schedule</a></h2>${sessions.length ? `<ul class="sessions">${sessions.map(sessionLi).join('')}</ul>` : `<p class="muted" style="margin:0">Nothing scheduled. Add a meeting in Schedule and your students see it, with the link, in their portal.</p>`}</div>
        </div>
      </div>`;
    const qs = v.querySelector('[data-sort="quiet"]'); if (qs) qs.onclick = () => { S.sort = 'quiet'; };
    // build the to-do list from the review queue, unread chats and quiet students
    let subs = [], convs = [];
    try { [subs, convs] = await Promise.all([api('/api/admin/submissions?status=submitted').then((r) => r.submissions), api('/api/admin/conversations')]); } catch (e) {}
    if (S.view !== 'home') return;
    const items = [];
    for (const s of subs.filter(inPath)) items.push({ at: s.submittedAt, ic: '📥', t: `Review ${esc(s.name)}’s ${esc(s.module.title)}`, d: `${s.attempt > 1 ? `Resubmission #${s.attempt} · ` : ''}submitted ${ago(s.submittedAt)}`, href: `#reviews/${s.id}`, go: 'Review' });
    for (const c of convs.filter((c) => c.unread && inPath(c))) items.push({ at: c.last?.createdAt, ic: '💬', t: `Reply to ${esc(c.name)}`, d: esc(c.last?.body || ''), href: `#messages/${c.studentId}`, go: 'Reply' });
    for (const s of quiet) items.push({ at: s.lastActiveAt || '1970-01-01', ic: '🌙', t: `Check in with ${esc(s.name)}`, d: `No activity since ${s.lastActiveAt ? fmt(s.lastActiveAt) : 'joining'} · ${s.done}/${s.total} modules`, href: `#students/${s.studentId}`, go: 'Open' });
    items.sort((a, b) => new Date(a.at) - new Date(b.at));
    $('#todo').innerHTML = items.length
      ? `<ul class="todo">${items.slice(0, 12).map((i) => `<li><a href="${i.href}"><span class="ic" aria-hidden="true">${i.ic}</span><span><strong>${i.t}</strong><small>${i.d}</small></span><span class="go">${i.go} →</span></a></li>`).join('')}</ul>${items.length > 12 ? `<p class="muted" style="margin:.8rem 0 0;font-size:.85rem">And ${items.length - 12} more.</p>` : ''}`
      : `<div class="empty">${cubit('hello')}<div><strong>Nothing waiting on you</strong>New submissions, messages and students who go quiet show up here.</div></div>`;
    drawCubits($('#todo'));
  }
  function pathProgress(studs) {
    const ps = visiblePaths();
    if (!ps.length) return '<p class="muted" style="margin:0">No paths assigned yet.</p>';
    return `<div class="pathprog">${ps.map((p) => {
      const ss = studs.filter((s) => s.path === p.id);
      const avg = ss.length ? Math.round(ss.reduce((n, s) => n + s.pct, 0) / ss.length) : 0;
      // how many students are past each module (by count done, which tracks order closely enough for a glance)
      const per = p.modules.map((m, i) => ss.filter((s) => s.done > i).length);
      const max = Math.max(1, ss.length);
      return `<div class="row" style="--c:${p.accent}"><div class="top"><strong><i></i>${esc(p.name)}</strong><span>${ss.length} student${ss.length === 1 ? '' : 's'} · avg ${avg}%</span></div>
        <div class="funnel" aria-hidden="true">${per.map((n) => `<div style="height:${Math.round((n / max) * 100)}%" title="${n} done"></div>`).join('')}</div>
        <div class="funnel-lbl">${p.modules.map((m, i) => `<span title="${esc(m.title)}">M${i + 1} · ${per[i]}</span>`).join('')}</div></div>`;
    }).join('')}</div>`;
  }
  function sessionLi(a) {
    const d = new Date(a.startsAt);
    return `<li><div class="when" style="--accent:${accentOf(a.pathId)}"><span>${d.toLocaleDateString(undefined, { month: 'short' })}</span><b>${d.getDate()}</b></div>
      <div><strong>${esc(a.title)}</strong><small>${fmtFull(a.startsAt)}${a.link ? ` · <a href="${esc(a.link)}" target="_blank" rel="noopener">Join</a>` : ''}</small></div></li>`;
  }

  /* ---------- students ---------- */
  function studentsView(v) {
    v.innerHTML = `<div class="panel"><div class="tools-row"><input type="search" id="sq" placeholder="Search by name or email" value="${esc(S.q)}" aria-label="Search students">
      <select id="ssort" aria-label="Sort students"><option value="attention">Needs attention first</option><option value="quiet">Quiet longest</option><option value="progress">Least progress</option><option value="name">Name</option></select></div>
      <ul class="slist" id="slist"></ul></div>`;
    $('#ssort').value = S.sort;
    const draw = () => {
      const q = S.q.toLowerCase();
      let list = S.home.students.filter(inPath).filter((s) => !q || s.name.toLowerCase().includes(q) || s.email.includes(q));
      const score = (s) => s.toReview * 3 + s.unread * 3 + (s.quiet ? 2 : 0) + s.returned;
      const by = { attention: (a, b) => score(b) - score(a) || a.pct - b.pct, quiet: (a, b) => new Date(a.lastActiveAt || 0) - new Date(b.lastActiveAt || 0), progress: (a, b) => a.pct - b.pct, name: (a, b) => a.name.localeCompare(b.name) };
      list = list.sort(by[S.sort] || by.attention);
      $('#slist').innerHTML = list.length ? list.map(studentRow).join('')
        : `<li class="empty">${cubit('hmm')}<div><strong>${S.home.students.length ? 'No students match' : 'No students yet'}</strong>${S.home.students.length ? 'Try another name or path.' : 'Accepted students assigned to your path will appear here.'}</div></li>`;
      drawCubits($('#slist'));
    };
    $('#sq').oninput = (e) => { S.q = e.target.value; draw(); };
    $('#ssort').onchange = (e) => { S.sort = e.target.value; draw(); };
    draw();
  }
  function studentRow(s) {
    const p = pathOf(s.path);
    const flags = [];
    if (s.toReview) flags.push(`<span class="flag rev">${s.toReview} to review</span>`);
    if (s.unread) flags.push(`<span class="flag msg">${s.unread} unread</span>`);
    if (s.quiet) flags.push(`<span class="flag quiet">Quiet</span>`);
    if (s.returned) flags.push(`<span class="flag">${s.returned} returned</span>`);
    if (!flags.length) flags.push(`<span class="flag ok">On track</span>`);
    return `<li><a class="srow" href="#students/${s.studentId}" style="--c:${p.accent}">
      <span class="nm"><span class="av">${esc(initials(s.name))}</span><span style="min-width:0"><strong>${esc(s.name)}</strong><small>${esc(p.code)} · active ${ago(s.lastActiveAt)}</small></span></span>
      <span class="pg"><span>${s.done}/${s.total} modules · ${s.pct}%</span><span class="bar"><i style="width:${s.pct}%"></i></span></span>
      <span class="meta-col"><small class="muted" style="display:block;font-size:.78rem">Next</small><span style="font-size:.85rem">${s.next ? esc(s.next.title) : 'Path complete 🎉'}</span>${s.avgScore != null ? `<small class="muted" style="display:block;font-size:.75rem">Avg score ${s.avgScore}</small>` : ''}</span>
      <span class="flags">${flags.join('')}</span></a></li>`;
  }

  async function studentView(v) {
    v.innerHTML = `<button class="back" type="button" id="back">← All students</button><p class="muted">Loading…</p>`;
    $('#back').onclick = () => (location.hash = '#students');
    let d;
    try { d = await api(`/api/admin/mentor/students/${encodeURIComponent(S.arg)}`); }
    catch (e) { v.innerHTML = `<button class="back" type="button" onclick="location.hash='#students'">← All students</button><div class="panel empty">${cubit('oops')}<div><strong>Can’t open this student</strong>${esc(e.message)}</div></div>`; drawCubits(v); return; }
    if (S.view !== 'students' || String(d.student.studentId) !== String(S.arg)) return;
    const st = d.student, p = d.path, row = S.home.students.find((x) => x.studentId === st.studentId) || {};
    const firstOpen = d.modules.findIndex((m) => !m.doneAt);
    const first = esc(st.name.split(' ')[0]);
    v.style.setProperty('--accent', p.accent); v.style.setProperty('--accent-ink', p.accentInk || '#10141b');
    v.innerHTML = `<button class="back" type="button" id="back">← All students</button>
      <div class="hello" style="margin-bottom:1.5rem"><div><span class="label">${esc(p.name)} · ${esc(st.cohort || 'No cohort')}</span><h1>${esc(st.name)}</h1>
        <p class="lede">${row.done ?? 0} of ${d.modules.length} modules done${row.avgScore != null ? `, averaging ${row.avgScore} on graded work` : ''}. Last active ${ago(row.lastActiveAt)}.</p>
        <div class="meta"><a class="btn btn-accent btn-sm" href="#messages/${st.studentId}">💬 Message ${first}</a><a class="btn btn-ghost btn-sm" href="mailto:${esc(st.email)}">${esc(st.email)}</a></div></div>
        <div class="cubit-wrap" data-cubit="${row.quiet ? 'hmm' : row.pct === 100 ? 'hello' : 'build'}"></div></div>
      <div class="grid">
        <div class="stack">
          <div class="panel"><h2>Path progress <span class="label">${row.pct ?? 0}%</span></h2><ul class="mods">${d.modules.map((m, i) => modLi(m, i, firstOpen)).join('')}</ul></div>
        </div>
        <div class="stack">
          <div class="panel"><h2>Mentor notes <span class="label">Staff only</span></h2>
            <form class="note-form" id="noteForm"><textarea id="noteIn" maxlength="2000" placeholder="1:1 check-in, blockers, what to follow up on…" aria-label="New note"></textarea><div class="form-err" id="noteErr" role="alert"></div><button class="btn btn-accent btn-sm" type="submit" style="align-self:flex-start">Save note</button></form>
            <ul class="notes" id="notes">${d.notes.map(noteLi).join('')}</ul></div>
          <div class="panel"><h2>Team</h2>${d.projects.length ? `<ul class="todo">${d.projects.map((pr) => `<li><a href="#" onclick="return false" style="cursor:default"><span class="ic">🏢</span><span><strong>${esc(pr.name)}</strong><small>${esc(pr.role || 'Member')}${pr.isLead ? ' · Team lead' : ''}${pr.client ? ' · ' + esc(pr.client) : ''}</small></span><span class="go">${pr.status === 'completed' ? 'Done' : 'Active'}</span></a></li>`).join('')}</ul>` : `<p class="muted" style="margin:0">Not on a project team yet.</p>`}</div>
          <div class="panel"><h2>About ${first}</h2><dl class="kv"><dt>School</dt><dd>${esc(st.school)}</dd><dt>Course</dt><dd>${esc(st.course)}, ${esc(st.year)}</dd><dt>Level</dt><dd>${esc(st.level)}</dd><dt>Time</dt><dd>${esc(st.hours)} a week</dd>${st.portfolio ? `<dt>Portfolio</dt><dd><a href="${esc(st.portfolio)}" target="_blank" rel="noopener">${esc(st.portfolio.replace(/^https?:\/\//, ''))}</a></dd>` : ''}<dt>Ref</dt><dd class="mono" style="font-size:.85rem">${esc(st.ref)}</dd></dl>
            ${st.skills?.length ? `<div class="tagset" style="margin-top:.9rem">${st.skills.map((s) => `<span>${esc(s)}</span>`).join('')}</div>` : ''}
            <p class="quote">${esc(st.motivation)}</p></div>
        </div>
      </div>`;
    drawCubits(v);
    $('#back').onclick = () => (location.hash = '#students');
    bindGrades(v, () => studentView(v));
    $('#noteForm').onsubmit = async (e) => {
      e.preventDefault(); $('#noteErr').textContent = '';
      const body = $('#noteIn').value.trim(); if (!body) { $('#noteErr').textContent = 'Write the note first.'; return; }
      try { const n = await api(`/api/admin/mentor/students/${st.studentId}/notes`, { method: 'POST', body: JSON.stringify({ body }) }); $('#noteIn').value = ''; $('#notes').insertAdjacentHTML('afterbegin', noteLi(n)); toast('Note saved'); }
      catch (err) { $('#noteErr').textContent = err.message; }
    };
    $('#notes').onclick = async (e) => {
      const b = e.target.closest('[data-del-note]'); if (!b) return;
      try { await api(`/api/admin/mentor/notes/${b.dataset.delNote}`, { method: 'DELETE' }); b.closest('li').remove(); toast('Note deleted'); } catch (err) { toast(err.message); }
    };
  }
  function modLi(m, i, firstOpen) {
    const cls = m.doneAt ? 'is-done' : i === firstOpen ? 'is-now' : '';
    return `<li class="${cls}"><span class="dotx">${m.doneAt ? '✓' : i + 1}</span><div><span class="wk">Week ${m.week}${m.doneAt ? ` · done ${fmt(m.doneAt)}` : i === firstOpen ? ' · working on it' : ''}</span>
      <h3>${esc(m.title)}</h3><div class="deliv">→ ${esc(m.deliverable)}</div>${m.submission ? subCard({ ...m.submission, module: m }) : ''}</div></li>`;
  }
  const noteLi = (n) => `<li><p>${esc(n.body)}</p><div class="nmeta"><span>${esc(n.by)} · ${fmtFull(n.createdAt)}</span>${n.mine || S.me.role === 'owner' ? `<button type="button" data-del-note="${n.id}">Delete</button>` : ''}</div></li>`;

  /* ---------- submissions: card + grading form (used by Reviews and the student page) ---------- */
  const QUICK = [['Great work', 'Great work, this is exactly what we needed.'], ['Nice progress', 'Nice progress. See my notes below.'], ['Needs fixes', 'Close! Please fix the points below and resubmit.']];
  function subCard(s) {
    const label = s.status === 'graded' ? `Graded <b>${s.score}</b>/100` : s.status === 'returned' ? 'Returned for changes' : 'Waiting for review';
    let host = ''; try { host = new URL(s.link).hostname.replace(/^www\./, ''); } catch (e) { host = s.link; }
    return `<div class="sub-card s-${s.status}" data-sub="${s.id}"><div class="sub-head"><span class="sub-pill">${label}</span><span class="sub-meta">${s.attempt > 1 ? `Attempt ${s.attempt} · ` : ''}${s.status === 'submitted' ? 'sent ' + ago(s.submittedAt) : 'reviewed ' + ago(s.reviewedAt)}${s.reviewer && s.status !== 'submitted' ? ' · ' + esc(s.reviewer.split('@')[0]) : ''}</span></div>
      <a class="sub-link" href="${esc(s.link)}" target="_blank" rel="noopener">↗ ${esc(host)}</a>
      ${s.note ? `<p class="sub-note">“${esc(s.note)}”</p>` : ''}
      ${s.status !== 'submitted' && s.feedback ? `<div class="sub-fb">${esc(s.feedback)}</div>` : ''}
      ${s.status === 'submitted' ? `<form class="grade" novalidate><input type="number" min="0" max="100" step="1" inputmode="numeric" placeholder="Score" aria-label="Score out of 100"><textarea maxlength="2000" placeholder="Feedback for the student (needed to return it)" aria-label="Feedback"></textarea>
        <div class="quick">${QUICK.map(([l, q]) => `<button type="button" data-q="${esc(q)}">${esc(l)}</button>`).join('')}</div>
        <div class="form-err" style="grid-column:1/-1;min-height:0" role="alert"></div>
        <div class="acts"><button class="btn btn-accent btn-sm" type="submit" data-act="grade">Grade</button><button class="btn btn-ghost btn-sm" type="button" data-act="return">Return for changes</button></div></form>`
        : `<div style="margin-top:.6rem"><button class="link-btn" type="button" data-act="reopen">Reopen review</button></div>`}</div>`;
  }
  function bindGrades(root, after) {
    root.querySelectorAll('[data-sub]').forEach((card) => {
      const id = card.dataset.sub, f = card.querySelector('form.grade');
      const send = async (action) => {
        const body = { action };
        if (f) { body.feedback = f.querySelector('textarea').value.trim(); body.score = f.querySelector('input').value === '' ? null : Number(f.querySelector('input').value); }
        const err = f && f.querySelector('.form-err');
        if (err) err.textContent = '';
        if (action === 'grade' && (body.score === null || !Number.isInteger(body.score) || body.score < 0 || body.score > 100)) { err.textContent = 'Give a whole-number score from 0 to 100.'; f.querySelector('input').focus(); return; }
        if (action === 'return' && !body.feedback) { err.textContent = 'Write what to fix so the student knows what to change.'; f.querySelector('textarea').focus(); return; }
        card.querySelectorAll('button').forEach((b) => (b.disabled = true));
        try {
          await api(`/api/admin/submissions/${id}`, { method: 'PATCH', body: JSON.stringify(body) });
          toast(action === 'grade' ? 'Graded. The student can see it now.' : action === 'return' ? 'Returned with your feedback' : 'Reopened');
          await refresh(); after();
        } catch (e2) { if (err) err.textContent = e2.message; else toast(e2.message); card.querySelectorAll('button').forEach((b) => (b.disabled = false)); }
      };
      if (f) {
        f.onsubmit = (e) => { e.preventDefault(); send('grade'); };
        f.querySelector('[data-act="return"]').onclick = () => send('return');
        f.querySelector('.quick').onclick = (e) => { const b = e.target.closest('[data-q]'); if (!b) return; const t = f.querySelector('textarea'); t.value = (t.value ? t.value.trim() + '\n' : '') + b.dataset.q; t.focus(); };
      }
      const ro = card.querySelector('[data-act="reopen"]'); if (ro) ro.onclick = () => send('reopen');
    });
  }

  /* ---------- reviews ---------- */
  async function reviewsView(v) {
    const focus = S.arg;
    v.innerHTML = `<div class="seg" role="group" aria-label="Show">${[['submitted', 'Waiting'], ['returned', 'Returned'], ['graded', 'Graded']].map(([k, l]) => `<button type="button" data-s="${k}" aria-pressed="${S.sub === k}">${l} <span id="c-${k}"></span></button>`).join('')}</div><div class="rq" id="rq"><p class="muted">Loading…</p></div>`;
    v.querySelector('.seg').onclick = (e) => { const b = e.target.closest('[data-s]'); if (!b) return; S.sub = b.dataset.s; if (S.arg) history.replaceState(null, '', '#reviews'); S.arg = null; reviewsView(v); };
    let r;
    try { r = await api(`/api/admin/submissions?status=${S.sub}`); } catch (e) { $('#rq').innerHTML = `<p class="form-err">${esc(e.message)}</p>`; return; }
    if (S.view !== 'reviews') return;
    for (const k of ['submitted', 'returned', 'graded']) $(`#c-${k}`).textContent = r.counts[k] ? `· ${r.counts[k]}` : '';
    const list = r.submissions.filter((s) => inPath(s));
    $('#rq').innerHTML = list.length ? list.map((s) => `<div class="panel" id="sub-${s.id}" style="--accent:${s.accent || 'var(--sand)'}"><div class="rq-head"><span class="av" style="--c:${s.accent || 'var(--sand)'}">${esc(initials(s.name))}</span>
        <div class="t"><strong>${esc(s.module.title)}</strong><small><a href="#students/${s.studentId}">${esc(s.name)}</a> · ${esc(s.pathName)}${s.module.week ? ` · Week ${s.module.week}` : ''} · ${esc(s.module.deliverable)}</small></div></div>${subCard(s)}</div>`).join('')
      : `<div class="panel empty">${cubit(S.sub === 'submitted' ? 'hello' : 'hmm')}<div><strong>${S.sub === 'submitted' ? 'Review queue is clear' : 'Nothing here yet'}</strong>${S.sub === 'submitted' ? 'When a student submits an output for one of your modules, it lands here.' : 'Reviewed outputs show up here.'}</div></div>`;
    drawCubits($('#rq'));
    bindGrades($('#rq'), () => reviewsView(v));
    if (focus) { const el = $('#sub-' + focus); if (el) { el.scrollIntoView({ block: 'center' }); const i = el.querySelector('input'); if (i) i.focus({ preventScroll: true }); } }
  }

  /* ---------- messages ---------- */
  let msgTimer = null, lastId = 0, seen = 0;
  async function messagesView(v) {
    const sid = S.arg;
    v.innerHTML = `<div class="chat ${sid ? 'has-thread' : ''}"><nav class="convs" id="convs" aria-label="Conversations"><p class="muted" style="padding:1rem">Loading…</p></nav>
      <section class="thread" id="thread">${sid ? '' : `<div class="chat-empty">${cubit('hello')}<strong>Pick a student</strong><span>Your students’ messages show up on the left.</span></div>`}</section></div>`;
    drawCubits(v);
    loadConvs(sid);
    if (sid) openThread(sid);
  }
  async function loadConvs(active) {
    let convs; try { convs = await api('/api/admin/conversations'); } catch (e) { return; }
    if (S.view !== 'messages') return;
    const ids = new Set(S.home.students.map((s) => s.studentId));
    // the mentor's own students, including ones who have not written yet
    const list = convs.filter((c) => ids.has(c.studentId) && inPath(c));
    $('#convs').innerHTML = list.length ? list.map((c) => `<a href="#messages/${c.studentId}" aria-current="${String(c.studentId) === String(active)}"><span class="av" style="--c:${accentOf(c.path)}">${esc(initials(c.name))}</span>
        <span style="min-width:0"><strong>${esc(c.name)}</strong><small>${c.last ? (c.last.from === 'admin' ? 'You: ' : '') + esc(c.last.body) : 'No messages yet'}</small></span>${c.unread ? `<span class="u">${c.unread}</span>` : `<small>${c.last ? ago(c.last.createdAt) : ''}</small>`}</a>`).join('')
      : `<p class="muted" style="padding:1rem;margin:0">No students yet.</p>`;
  }
  async function openThread(sid) {
    lastId = 0; seen = 0;
    const box = $('#thread');
    box.innerHTML = `<header><button class="back" type="button" onclick="location.hash='#messages'">←</button><span class="av" id="thAv">·</span><div class="t"><strong id="thName">Loading…</strong><small id="thSub"></small></div><a class="btn btn-ghost btn-sm" href="#students/${sid}">Profile</a></header>
      <div class="msgs" id="msgs" aria-live="polite"></div>
      <form class="composer" id="composer"><textarea id="msgIn" rows="1" maxlength="2000" placeholder="Write a message…" aria-label="Message"></textarea><button class="btn btn-accent btn-sm" type="submit" style="height:44px">Send</button></form>`;
    const ta = $('#msgIn');
    ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 150) + 'px'; });
    ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('#composer').requestSubmit(); } });
    $('#composer').onsubmit = async (e) => {
      e.preventDefault();
      const body = ta.value.trim(); if (!body) return;
      ta.value = ''; ta.style.height = '';
      try { await api(`/api/admin/conversations/${sid}`, { method: 'POST', body: JSON.stringify({ body }) }); await pull(sid); loadConvs(sid); }
      catch (err) { ta.value = body; toast(err.message); }
    };
    await pull(sid, true);
    ta.focus();
  }
  async function pull(sid, first) {
    let r; try { r = await api(`/api/admin/conversations/${sid}?after=${lastId}`); } catch (e) { if (first) $('#msgs').innerHTML = `<div class="chat-empty">${cubit('oops')}<strong>Can’t open this chat</strong><span>${esc(e.message)}</span></div>`; drawCubits($('#msgs')); return; }
    if (S.view !== 'messages' || String(S.arg) !== String(sid)) return;
    if (first) {
      const st = r.student; $('#thName').textContent = st.name; $('#thSub').textContent = `${pathOf(st.path)?.name || 'No path'} · ${st.email}`;
      const av = $('#thAv'); av.textContent = initials(st.name); av.style.setProperty('--c', accentOf(st.path));
      if (!r.messages.length) $('#msgs').innerHTML = `<div class="chat-empty" id="mEmpty">${cubit('hello')}<strong>Say hi to ${esc(st.name.split(' ')[0])}</strong><span>Introduce yourself as their mentor or ask how the path is going.</span></div>`;
      drawCubits($('#msgs'));
      const before = S.home.counts.unread; await refresh(); if (S.home.counts.unread !== before) loadConvs(sid);
    }
    const box = $('#msgs');
    if (r.messages.length) {
      const e = $('#mEmpty'); if (e) e.remove();
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
      let prevDay = box.dataset.day || '';
      for (const m of r.messages) {
        const day = new Date(m.createdAt).toDateString();
        if (day !== prevDay) { box.insertAdjacentHTML('beforeend', `<div class="day-sep">${new Date(m.createdAt).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</div>`); prevDay = day; }
        const me = m.from === 'admin';
        box.insertAdjacentHTML('beforeend', `<div class="msg ${me ? 'me' : 'them'}">${esc(m.body)}</div><div class="msg-meta ${me ? 'me' : ''}" data-mid="${m.id}">${me && m.by && m.by !== S.me.email ? esc(m.by.split('@')[0]) + ' · ' : ''}${time(m.createdAt)}</div>`);
        lastId = Math.max(lastId, m.id);
      }
      box.dataset.day = prevDay;
      if (atBottom || first) box.scrollTop = box.scrollHeight;
    }
    if (r.seenUpTo !== seen) {
      seen = r.seenUpTo;
      box.querySelectorAll('.msg-meta .seen').forEach((x) => x.remove());
      const last = [...box.querySelectorAll('.msg-meta.me')].filter((x) => Number(x.dataset.mid) <= seen).pop();
      if (last) last.insertAdjacentHTML('beforeend', '<span class="seen"> · Seen</span>');
    }
    clearTimeout(msgTimer);
    msgTimer = setTimeout(() => pull(sid), document.hidden ? 30000 : 5000);
  }

  /* ---------- announcements ---------- */
  function annView(v) {
    const ps = S.home.paths;
    v.innerHTML = `<div class="grid">
      <div class="panel"><h2>Posted <span class="label">Students see these in their portal</span></h2><ul class="anns" id="anns"></ul></div>
      <div class="panel"><h2>New announcement</h2>
        <form class="ann-form" id="annForm" novalidate>
          ${ps.length > 1 ? `<div class="field"><label for="aPath">Path</label><select id="aPath">${ps.map((p) => `<option value="${p.id}" ${p.id === S.path ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>` : ''}
          <div class="field"><label for="aTitle">Title</label><input id="aTitle" type="text" maxlength="120" placeholder="Week 3 modules are open"></div>
          <div class="field"><label for="aBody">Message <span class="muted" style="font-weight:400">(optional)</span></label><textarea id="aBody" maxlength="2000" placeholder="What to bring, what we'll cover, reminders…"></textarea></div>
          <p class="muted" style="font-size:.85rem;margin:0">Setting up a meeting? Use <a href="#schedule">Schedule</a> so it shows with its link and time in your students’ portal.</p>
          <div class="form-err" id="aErr" role="alert"></div>
          <button class="btn btn-accent" type="submit" style="justify-content:center">Post to ${ps.length === 1 ? esc(ps[0].name) + ' students' : 'students'}</button>
        </form></div></div>`;
    const draw = () => {
      const list = S.home.announcements.filter(inPath);
      $('#anns').innerHTML = list.length ? list.map((a) => {
        const p = pathOf(a.pathId);
        const canDel = S.me.role !== 'mentor' || a.adminId === S.home.me.id;
        return `<li class="ann" style="--c:${p?.accent || 'var(--sand)'}"><div class="ann-top"><strong>${esc(a.title)}</strong>${canDel ? `<button class="del" type="button" data-del="${a.id}">Remove</button>` : ''}</div>
          ${a.body ? `<p>${esc(a.body)}</p>` : ''}
          <div class="ann-meta">${a.eventAt ? `<span class="chip accent" style="--accent:${p?.accent || 'var(--sand)'}">📅 ${fmtFull(a.eventAt)}</span>` : ''}${a.link ? `<a class="chip" href="${esc(a.link)}" target="_blank" rel="noopener">↗ Join link</a>` : ''}<span class="chip" style="--c:${p?.accent}"><i></i>${esc(p?.code || a.pathId)}</span><span class="sub-meta">${esc(a.by)} · ${ago(a.createdAt)}</span></div></li>`;
      }).join('') : `<li class="empty">${cubit('hmm')}<div><strong>No announcements yet</strong>Post office hours, reminders or a workshop. Your students see them on their portal home.</div></li>`;
      drawCubits($('#anns'));
    };
    draw();
    $('#anns').onclick = async (e) => {
      const b = e.target.closest('[data-del]'); if (!b) return;
      try { await api(`/api/admin/mentor/announcements/${b.dataset.del}`, { method: 'DELETE' }); S.home.announcements = S.home.announcements.filter((a) => String(a.id) !== b.dataset.del); draw(); toast('Announcement removed'); }
      catch (err) { toast(err.message); }
    };
    $('#annForm').onsubmit = async (e) => {
      e.preventDefault(); $('#aErr').textContent = '';
      const body = { pathId: $('#aPath') ? $('#aPath').value : ps[0]?.id, title: $('#aTitle').value.trim(), body: $('#aBody').value.trim() };
      if (!body.title) { $('#aErr').textContent = 'Give the announcement a title.'; $('#aTitle').focus(); return; }
      try {
        const a = await api('/api/admin/mentor/announcements', { method: 'POST', body: JSON.stringify(body) });
        S.home.announcements.unshift(a); e.target.reset(); draw(); toast('Posted. Your students will see it in their portal.');
      } catch (err) { $('#aErr').textContent = err.message; }
    };
  }

  /* ---------- shared with mentor-modules.js and mentor-schedule.js ---------- */
  const ctx = { $, esc, fmt, fmtFull, ago, toast, api, cubit, drawCubits, pathOf, accentOf,
    get S() { return S; }, refresh: async () => { await refresh(); },
    defaultPath: () => S.path || (S.home.paths[0] && S.home.paths[0].id) || null };
  window.addEventListener('beforeunload', (e) => { if (window.MentorModules && MentorModules.busy()) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------- boot ---------- */
  fetch('/api/admin/me', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).then((m) => (m ? start(m) : showAuth())).catch(showAuth);
})();
