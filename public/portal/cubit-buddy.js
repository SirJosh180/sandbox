/* Cubit, the student portal buddy.
   A floating Cubit that collects the student's notifications (new messages from the team,
   the next module to do, videos to watch, application status), shows them as an emoji list,
   and pops up with a speech bubble and emoji when something new happens.
   The portal page drives it through window.CubitBuddy and gives it actions through window.Portal. */
(function () {
  'use strict';
  if (!window.Cubit) return;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const local = {
    get(k) { try { return JSON.parse(localStorage.getItem('sbx-buddy-' + k) || 'null'); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem('sbx-buddy-' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
  };
  const store = {
    get(k) { try { return sessionStorage.getItem('sbx-buddy-' + k); } catch (e) { return null; } },
    set(k, v) { try { sessionStorage.setItem('sbx-buddy-' + k, v); } catch (e) { /* private mode */ } },
  };
  const P = () => window.Portal || {};

  const ctx = { ready: false, first: '', app: null, path: null, progress: [], submissions: {}, projects: [], studentId: null, unread: 0, lastMsg: null, chatOpen: false };
  // news (grades, returns, new projects) stays in the badge until the student opens Cubit
  const newsKey = () => 'seen-' + (ctx.studentId || 'x');
  const seenNews = () => new Set(local.get(newsKey()) || []);
  function newsKeys() {
    const keys = [];
    Object.values(ctx.submissions).forEach((sb) => { if (sb.status !== 'submitted' && sb.reviewedAt) keys.push(`s${sb.id}:${sb.status}:${sb.reviewedAt}`); });
    ctx.projects.forEach((p) => keys.push(`p${p.id}`));
    return keys;
  }
  function markNewsSeen() { local.set(newsKey(), [...new Set([...(local.get(newsKey()) || []), ...newsKeys()])].slice(-200)); }
  let mood = null; let open = false; let items = []; let emojiTimer = null; let emojiIdx = 0;

  const wrap = document.createElement('div');
  wrap.className = 'cubit-helper buddy';
  wrap.hidden = true;
  wrap.innerHTML = `
    <div class="cubit-bubble buddy-bubble" id="buddyBubble" role="dialog" aria-labelledby="buddyTitle" hidden>
      <button type="button" class="cubit-close" aria-label="Close Cubit">×</button>
      <strong class="cubit-title" id="buddyTitle"></strong>
      <p class="cubit-text" id="buddyText"></p>
      <ul class="buddy-list" id="buddyList"></ul>
    </div>
    <div class="buddy-stage">
      <span class="buddy-emoji" aria-hidden="true"></span>
      <button type="button" class="cubit-btn" id="buddyBtn" aria-controls="buddyBubble" aria-expanded="false"></button>
      <span class="buddy-badge" hidden></span>
    </div>`;
  document.body.appendChild(wrap);
  const $ = (s) => wrap.querySelector(s);
  const bubble = $('#buddyBubble'); const btn = $('#buddyBtn'); const badge = $('.buddy-badge'); const emojiEl = $('.buddy-emoji');

  function setMood(m) {
    if (m === mood) return; mood = m;
    btn.innerHTML = Cubit.svg(m);
    btn.classList.remove('cubit-swap'); void btn.offsetWidth; btn.classList.add('cubit-swap');
  }

  /* ---------- what Cubit knows ---------- */
  function build() {
    const out = [];
    const a = ctx.app; const p = ctx.path;
    if (ctx.unread) {
      out.push({ emoji: '💬', kind: 'msg', text: ctx.unread === 1 ? '1 new message from the SandBox team' : `${ctx.unread} new messages from the SandBox team`,
        sub: ctx.lastMsg ? `“${ctx.lastMsg.body.slice(0, 80)}${ctx.lastMsg.body.length > 80 ? '…' : ''}”` : '', action: 'Read', run: () => P().openChat && P().openChat() });
    }
    if (!a) {
      out.push({ emoji: '📝', kind: 'task', text: 'You haven’t applied yet', action: 'Apply now', run: () => { location.href = '/#apply'; } });
    } else if (p) {
      const seen = seenNews();
      const subs = ctx.submissions;
      const title = (id) => (p.modules.find((m) => m.id === id) || {}).title || 'A module';
      Object.values(subs).filter((sb) => sb.status === 'returned').forEach((sb) => out.push({ emoji: '🔁', kind: 'task', text: `“${title(sb.moduleId)}” was returned with a comment`, sub: sb.feedback.slice(0, 90) + (sb.feedback.length > 90 ? '…' : ''), action: 'Fix it', run: () => P().showModule && P().showModule(sb.moduleId) }));
      Object.values(subs).filter((sb) => sb.status === 'graded' && !seen.has(`s${sb.id}:graded:${sb.reviewedAt}`)).forEach((sb) => out.push({ emoji: sb.score >= 90 ? '🏆' : '🏅', kind: 'news', text: `“${title(sb.moduleId)}” graded ${sb.score}/100`, sub: sb.feedback ? sb.feedback.slice(0, 90) + (sb.feedback.length > 90 ? '…' : '') : 'Nice work!', action: 'See it', run: () => P().showModule && P().showModule(sb.moduleId) }));
      const waiting = Object.values(subs).filter((sb) => sb.status === 'submitted').length;
      if (waiting) out.push({ emoji: '⏳', kind: 'info', text: `${waiting} output${waiting === 1 ? '' : 's'} waiting for review`, sub: 'Cubit will tell you when the team grades it.' });
      const done = new Set(ctx.progress);
      const left = p.modules.filter((m) => !done.has(m.id) && !subs[m.id]);
      if (!left.length && p.modules.every((m) => done.has(m.id))) out.push({ emoji: '🎉', kind: 'done', text: `All ${p.modules.length} modules done. Amazing work!`, sub: 'Show your team what you built at demo day.' });
      else {
        const next = left[0];
        out.push({ emoji: '📚', kind: 'task', text: `Next up: ${next.title}`, sub: `Week ${next.week} · submit: ${next.deliverable}`, action: 'Show me', run: () => P().showModule && P().showModule(next.id) });
        if (next.video) out.push({ emoji: '🎬', kind: 'info', text: 'There’s a video for this module', action: 'Watch', run: () => P().playModule && P().playModule(next.id) });
        if (left.length > 1) out.push({ emoji: '🗂️', kind: 'info', text: `${left.length - 1} more module${left.length - 1 === 1 ? '' : 's'} after that`, sub: `${p.modules.length - left.length} of ${p.modules.length} done so far` });
      }
    } else {
      const s = { pending: ['⏳', 'Your application is in review', 'The team will update you here and by email.'],
        shortlisted: ['⭐', 'You’re on the shortlist!', 'Keep an eye on your messages for next steps.'],
        accepted: ['🚀', 'You’re accepted! Your path is coming', 'Your modules appear here once the team sets your path.'],
        rejected: ['💪', 'Not this cohort, but keep going', 'You can apply again for the next cohort.'] }[a.status];
      if (s) out.push({ emoji: s[0], kind: a.status === 'rejected' ? 'info' : 'status', text: s[1], sub: s[2], ...(a.status === 'rejected' ? { action: 'Apply again', run: () => { location.href = '/#apply'; } } : {}) });
    }
    if (a && a.status === 'accepted') {
      const seen = seenNews();
      ctx.projects.filter((pr) => pr.status === 'active').forEach((pr) => {
        const mates = pr.members.filter((m) => m.studentId !== ctx.studentId).length;
        out.push(seen.has(`p${pr.id}`)
          ? { emoji: '🏢', kind: 'info', text: `Your team: ${pr.name}`, sub: `${mates} teammate${mates === 1 ? '' : 's'}${pr.meetingUrl ? ' · meeting room ready' : ''}`, action: 'Open office', run: () => P().showOffice && P().showOffice() }
          : { emoji: '🏢', kind: 'news', text: `You’re on a project: ${pr.name}!`, sub: `Meet your ${mates} teammate${mates === 1 ? '' : 's'} in your virtual office.`, action: 'Open office', run: () => P().showOffice && P().showOffice() });
      });
    }
    out.push({ emoji: '🙋', kind: 'help', text: 'Stuck or have a question?', action: 'Ask the team', run: () => P().openChat && P().openChat() });
    return out;
  }

  function pickMood() {
    if (ctx.unread) return 'hello';
    const a = ctx.app;
    if (!a) return 'hmm';
    if (a.status === 'rejected') return 'oops';
    if (ctx.path) return ctx.path.modules.every((m) => ctx.progress.includes(m.id)) ? 'hello' : 'build';
    return a.status === 'pending' ? 'hmm' : 'build';
  }

  function headline() {
    const name = ctx.first ? `, ${ctx.first}` : '';
    if (ctx.unread) return [`Psst${name}! 👋`, 'The team sent you something.'];
    const tasks = items.filter((i) => i.kind === 'task').length;
    if (items.some((i) => i.kind === 'news')) return [`Good news${name}! 🎉`, 'Here’s what’s new for you.'];
    if (tasks) return [`Hi${name}! 👋`, 'Here’s what’s next for you.'];
    if (items.some((i) => i.kind === 'done')) return [`Woohoo${name}! 🥳`, 'You’re all caught up.'];
    return [`Hi${name}! 👋`, 'Here’s where things stand.'];
  }

  /* ---------- drawing ---------- */
  function refresh() {
    if (!ctx.ready) return;
    items = build();
    setMood(pickMood());
    const count = ctx.unread + items.filter((i) => i.kind === 'task' || i.kind === 'news').length;
    badge.hidden = !count; badge.textContent = count > 9 ? '9+' : count;
    btn.setAttribute('aria-label', `Cubit, your helper. ${count ? count + ' notification' + (count === 1 ? '' : 's') : 'No new notifications'}. Open.`);
    // the little emoji above Cubit's head cycles through what's waiting
    const emojis = items.filter((i) => i.kind !== 'help').map((i) => i.emoji);
    clearInterval(emojiTimer);
    if (emojis.length && !open) {
      emojiIdx = 0; showEmoji(emojis[0]);
      if (emojis.length > 1) emojiTimer = setInterval(() => { emojiIdx = (emojiIdx + 1) % emojis.length; showEmoji(emojis[emojiIdx]); }, 2600);
    } else emojiEl.classList.remove('on');
    if (open) renderBubble();
    wrap.hidden = ctx.chatOpen;
  }
  function showEmoji(e) {
    emojiEl.textContent = e;
    emojiEl.classList.remove('on'); void emojiEl.offsetWidth; emojiEl.classList.add('on');
  }

  function renderBubble(custom) {
    const [t, s] = custom ? [custom.title, custom.text] : headline();
    $('#buddyTitle').textContent = t; $('#buddyText').textContent = s;
    const list = custom ? custom.items : items;
    $('#buddyList').innerHTML = list.map((i, n) => `<li class="buddy-item k-${i.kind}"><span class="bi-emoji" aria-hidden="true">${i.emoji}</span>
      <span class="bi-body"><span class="bi-text">${esc(i.text)}</span>${i.sub ? `<span class="bi-sub">${esc(i.sub)}</span>` : ''}</span>
      ${i.action ? `<button type="button" class="cubit-action" data-n="${n}">${esc(i.action)}</button>` : ''}</li>`).join('');
    $('#buddyList').querySelectorAll('[data-n]').forEach((b) => b.addEventListener('click', () => { const it = list[Number(b.dataset.n)]; close(); it.run(); }));
  }

  function show(custom) {
    open = true; clearInterval(emojiTimer); emojiEl.classList.remove('on');
    renderBubble(custom);
    if (!custom) pendingSeen = true;
    bubble.hidden = false; btn.setAttribute('aria-expanded', 'true');
    bubble.classList.remove('cubit-pop'); void bubble.offsetWidth; bubble.classList.add('cubit-pop');
  }
  let pendingSeen = false;
  // news counts as seen once the student has had the list open
  function close() { if (pendingSeen) { pendingSeen = false; markNewsSeen(); } open = false; bubble.hidden = true; btn.setAttribute('aria-expanded', 'false'); refresh(); }

  // a quick burst of emoji when something new arrives
  function burst(list) {
    const stage = $('.buddy-stage');
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    list.forEach((e, i) => {
      const s = document.createElement('span'); s.className = 'buddy-burst'; s.textContent = e;
      s.style.setProperty('--dx', `${(i - (list.length - 1) / 2) * 34}px`); s.style.animationDelay = `${i * 70}ms`;
      stage.appendChild(s); setTimeout(() => s.remove(), 1600 + i * 70);
    });
  }

  // On a phone the open list covers the dashboard, so Cubit only waves (emoji burst and badge) instead of
  // opening by itself. The student opens the list with a tap.
  const roomy = () => !matchMedia('(max-width: 700px)').matches;
  function nudge(emoji) { if (roomy()) show(); burst(emoji); }

  btn.addEventListener('click', () => (open ? close() : show()));
  $('.cubit-close').addEventListener('click', close);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && open) { close(); btn.focus(); } });
  document.addEventListener('click', (e) => { if (open && !wrap.contains(e.target)) close(); });

  /* ---------- API for the portal page ---------- */
  window.CubitBuddy = {
    // called after the dashboard renders
    setContext({ first, application, path, progress, submissions, projects, studentId }) {
      const firstTime = !ctx.ready;
      const before = new Set(items.filter((i) => i.kind === 'news' || i.kind === 'task').map((i) => i.text));
      Object.assign(ctx, { ready: true, first: first || '', app: application, path, progress: [...(progress || [])], submissions: submissions || {}, projects: projects || [], studentId: studentId || ctx.studentId });
      refresh();
      // something new arrived since the last update (a grade, a return, a project): pop up
      const fresh = items.filter((i) => (i.kind === 'news' || (i.kind === 'task' && i.emoji === '🔁')) && !before.has(i.text));
      if (!firstTime && fresh.length && !ctx.chatOpen) nudge([...new Set(fresh.map((i) => i.emoji))].concat(['✨']).slice(0, 4));
      if (firstTime && !store.get('greeted')) {
        store.set('greeted', '1');
        setTimeout(() => { if (!open && !ctx.chatOpen) nudge(items.filter((i) => i.kind !== 'help').map((i) => i.emoji).slice(0, 4)); }, 900);
      }
    },
    setProgress(progress) { ctx.progress = [...progress]; const wasDone = items.some((i) => i.kind === 'done'); refresh(); if (!wasDone && items.some((i) => i.kind === 'done')) { show(); burst(['🎉', '🥳', '🏆', '✨']); } },
    setUnread(n, last) { ctx.unread = n; if (last) ctx.lastMsg = last; refresh(); },
    // a new message from the team arrived while the chat was closed
    newMessage(m) {
      ctx.lastMsg = m; refresh();
      if (ctx.chatOpen) return;
      if (!roomy()) { burst(['💬', '📨', '👋']); return; }
      show({ title: 'New message! 💬', text: 'The SandBox team wrote to you:', items: [{ emoji: '📨', kind: 'msg', text: m.body.length > 140 ? m.body.slice(0, 140) + '…' : m.body, sub: 'SandBox team · just now', action: 'Reply', run: () => P().openChat && P().openChat() }] });
      burst(['💬', '📨', '👋']);
    },
    chatOpen(v) { ctx.chatOpen = v; if (v && open) close(); refresh(); },
    hide() { ctx.ready = false; wrap.hidden = true; close(); },
  };
})();
