/* Admin: Team & settings. Email status, cohorts, the admin team and roles, backups and the activity log.
   Each section shows only when the signed-in admin's role allows it (see lib/access.js).
   Uses window.SBX (api, toast, esc, ROLES, me, refreshCohorts) from admin/index.html. */
(function () {
  'use strict';
  const $ = (s, r) => (r || document).querySelector(s);
  const S = () => window.SBX;
  const esc = (v) => S().esc(v);
  const when = (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const ROLE_INFO = {
    owner: 'Everything, including the team, backups and deleting applications.',
    officer: 'Applicants, paths, reviews, projects, messages, cohorts and the activity log.',
    mentor: 'Reviews submissions and chats with students, only in the paths they mentor.',
  };
  const ACTIONS = {
    'signin': 'signed in', 'password.reset': 'reset their password', 'application.update': 'updated application', 'application.delete': 'deleted application',
    'path.save': 'saved path', 'path.reset': 'reset path to defaults', 'submission.grade': 'graded', 'submission.return': 'returned', 'submission.reopen': 'reopened',
    'project.create': 'created project', 'project.update': 'updated project', 'project.delete': 'deleted project', 'team.invite': 'invited', 'team.update': 'changed the role of',
    'team.remove': 'removed', 'team.reset_link': 'made a reset link for', 'student.reset_link': 'made a reset link for', 'cohort.current': 'set the current cohort to', 'backup.download': 'downloaded a backup',
  };
  const st = { log: [], logDone: false, invite: { role: 'officer', paths: [] } };

  async function settings() {
    const root = $('#settingsRoot');
    const me = S().me();
    const can = (a) => me.areas.includes(a);
    root.innerHTML = `
      <div class="page-head"><div><span class="label">Team &amp; settings</span><h1>Run SandBox</h1><p>Cohorts, who can do what, backups and a log of every change.</p></div></div>
      <div class="tm-grid">
        <div class="tm-col">
          <section class="ed-sec" id="emailSec"></section>
          ${can('settings') ? '<section class="ed-sec" id="cohortSec"><p class="muted">Loading cohorts…</p></section>' : ''}
          ${can('backup') ? '<section class="ed-sec" id="backupSec"></section>' : ''}
        </div>
        <div class="tm-col">
          ${can('team') ? '<section class="ed-sec" id="teamSec"><p class="muted">Loading the team…</p></section>' : ''}
          ${can('audit') ? '<section class="ed-sec" id="auditSec"><p class="muted">Loading activity…</p></section>' : ''}
        </div>
      </div>`;
    renderEmail(me);
    if (can('backup')) renderBackup();
    await Promise.all([can('settings') && loadCohorts(), can('team') && loadTeam(), can('audit') && loadAudit(true)]);
  }

  /* ---------- email ---------- */
  function renderEmail(me) {
    $('#emailSec').innerHTML = me.emailOn
      ? `<h2>Email <span class="rv-pill p-gr">● on</span></h2><p class="tm-note">Applicants get a confirmation when they apply and an email when their status changes. Students and admins can reset forgotten passwords.</p>`
      : `<h2>Email <span class="rv-pill p-ret">off</span></h2><p class="tm-note">No emails go out yet. To turn them on, add <code>RESEND_API_KEY</code> and <code>MAIL_FROM</code> in Vercel → Settings → Environment Variables and redeploy. Until then, use <b>Password reset link</b> on an applicant or team member to help someone who is locked out.</p>`;
  }

  /* ---------- cohorts ---------- */
  async function loadCohorts() {
    let d; try { d = await S().api('/api/admin/settings'); } catch (e) { S().toast(e.message); return; }
    const sec = $('#cohortSec');
    sec.innerHTML = `<h2>Cohorts <span class="label">${d.cohorts.length}</span></h2>
      <p class="tm-note">New applications and projects join the current cohort. Filter applicants and the overview by cohort to keep each intake separate.</p>
      <ul class="tm-list">${d.cohorts.map((c) => `<li><div><strong>${esc(c.name)}</strong>${c.current ? ' <span class="rv-pill p-gr">current</span>' : ''}
        <small>${c.applicants} applicant${c.applicants === 1 ? '' : 's'} · ${c.accepted} accepted · ${c.projects} project${c.projects === 1 ? '' : 's'}</small></div>
        ${c.current ? '' : `<button class="btn btn-ghost btn-sm" type="button" data-make="${esc(c.name)}">Make current</button>`}</li>`).join('')}</ul>
      <form class="tm-inline" id="cohortForm" novalidate><div class="field"><label for="cohortName">Start a new cohort</label><input id="cohortName" type="text" maxlength="60" placeholder="e.g. 2027 Batch 2"></div>
        <button class="btn btn-primary btn-sm" type="submit">Start and make current</button></form>`;
    const setCurrent = async (name) => {
      try { await S().api('/api/admin/settings', { method: 'PUT', body: JSON.stringify({ currentCohort: name }) }); S().toast(`${name} is now the current cohort`); S().refreshCohorts(); loadCohorts(); if ($('#auditSec')) loadAudit(true); }
      catch (e) { S().toast(e.message); }
    };
    sec.onclick = (e) => { const b = e.target.closest('[data-make]'); if (b) setCurrent(b.dataset.make); };
    $('#cohortForm').onsubmit = (e) => { e.preventDefault(); const n = $('#cohortName').value.trim(); if (!n) { $('#cohortName').focus(); return; } setCurrent(n); };
  }

  /* ---------- team ---------- */
  const pathChecks = (sel, name) => Object.entries(S().ROLES).map(([k, v]) => `<label class="tm-chip"><input type="checkbox" name="${name}" value="${k}"${sel.includes(k) ? ' checked' : ''}> ${esc(v)}</label>`).join('');
  async function loadTeam() {
    let d; try { d = await S().api('/api/admin/team'); } catch (e) { S().toast(e.message); return; }
    const me = S().me();
    const sec = $('#teamSec');
    sec.innerHTML = `<h2>Team <span class="label">${d.members.length}</span></h2>
      <div class="tm-roles">${Object.entries(ROLE_INFO).map(([r, t]) => `<div><b>${r}</b><span>${t}</span></div>`).join('')}</div>
      <ul class="tm-list">${d.members.map((m) => `<li class="tm-member" data-id="${m.id}">
        <div><strong>${esc(m.name || m.email)}</strong>${m.email === me.email ? ' <span class="rv-pill">you</span>' : ''}${m.invited ? ' <span class="rv-pill p-sub">invited</span>' : ''}
          <small>${m.name ? esc(m.email) + ' · ' : ''}${m.lastSeenAt ? 'active ' + when(m.lastSeenAt) : 'not signed in yet'}</small>
          ${m.role === 'mentor' ? `<div class="tm-chips">${pathChecks(m.paths, 'mp' + m.id)}</div>` : ''}</div>
        <div class="tm-actions">
          <select data-k="role" aria-label="Role for ${esc(m.email)}"${m.email === me.email ? ' disabled' : ''}>${Object.keys(ROLE_INFO).map((r) => `<option${r === m.role ? ' selected' : ''}>${r}</option>`).join('')}</select>
          <button class="btn btn-ghost btn-sm" type="button" data-act="link">Reset link</button>
          ${m.email === me.email ? '' : '<button class="btn btn-ghost btn-sm" type="button" data-act="remove">Remove</button>'}
        </div><div class="tm-out"></div></li>`).join('')}</ul>
      <form id="inviteForm" class="tm-invite" novalidate>
        <h3>Invite someone</h3>
        <div class="row2" style="grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) auto">
          <div class="field"><label for="ivEmail">Email</label><input id="ivEmail" type="email" placeholder="name@school.edu"></div>
          <div class="field"><label for="ivName">Name <span class="opt">(optional)</span></label><input id="ivName" type="text" maxlength="80"></div>
          <div class="field"><label for="ivRole">Role</label><select id="ivRole">${Object.keys(ROLE_INFO).map((r) => `<option${r === st.invite.role ? ' selected' : ''}>${r}</option>`).join('')}</select></div>
        </div>
        <div class="field" id="ivPaths"${st.invite.role === 'mentor' ? '' : ' hidden'}><span class="flabel">Paths they mentor</span><div class="tm-chips">${pathChecks(st.invite.paths, 'ivp')}</div></div>
        <div class="form-err" id="ivErr" role="alert"></div>
        <div><button class="btn btn-primary btn-sm" type="submit">Send invite</button></div>
        <div id="ivOut"></div>
      </form>`;

    const patch = async (li, body) => {
      try { await S().api('/api/admin/team/' + li.dataset.id, { method: 'PATCH', body: JSON.stringify(body) }); S().toast('Saved'); loadTeam(); }
      catch (e) { S().toast(e.message); loadTeam(); }
    };
    sec.onchange = (e) => {
      const li = e.target.closest('.tm-member'); if (!li) return;
      if (e.target.dataset.k === 'role') {
        const role = e.target.value;
        if (role === 'mentor') { li.querySelector('div').insertAdjacentHTML('beforeend', `<div class="tm-chips">${pathChecks([], 'mp' + li.dataset.id)}</div><small class="tm-hint">Pick the paths they mentor to save.</small>`); return; }
        patch(li, { role });
      } else if (e.target.name && e.target.name.startsWith('mp')) {
        const paths = [...li.querySelectorAll(`input[name="${e.target.name}"]:checked`)].map((x) => x.value);
        if (paths.length) patch(li, { role: 'mentor', paths });
      }
    };
    sec.onclick = async (e) => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const li = b.closest('.tm-member');
      if (b.dataset.act === 'remove') {
        $('.tm-out', li).innerHTML = `<div class="danger-zone" style="margin-top:.6rem"><span style="font-size:.88rem">Remove this person from the admin team?</span><button class="btn btn-danger btn-sm" type="button" data-act="removeYes">Remove</button><button class="btn btn-ghost btn-sm" type="button" data-act="cancel">Keep</button></div>`;
      } else if (b.dataset.act === 'cancel') { $('.tm-out', li).innerHTML = ''; }
      else if (b.dataset.act === 'removeYes') {
        try { await S().api('/api/admin/team/' + li.dataset.id, { method: 'DELETE' }); S().toast('Removed from the team'); loadTeam(); } catch (err) { S().toast(err.message); }
      } else if (b.dataset.act === 'link') {
        try {
          const r = await S().api(`/api/admin/team/${li.dataset.id}/reset-link`, { method: 'POST' });
          showLink($('.tm-out', li), r.url, `Send this link to them. It works once, for ${r.expiresInHours} hours.`);
        } catch (err) { S().toast(err.message); }
      }
    };
    $('#ivRole').onchange = (e) => { st.invite.role = e.target.value; $('#ivPaths').hidden = st.invite.role !== 'mentor'; };
    $('#inviteForm').onsubmit = async (e) => {
      e.preventDefault(); $('#ivErr').textContent = '';
      const body = { email: $('#ivEmail').value.trim(), name: $('#ivName').value.trim(), role: $('#ivRole').value, paths: [...document.querySelectorAll('input[name="ivp"]:checked')].map((x) => x.value) };
      if (!body.email) { $('#ivErr').textContent = 'Enter their email.'; $('#ivEmail').focus(); return; }
      try {
        const r = await S().api('/api/admin/team', { method: 'POST', body: JSON.stringify(body) });
        await loadTeam();
        showLink($('#ivOut'), r.inviteUrl, r.emailed ? `Invite emailed to ${body.email}. You can also share this link; it works for 7 days.` : `Email isn't on, so send this link to ${body.email} yourself. It works for 7 days.`);
        S().toast('Invite created');
      } catch (err) { $('#ivErr').textContent = err.message; }
    };
  }
  async function showLink(el, url, label) {
    el.innerHTML = `<div class="field" style="margin-top:.6rem"><label>${esc(label)}</label><input type="text" readonly value="${esc(url)}"></div>`;
    const inp = $('input', el); inp.select();
    try { await navigator.clipboard.writeText(url); S().toast('Link copied'); } catch (e) { /* user can copy it */ }
  }

  /* ---------- backup ---------- */
  function renderBackup() {
    $('#backupSec').innerHTML = `<h2>Backup</h2>
      <p class="tm-note">Download everything (applicants, accounts, paths, submissions, projects, messages and the activity log) as one file. Keep it somewhere private: it holds student data and password hashes.</p>
      <p class="tm-note">Restore with <code>npm run restore -- backup.json</code> (see the README). Your Neon database also keeps its own history you can roll back to.</p>
      <div><a class="btn btn-ghost btn-sm" href="/api/admin/export" download>Download backup</a></div>`;
    $('#backupSec a').addEventListener('click', () => setTimeout(() => { if ($('#auditSec')) loadAudit(true); }, 1500));
  }

  /* ---------- activity log ---------- */
  async function loadAudit(fresh) {
    const before = !fresh && st.log.length ? st.log[st.log.length - 1].id : '';
    let d; try { d = await S().api('/api/admin/audit' + (before ? '?before=' + before : '')); } catch (e) { S().toast(e.message); return; }
    st.log = fresh ? d.entries : st.log.concat(d.entries);
    st.logDone = d.entries.length < 100;
    const sec = $('#auditSec'); if (!sec) return;
    const em = d.email.last7Days;
    const detail = (e) => {
      const x = e.detail || {};
      if (e.action === 'application.update') return [x.status && `status ${x.status[0]} → ${x.status[1]}`, x.path && `path ${x.path[1] || 'cleared'}`, x.cohort && `cohort ${x.cohort[1]}`, x.notes && 'notes'].filter(Boolean).join(', ');
      if (e.action === 'submission.grade') return `${x.score}/100`;
      if (e.action.startsWith('team.') && x.role) return x.role + (x.paths && x.paths.length ? ` (${x.paths.join(', ')})` : '');
      return '';
    };
    sec.innerHTML = `<h2>Activity <span class="label">emails, last 7 days: ${em.sent || 0} sent${em.failed ? ` · <span style="color:var(--danger)">${em.failed} failed</span>` : ''}${em.skipped ? ` · ${em.skipped} not sent (email off)` : ''}</span></h2>
      ${st.log.length ? `<ol class="tm-log">${st.log.map((e) => `<li><time>${when(e.createdAt)}</time><span><b>${esc(e.actor)}</b> ${esc(ACTIONS[e.action] || e.action)} ${e.target ? `<span class="mono">${esc(e.target)}</span>` : ''}${detail(e) ? ` <small>${esc(detail(e))}</small>` : ''}</span></li>`).join('')}</ol>` : '<p class="tm-note">Nothing yet. Changes by any admin show up here.</p>'}
      ${st.logDone ? '' : '<div><button class="btn btn-ghost btn-sm" type="button" id="logMore">Show older</button></div>'}`;
    const more = $('#logMore'); if (more) more.onclick = () => loadAudit(false);
  }

  window.AdminTeam = { settings };
})();
