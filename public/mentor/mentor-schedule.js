/* Mentor portal: Schedule. Meetings for a path's students (once or weekly), each with its meeting
   link. Students see the next ones, with a Join button, in their portal. */
(function () {
  let C;
  const S2 = { data: null, editing: null };
  const DURS = [15, 30, 45, 60, 90, 120, 180];
  const pad = (n) => String(n).padStart(2, '0');
  const localInput = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const dateInput = (iso) => { const d = new Date(iso); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const hm = (iso) => new Date(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  const canEdit = (m) => C.S.me.role !== 'mentor' || m.adminId === C.S.home.me.id;
  const inPath = (x) => !C.S.path || x.pathId === C.S.path;

  async function view(el, ctx) {
    C = ctx;
    if (!C.S.home.paths.length) { el.innerHTML = `<div class="panel empty">${C.cubit('hmm')}<div><strong>No path yet</strong>Ask an owner to assign the paths you mentor.</div></div>`; C.drawCubits(el); return; }
    el.innerHTML = '<p class="muted">Loading schedule…</p>';
    try { S2.data = await C.api('/api/admin/mentor/meetings'); } catch (e) { el.innerHTML = `<div class="panel"><p class="form-err">${C.esc(e.message)}</p></div>`; return; }
    if (C.S.view !== 'schedule') return;
    draw(el);
  }

  function draw(el) {
    const esc = C.esc;
    const up = S2.data.upcoming.filter(inPath);
    const series = S2.data.meetings.filter(inPath);
    // group sessions by day
    const days = [];
    for (const o of up) {
      const k = new Date(o.startsAt).toDateString();
      let d = days.find((x) => x.k === k); if (!d) days.push(d = { k, at: o.startsAt, items: [] });
      d.items.push(o);
    }
    const now = Date.now();
    el.innerHTML = `<div class="grid">
      <div class="stack">
        <div class="panel"><h2>Coming up <span class="label">Next 60 days</span></h2>
          ${days.length ? `<div class="agenda">${days.map((d) => `<div class="aday"><div class="when" style="--accent:var(--sand)"><span>${new Date(d.at).toLocaleDateString(undefined, { weekday: 'short' })}</span><b>${new Date(d.at).getDate()}</b></div>
            <ul>${d.items.map((o) => { const p = C.pathOf(o.pathId); const live = new Date(o.startsAt) <= now && new Date(o.endsAt) >= now;
              return `<li class="occ ${live ? 'live' : ''}" style="--c:${p?.accent || 'var(--sand)'}"><div><strong>${esc(o.title)}</strong><small>${hm(o.startsAt)} to ${hm(o.endsAt)} · ${esc(p?.code || o.pathId)}${o.repeat === 'weekly' ? ' · weekly' : ''}${live ? ' · <b>happening now</b>' : ''}</small></div>
                ${o.link ? `<a class="btn btn-sm ${live ? 'btn-accent' : 'btn-ghost'}" href="${esc(o.link)}" target="_blank" rel="noopener">Join</a>` : '<span class="muted" style="font-size:.8rem">No link</span>'}</li>`; }).join('')}</ul></div>`).join('')}</div>`
            : `<div class="empty">${C.cubit('hello')}<div><strong>Nothing scheduled</strong>Add your first meeting. Students see it in their portal with the link.</div></div>`}
        </div>
        <div class="panel"><h2>All meetings <span class="label">${series.length}</span></h2>
          ${series.length ? `<ul class="series">${series.map((m) => { const p = C.pathOf(m.pathId);
            return `<li style="--c:${p?.accent || 'var(--sand)'}"><div><strong>${esc(m.title)}</strong><small>${m.repeat === 'weekly' ? `Weekly on ${new Date(m.startsAt).toLocaleDateString(undefined, { weekday: 'long' })}s at ${hm(m.startsAt)}${m.repeatUntil ? ` until ${C.fmt(m.repeatUntil)}` : ''}` : C.fmtFull(m.startsAt)} · ${m.durationMin} min · ${esc(p?.code || m.pathId)} · ${esc(m.by)}</small></div>
              ${canEdit(m) ? `<span class="acts"><button class="link-btn" type="button" data-edit="${m.id}">Edit</button><button class="link-btn danger-link" type="button" data-del="${m.id}">Delete</button></span>` : ''}</li>`; }).join('')}</ul>` : '<p class="muted" style="margin:0">None yet.</p>'}
        </div>
      </div>
      <div class="panel" id="meetPanel">${form()}</div>
    </div>`;
    C.drawCubits(el);
    bind(el);
  }

  function form() {
    const esc = C.esc, ps = C.S.home.paths, m = S2.editing;
    const start = m ? m.startsAt : (() => { const d = new Date(Date.now() + 864e5); d.setHours(16, 0, 0, 0); return d.toISOString(); })();
    const path = m ? m.pathId : C.defaultPath();
    return `<h2>${m ? 'Edit meeting' : 'New meeting'}${m ? ' <button class="link-btn" type="button" id="mtCancel">Cancel</button>' : ''}</h2>
      <form class="ann-form" id="meetForm" novalidate>
        ${ps.length > 1 ? `<div class="field"><label for="mtPath">Path</label><select id="mtPath">${ps.map((p) => `<option value="${p.id}" ${p.id === path ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></div>` : ''}
        <div class="field"><label for="mtTitle">Title</label><input id="mtTitle" type="text" maxlength="120" value="${esc(m?.title || '')}" placeholder="Weekly QA stand-up"></div>
        <div class="two"><div class="field"><label for="mtStart">Date and time</label><input id="mtStart" type="datetime-local" value="${localInput(start)}"></div>
          <div class="field"><label for="mtDur">Length</label><select id="mtDur">${DURS.map((d) => `<option value="${d}" ${(m?.durationMin || 60) === d ? 'selected' : ''}>${d < 60 ? d + ' min' : d / 60 + (d === 60 ? ' hour' : ' hours')}</option>`).join('')}</select></div></div>
        <div class="field"><label for="mtLink">Meeting link</label><input id="mtLink" type="url" value="${esc(m?.link || '')}" placeholder="https://meet.google.com/abc-defg-hij"><span class="hint">Google Meet, Zoom, Teams or Discord. Students get a Join button.</span></div>
        <div class="field"><label class="check"><input type="checkbox" id="mtWeekly" ${m?.repeat === 'weekly' ? 'checked' : ''}> Repeat every week</label></div>
        <div class="field" id="mtUntilBox" ${m?.repeat === 'weekly' ? '' : 'hidden'}><label for="mtUntil">Last week <span class="muted" style="font-weight:400">(optional)</span></label><input id="mtUntil" type="date" value="${m?.repeatUntil ? dateInput(m.repeatUntil) : ''}"></div>
        <div class="field"><label for="mtNotes">Notes <span class="muted" style="font-weight:400">(optional)</span></label><textarea id="mtNotes" maxlength="1500" placeholder="Agenda, what to prepare">${esc(m?.notes || '')}</textarea></div>
        <div class="form-err" id="mtErr" role="alert"></div>
        <button class="btn btn-accent" type="submit" style="justify-content:center">${m ? 'Save meeting' : 'Add to schedule'}</button>
      </form>`;
  }

  function bind(el) {
    const panel = el.querySelector('#meetPanel');
    const wire = () => {
      panel.querySelector('#mtWeekly').onchange = (e) => { panel.querySelector('#mtUntilBox').hidden = !e.target.checked; };
      const cancel = panel.querySelector('#mtCancel'); if (cancel) cancel.onclick = () => { S2.editing = null; panel.innerHTML = form(); wire(); };
      panel.querySelector('#meetForm').onsubmit = async (e) => {
        e.preventDefault();
        const err = panel.querySelector('#mtErr'); err.textContent = '';
        const v = (id) => panel.querySelector(id)?.value.trim();
        const start = v('#mtStart'), weekly = panel.querySelector('#mtWeekly').checked, until = v('#mtUntil');
        const body = { pathId: v('#mtPath') || C.defaultPath(), title: v('#mtTitle'), startsAt: start ? new Date(start).toISOString() : '', durationMin: Number(v('#mtDur')), link: v('#mtLink'), notes: v('#mtNotes'),
          repeat: weekly ? 'weekly' : 'none', repeatUntil: weekly && until ? new Date(until + 'T23:59').toISOString() : null };
        if (!body.title) { err.textContent = 'Give the meeting a title.'; panel.querySelector('#mtTitle').focus(); return; }
        if (!body.startsAt) { err.textContent = 'Pick the date and time.'; return; }
        try {
          const editing = S2.editing;
          await C.api(editing ? `/api/admin/mentor/meetings/${editing.id}` : '/api/admin/mentor/meetings', { method: editing ? 'PUT' : 'POST', body: JSON.stringify(body) });
          S2.editing = null;
          C.toast(editing ? 'Meeting updated' : 'Added. Your students see it in their portal.');
          await C.refresh(); view(el, C);
        } catch (e2) { err.textContent = e2.message; }
      };
    };
    wire();
    el.onclick = async (e) => {
      const ed = e.target.closest('[data-edit]'), del = e.target.closest('[data-del]');
      if (ed) { S2.editing = S2.data.meetings.find((m) => String(m.id) === ed.dataset.edit); panel.innerHTML = form(); wire(); panel.scrollIntoView({ block: 'start', behavior: 'smooth' }); panel.querySelector('#mtTitle').focus({ preventScroll: true }); }
      if (del) {
        if (del.dataset.sure !== '1') { del.dataset.sure = '1'; del.textContent = 'Delete for everyone?'; setTimeout(() => { del.dataset.sure = ''; del.textContent = 'Delete'; }, 4000); return; }
        try { await C.api(`/api/admin/mentor/meetings/${del.dataset.del}`, { method: 'DELETE' }); C.toast('Meeting deleted'); await C.refresh(); view(el, C); } catch (e2) { C.toast(e2.message); }
      }
    };
  }

  window.MentorSchedule = { view };
})();
