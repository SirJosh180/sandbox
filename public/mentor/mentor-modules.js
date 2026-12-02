/* Mentor portal: Modules. Mentors build the modules of the paths they mentor: the lesson (description,
   video, files, links) and its activity (what to submit, instructions, due date). Changes are a draft
   until "Save changes"; the server keeps module ids so students' progress and submissions stay attached. */
(function () {
  let C; // helpers from mentor.js
  const M = { pathId: null, path: null, draft: null, stats: { done: {}, submissions: {} }, dirty: false, open: new Set(), uploads: {}, confirmDel: null, cfg: null, saving: false };
  let seq = 0;
  const key = () => 'k' + ++seq;
  const fmtSize = (b) => (b >= 1048576 ? (b / 1048576).toFixed(b >= 10485760 ? 0 : 1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
  const fileIcon = (n) => ({ pdf: '📄', pptx: '📊', docx: '📝', xlsx: '📈', zip: '🗜️', png: '🖼️', jpg: '🖼️' })[(n.split('.').pop() || '').toLowerCase()] || '📎';
  const clone = (x) => JSON.parse(JSON.stringify(x));

  function busy() { return M.dirty || Object.keys(M.uploads).length > 0 || M.saving; }

  async function view(el, ctx) {
    C = ctx;
    const want = C.defaultPath();
    if (!want) { el.innerHTML = `<div class="panel empty">${C.cubit('hmm')}<div><strong>No path yet</strong>Ask an owner to assign the paths you mentor.</div></div>`; C.drawCubits(el); return; }
    if (!M.cfg) M.cfg = await C.api('/api/admin/uploads/config').catch(() => ({ mode: 'none', types: [], fileTypes: [], maxMB: 0, fileMaxMB: 0 }));
    if (M.pathId !== want || !M.draft) {
      el.innerHTML = '<p class="muted">Loading modules…</p>';
      try { await load(want); } catch (e) { el.innerHTML = `<div class="panel"><p class="form-err">${C.esc(e.message)}</p></div>`; return; }
    }
    draw(el);
  }
  async function load(pathId) {
    const p = await C.api(`/api/admin/mentor/paths/${encodeURIComponent(pathId)}`);
    M.pathId = pathId; M.path = p; M.stats = p.stats; M.dirty = false; M.open = new Set(); M.confirmDel = null;
    M.draft = clone(p.modules).map((m) => ({ ...m, _k: key(), resources: m.resources || [], files: m.files || [] }));
  }
  const root = () => document.getElementById('view');
  const redraw = () => { if (C.S.view === 'modules') draw(root()); };
  function touch() { M.dirty = true; const b = document.getElementById('modSave'); if (b) { b.disabled = false; document.getElementById('modDiscard').hidden = false; document.getElementById('modBar').classList.add('dirty'); } }

  function draw(el) {
    const p = M.path, esc = C.esc;
    const multi = C.S.home.paths.length > 1;
    el.innerHTML = `<div class="modbar ${M.dirty ? 'dirty' : ''}" id="modBar" style="--c:${p.accent}">
        <div class="t"><span class="label">${multi && !C.S.path ? 'Showing your first path. Pick another above.' : 'Modules and activities'}</span><strong><i></i>${esc(p.name)}</strong><small>${M.draft.length} module${M.draft.length === 1 ? '' : 's'} · students see changes when you save</small></div>
        <div class="acts"><button class="btn btn-ghost btn-sm" type="button" id="modAdd">＋ Add module</button><button class="btn btn-ghost btn-sm" type="button" id="modDiscard" ${M.dirty ? '' : 'hidden'}>Discard</button><button class="btn btn-accent btn-sm" type="button" id="modSave" ${M.dirty ? '' : 'disabled'}>${M.saving ? 'Saving…' : 'Save changes'}</button></div>
      </div>
      <ol class="mlist" id="mlist" style="--accent:${p.accent};--accent-ink:${p.accentInk || '#10141b'}">${M.draft.map(card).join('')}</ol>
      ${M.draft.length ? '' : `<div class="panel empty">${C.cubit('build')}<div><strong>No modules yet</strong>Add the first module for your students.</div></div>`}`;
    C.drawCubits(el);
    bind(el);
  }

  function card(m, i) {
    const esc = C.esc, open = M.open.has(m._k);
    const done = M.stats.done[m.id] || 0, subs = M.stats.submissions[m.id] || 0;
    const due = m.due ? new Date(m.due + 'T23:59:00') : null;
    const meta = [m.video ? '🎬 Video' : '', m.files.length ? `📎 ${m.files.length} file${m.files.length > 1 ? 's' : ''}` : '', m.resources.length ? `🔗 ${m.resources.length} link${m.resources.length > 1 ? 's' : ''}` : ''].filter(Boolean);
    const isNew = !M.path.modules.some((x) => x.id === m.id);
    return `<li class="mcard ${open ? 'open' : ''}" data-k="${m._k}">
      <div class="mhead">
        <span class="mnum">${i + 1}</span>
        <button class="mtitle" type="button" data-act="toggle" aria-expanded="${open}"><span class="wk">Week ${m.week}${due ? ` · due ${due.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}` : ''}${isNew ? ' · new' : ''}</span>
          <strong>${esc(m.title || 'Untitled module')}</strong><small>${m.deliverable ? '→ ' + esc(m.deliverable) : 'No activity yet'}${meta.length ? ' · ' + meta.join(' · ') : ''}</small></button>
        <span class="mstat" title="Students done · submissions">${isNew ? '' : `${done} done · ${subs} sent`}</span>
        <span class="mtools"><button type="button" data-act="up" aria-label="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" data-act="down" aria-label="Move down" ${i === M.draft.length - 1 ? 'disabled' : ''}>↓</button><button type="button" data-act="toggle" aria-label="${open ? 'Close' : 'Edit'}">${open ? 'Close' : 'Edit'}</button></span>
      </div>
      ${open ? editor(m) : ''}
      ${M.confirmDel === m._k ? `<div class="mconfirm">${done || subs ? `<b>${done} student${done === 1 ? '' : 's'} finished this and ${subs} sent work.</b> Removing it hides their progress and submissions for it.` : 'Remove this module?'} <button class="btn btn-sm danger" type="button" data-act="delyes">Remove</button><button class="btn btn-ghost btn-sm" type="button" data-act="delno">Keep</button></div>` : ''}
    </li>`;
  }

  function editor(m) {
    const esc = C.esc, k = m._k, cfg = M.cfg, up = M.uploads[k + ':video'];
    const vid = up ? `<div class="upl"><span>Uploading ${esc(up.name)}… <b data-pct>${up.pct}</b>%</span><span class="bar"><i data-bar style="width:${up.pct}%"></i></span><button class="link-btn" type="button" data-act="cancel" data-u="${k}:video">Cancel</button></div>`
      : m.video ? `<div class="vidrow"><span>🎬 ${m.video.kind === 'file' ? esc(m.video.name || 'Uploaded video') + (m.video.size ? ' · ' + fmtSize(m.video.size) : '') : `<a href="${esc(m.video.url)}" target="_blank" rel="noopener">${esc(m.video.url.replace(/^https:\/\/(www\.)?/, ''))}</a>`}</span><button class="link-btn" type="button" data-act="vidrm">Remove</button></div>`
      : `<div class="vidrow"><button class="btn btn-ghost btn-sm" type="button" data-act="vidup" ${cfg.mode === 'none' ? 'disabled title="Video storage isn’t connected yet"' : ''}>⇪ Upload video</button><input type="url" data-f="videoLink" placeholder="or paste a YouTube or Vimeo link" aria-label="Video link"></div>`;
    const fileUps = Object.entries(M.uploads).filter(([u]) => u.startsWith(k + ':file'));
    return `<div class="medit">
      <div class="mgrid">
        <div class="field" style="grid-column:span 3"><label>Module title</label><input type="text" data-f="title" maxlength="100" value="${esc(m.title)}" placeholder="Writing test cases"></div>
        <div class="field"><label>Week</label><input type="number" data-f="week" min="1" max="52" value="${m.week}"></div>
        <div class="field" style="grid-column:1/-1"><label>What students learn</label><textarea data-f="desc" maxlength="300" placeholder="One or two lines that show on the module card">${esc(m.desc)}</textarea></div>
      </div>
      <fieldset class="mset"><legend>Lesson materials</legend>
        <div class="field"><span class="flabel">Video</span>${vid}</div>
        <div class="field"><span class="flabel">Files <span class="muted" style="font-weight:400">PDF, slides, docs, ZIP or images, up to ${cfg.fileMaxMB || 50} MB</span></span>
          <ul class="flist">${m.files.map((f, i) => `<li><span>${fileIcon(f.url)} <a href="${esc(f.url)}" target="_blank" rel="noopener">${esc(f.name)}</a>${f.size ? ` <small>${fmtSize(f.size)}</small>` : ''}</span><button class="link-btn" type="button" data-act="filerm" data-i="${i}">Remove</button></li>`).join('')}
            ${fileUps.map(([u, x]) => `<li class="upl"><span>Uploading ${esc(x.name)}… <b data-pct>${x.pct}</b>%</span><span class="bar"><i data-bar style="width:${x.pct}%"></i></span><button class="link-btn" type="button" data-act="cancel" data-u="${u}">Cancel</button></li>`).join('')}</ul>
          <div><button class="btn btn-ghost btn-sm" type="button" data-act="fileup" ${cfg.mode === 'none' ? 'disabled title="File storage isn’t connected yet"' : ''}>⇪ Upload files</button></div></div>
        <div class="field"><span class="flabel">Links</span>
          <ul class="rlist">${m.resources.map((r, i) => `<li><input type="text" data-r="${i}" data-rf="label" maxlength="80" value="${esc(r.label)}" placeholder="Label" aria-label="Link label"><input type="url" data-r="${i}" data-rf="url" value="${esc(r.url)}" placeholder="https://…" aria-label="Link address"><button class="link-btn" type="button" data-act="resrm" data-i="${i}" aria-label="Remove link">✕</button></li>`).join('')}</ul>
          <div><button class="link-btn" type="button" data-act="resadd">＋ Add a link</button></div></div>
      </fieldset>
      <fieldset class="mset"><legend>Activity</legend>
        <div class="mgrid">
          <div class="field" style="grid-column:span 3"><label>What students submit</label><input type="text" data-f="deliverable" maxlength="100" value="${esc(m.deliverable)}" placeholder="Test plan for the sign-up flow"></div>
          <div class="field"><label>Due <span class="muted" style="font-weight:400">(optional)</span></label><input type="date" data-f="due" value="${esc(m.due || '')}"></div>
          <div class="field" style="grid-column:1/-1"><label>Instructions</label><textarea data-f="instructions" maxlength="3000" placeholder="Steps, what a good submission looks like, how it will be graded">${esc(m.instructions || '')}</textarea><span class="hint">Students submit a link to their work, and you grade it in Reviews.</span></div>
        </div>
      </fieldset>
      <div class="mfoot"><button class="link-btn danger-link" type="button" data-act="del">Remove module</button><button class="btn btn-ghost btn-sm" type="button" data-act="toggle">Done</button></div>
    </div>`;
  }

  function bind(el) {
    el.querySelector('#modAdd').onclick = () => {
      const last = M.draft[M.draft.length - 1];
      const m = { id: null, _k: key(), week: last ? last.week + 1 : 1, title: '', desc: '', deliverable: '', instructions: '', due: '', video: null, resources: [], files: [] };
      M.draft.push(m); M.open.add(m._k); touch(); redraw();
      const c = document.querySelector(`.mcard[data-k="${m._k}"] [data-f="title"]`); if (c) { c.focus(); c.scrollIntoView({ block: 'center' }); }
    };
    el.querySelector('#modDiscard').onclick = async () => {
      if (Object.keys(M.uploads).length) { C.toast('Wait for the upload to finish'); return; }
      await load(M.pathId); redraw(); C.toast('Changes discarded');
    };
    el.querySelector('#modSave').onclick = save;
    const list = el.querySelector('#mlist');
    list.addEventListener('input', (e) => {
      const c = e.target.closest('.mcard'); if (!c) return;
      const m = M.draft.find((x) => x._k === c.dataset.k);
      const f = e.target.dataset.f, r = e.target.dataset.r;
      if (f === 'week') m.week = Math.max(1, Math.min(52, parseInt(e.target.value, 10) || 1));
      else if (f === 'videoLink') return;
      else if (f) m[f] = e.target.value;
      else if (r !== undefined) m.resources[Number(r)][e.target.dataset.rf] = e.target.value;
      touch();
    });
    list.addEventListener('change', (e) => {
      if (e.target.dataset.f !== 'videoLink') return;
      const c = e.target.closest('.mcard'); const m = M.draft.find((x) => x._k === c.dataset.k);
      const url = e.target.value.trim(); if (!url) return;
      if (!/(youtube\.com|youtu\.be|vimeo\.com)\//i.test(url)) { C.toast('Paste a YouTube or Vimeo link, or upload the video'); return; }
      m.video = { kind: /vimeo/i.test(url) ? 'vimeo' : 'youtube', url }; touch(); redraw();
    });
    list.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act]'); if (!b) return;
      const c = b.closest('.mcard'); const i = M.draft.findIndex((x) => x._k === c.dataset.k); const m = M.draft[i];
      const act = b.dataset.act;
      if (act === 'toggle') { M.open.has(m._k) ? M.open.delete(m._k) : M.open.add(m._k); redraw(); return; }
      if (act === 'up' || act === 'down') { const j = act === 'up' ? i - 1 : i + 1; if (j < 0 || j >= M.draft.length) return; [M.draft[i], M.draft[j]] = [M.draft[j], M.draft[i]]; touch(); redraw(); return; }
      if (act === 'del') { M.confirmDel = m._k; redraw(); return; }
      if (act === 'delno') { M.confirmDel = null; redraw(); return; }
      if (act === 'delyes') { if (Object.keys(M.uploads).some((u) => u.startsWith(m._k))) { C.toast('Wait for the upload to finish'); return; } M.draft.splice(i, 1); M.confirmDel = null; touch(); redraw(); return; }
      if (act === 'vidrm') { m.video = null; touch(); redraw(); return; }
      if (act === 'filerm') { m.files.splice(Number(b.dataset.i), 1); touch(); redraw(); return; }
      if (act === 'resadd') { if (m.resources.length >= 10) { C.toast('Up to 10 links per module'); return; } m.resources.push({ label: '', url: '' }); touch(); redraw(); const ins = document.querySelectorAll(`.mcard[data-k="${m._k}"] [data-rf="label"]`); if (ins.length) ins[ins.length - 1].focus(); return; }
      if (act === 'resrm') { m.resources.splice(Number(b.dataset.i), 1); touch(); redraw(); return; }
      if (act === 'cancel') { const u = M.uploads[b.dataset.u]; if (u) u.abort(); return; }
      if (act === 'vidup') { pick(M.cfg.types.join(','), false, (files) => upload(m, files[0], 'video')); return; }
      if (act === 'fileup') { pick('.pdf,.pptx,.docx,.xlsx,.zip,.png,.jpg,.jpeg', true, (files) => files.slice(0, 10 - m.files.length).forEach((f) => upload(m, f, 'file'))); }
    });
  }

  function pick(accept, multiple, cb) {
    const input = document.createElement('input');
    input.type = 'file'; input.accept = accept; input.multiple = multiple;
    input.addEventListener('change', () => { if (input.files.length) cb([...input.files]); });
    input.click();
  }

  const EXT_TYPE = { mov: 'video/quicktime', mp4: 'video/mp4', webm: 'video/webm', m4v: 'video/x-m4v', pdf: 'application/pdf', zip: 'application/zip', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
    pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  function setPct(u, pct) {
    const x = M.uploads[u]; if (!x) return; x.pct = Math.max(0, Math.min(100, Math.round(pct)));
    const row = [...document.querySelectorAll('[data-u]')].find((b) => b.dataset.u === u); const box = row && row.closest('.upl'); if (!box) return;
    box.querySelector('[data-pct]').textContent = x.pct; box.querySelector('[data-bar]').style.width = x.pct + '%';
  }
  async function upload(m, file, kind) {
    const cfg = M.cfg;
    const type = file.type || EXT_TYPE[(file.name.split('.').pop() || '').toLowerCase()] || '';
    const types = kind === 'file' ? cfg.fileTypes : cfg.types, maxMB = kind === 'file' ? cfg.fileMaxMB : cfg.maxMB;
    if (!types.includes(type)) { C.toast(kind === 'file' ? 'Upload a PDF, PowerPoint, Word, Excel, ZIP, PNG or JPG file' : 'Upload an MP4, WebM or MOV video'); return; }
    if (file.size > maxMB * 1048576) { C.toast(`${file.name} is ${fmtSize(file.size)}. The limit is ${maxMB} MB.`); return; }
    const u = `${m._k}:${kind}${kind === 'file' ? ':' + key() : ''}`;
    M.uploads[u] = { name: file.name, pct: 0, abort: () => {} };
    M.open.add(m._k); redraw();
    try {
      let result;
      if (cfg.mode === 'blob') {
        const { upload: put } = await import('/vendor/vercel-blob-client.js');
        const ctrl = new AbortController(); M.uploads[u].abort = () => ctrl.abort();
        const safe = file.name.toLowerCase().replace(/[^a-z0-9.\-]+/g, '-').replace(/^-+|-+$/g, '').slice(-80) || 'file';
        const blob = await put(`module-${kind === 'file' ? 'files' : 'videos'}/${M.pathId}-${safe}`, file, {
          access: 'public', handleUploadUrl: '/api/admin/uploads/blob', contentType: type,
          multipart: file.size > 20 * 1048576, abortSignal: ctrl.signal, onUploadProgress: (ev) => setPct(u, ev.percentage),
        });
        result = { url: blob.url, size: file.size };
      } else {
        result = await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest(); M.uploads[u].abort = () => xhr.abort();
          xhr.open('POST', `/api/admin/uploads/local${kind === 'file' ? '?kind=file' : ''}`); xhr.setRequestHeader('Content-Type', type);
          xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) setPct(u, (ev.loaded / ev.total) * 100); };
          xhr.onload = () => { let b = {}; try { b = JSON.parse(xhr.responseText); } catch (e) {} if (xhr.status >= 200 && xhr.status < 300) resolve(b); else reject(new Error(b.error || 'Upload failed.')); };
          xhr.onerror = () => reject(new Error('Upload failed. Check your connection.'));
          xhr.onabort = () => reject(Object.assign(new Error('Upload cancelled'), { name: 'AbortError' }));
          xhr.send(file);
        });
      }
      if (kind === 'file') m.files.push({ url: result.url, name: file.name.slice(0, 120), size: result.size || file.size });
      else m.video = { kind: 'file', url: result.url, name: file.name.slice(0, 120), size: result.size || file.size };
      delete M.uploads[u]; touch(); redraw();
      C.toast(`${kind === 'file' ? 'File' : 'Video'} uploaded. Save changes to publish it.`);
    } catch (e) {
      delete M.uploads[u]; redraw();
      C.toast(e.name === 'AbortError' || /abort/i.test(e.message) ? 'Upload cancelled' : e.message);
    }
  }

  async function save() {
    if (Object.keys(M.uploads).length) { C.toast('Wait for the upload to finish'); return; }
    const blank = M.draft.findIndex((m) => !m.title.trim());
    if (blank > -1) { M.open.add(M.draft[blank]._k); redraw(); C.toast(`Module ${blank + 1} needs a title`); const t = document.querySelector(`.mcard[data-k="${M.draft[blank]._k}"] [data-f="title"]`); if (t) t.focus(); return; }
    M.saving = true; redraw();
    const modules = M.draft.map(({ _k, ...m }) => ({ ...m, resources: m.resources.filter((r) => r.url.trim()) }));
    try {
      const r = await C.api(`/api/admin/mentor/paths/${encodeURIComponent(M.pathId)}/modules`, { method: 'PUT', body: JSON.stringify({ modules, updatedAt: M.path.updatedAt }) });
      M.saving = false;
      const keep = [...M.open].map((k) => M.draft.findIndex((m) => m._k === k));
      M.path = { ...M.path, modules: r.modules, updatedAt: r.updatedAt }; M.stats = r.stats; M.dirty = false;
      M.draft = clone(r.modules).map((m) => ({ ...m, _k: key(), resources: m.resources || [], files: m.files || [] }));
      M.open = new Set(keep.filter((i) => i > -1 && M.draft[i]).map((i) => M.draft[i]._k));
      await C.refresh(); redraw();
      C.toast('Saved. Your students see the new modules now.');
    } catch (e) { M.saving = false; redraw(); C.toast(e.message); }
  }

  window.MentorModules = { view, busy };
})();
