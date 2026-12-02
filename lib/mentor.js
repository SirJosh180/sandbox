// Mentor portal (/mentor). Mentors sign in with their admin account; everything here is limited to
// the paths they mentor (owners and officers see every path). Reviews and messages reuse the
// existing /api/admin/submissions and /api/admin/conversations endpoints.
const { query, one } = require('./db');
const { getAllPaths, getPath, validatePath, savePath } = require('./pathStore');
const { nameOf } = require('./work');

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const iso = (d) => (d ? new Date(d).toISOString() : null);
const idOf = (v) => (/^\d+$/.test(String(v)) ? Number(v) : -1);
const QUIET_DAYS = 10; // no module, submission or message from the student for this long = needs a nudge

function rowToAnnouncement(r) {
  return { id: r.id, pathId: r.path_id, title: r.title, body: r.body, eventAt: iso(r.event_at), link: r.link, createdAt: iso(r.created_at), by: r.by_name || r.by_email || 'SandBox team', adminId: r.admin_id };
}
const ANN_SELECT = `SELECT an.*, ad.name AS by_name, ad.email AS by_email FROM announcements an LEFT JOIN admins ad ON ad.id = an.admin_id`;

// Announcements a student sees: their path's, newest first, plus sessions that have not happened yet.
async function announcementsFor(pathId) {
  if (!pathId) return [];
  const rows = await query(`${ANN_SELECT} WHERE an.path_id = $1 AND (an.event_at IS NULL OR an.event_at > now() - interval '1 day' OR an.created_at > now() - interval '30 days')
    ORDER BY an.created_at DESC LIMIT 10`, [pathId]);
  return rows.map((r) => { const a = rowToAnnouncement(r); delete a.adminId; return a; });
}

// ---------- schedule ----------
const DAY = 864e5;
function rowToMeeting(r) {
  return { id: r.id, pathId: r.path_id, title: r.title, notes: r.notes, startsAt: iso(r.starts_at), durationMin: r.duration_min, link: r.link,
    repeat: r.repeat, repeatUntil: iso(r.repeat_until), by: r.by_name || r.by_email || 'SandBox team', adminId: r.admin_id };
}
const MEET_SELECT = `SELECT mt.*, ad.name AS by_name, ad.email AS by_email FROM meetings mt LEFT JOIN admins ad ON ad.id = mt.admin_id`;
// Expand meetings into dated sessions between from and to (weekly ones repeat until repeat_until).
function occurrences(meetings, from, to, limit = 50) {
  const out = [];
  for (const m of meetings) {
    const start = new Date(m.startsAt).getTime();
    const len = m.durationMin * 60e3;
    const until = m.repeat === 'weekly' ? Math.min(to, m.repeatUntil ? new Date(m.repeatUntil).getTime() + DAY : to) : start;
    const step = 7 * DAY;
    let t = start;
    if (m.repeat === 'weekly' && t + len < from) t += Math.ceil((from - len - t) / step) * step;
    for (; t <= until && t <= to; t += step) {
      if (t + len >= from) out.push({ ...m, meetingId: m.id, startsAt: new Date(t).toISOString(), endsAt: new Date(t + len).toISOString() });
      if (m.repeat !== 'weekly') break;
    }
  }
  return out.sort((a, b) => new Date(a.startsAt) - new Date(b.startsAt)).slice(0, limit);
}
// Upcoming sessions a student sees for their path (next 60 days, including one happening now).
async function meetingsFor(pathId) {
  if (!pathId) return [];
  const rows = (await query(`${MEET_SELECT} WHERE mt.path_id = $1 AND (mt.starts_at > now() - interval '1 day' OR (mt.repeat = 'weekly' AND (mt.repeat_until IS NULL OR mt.repeat_until > now() - interval '1 day')))`, [pathId])).map(rowToMeeting);
  return occurrences(rows, Date.now(), Date.now() + 60 * DAY, 8).map((o) => { delete o.adminId; return o; });
}

function register(app, { h, requireAdmin, audit, scopePaths, dropUnusedVideos }) {
  const pathsInScope = async (req) => {
    const scope = scopePaths(req.admin);
    return (await getAllPaths()).filter((p) => !scope || scope.includes(p.id));
  };

  // Accepted students in the admin's paths, with progress and the signals a mentor acts on.
  async function studentsFor(paths) {
    if (!paths.length) return [];
    const ids = paths.map((p) => p.id);
    const rows = await query(`
      SELECT st.id, st.email, a.first_name, a.last_name, a.assigned_path, a.cohort,
        (SELECT json_agg(mp.module_id) FROM module_progress mp WHERE mp.student_id = st.id) AS done,
        (SELECT COUNT(*)::int FROM submissions s WHERE s.student_id = st.id AND s.status = 'submitted') AS to_review,
        (SELECT COUNT(*)::int FROM submissions s WHERE s.student_id = st.id AND s.status = 'returned') AS returned,
        (SELECT ROUND(AVG(score))::int FROM submissions s WHERE s.student_id = st.id AND s.status = 'graded') AS avg_score,
        (SELECT COUNT(*)::int FROM messages m WHERE m.student_id = st.id AND m.sender = 'student' AND m.read_at IS NULL) AS unread,
        GREATEST(
          (SELECT MAX(done_at) FROM module_progress mp WHERE mp.student_id = st.id),
          (SELECT MAX(submitted_at) FROM submissions s WHERE s.student_id = st.id),
          (SELECT MAX(created_at) FROM messages m WHERE m.student_id = st.id AND m.sender = 'student'),
          (SELECT updated_at FROM office_presence op WHERE op.student_id = st.id)
        ) AS last_active,
        st.created_at AS joined_at
      FROM students st
      JOIN LATERAL (SELECT first_name, last_name, assigned_path, status, cohort FROM applications ap WHERE ap.email = st.email ORDER BY ap.created_at DESC LIMIT 1) a ON true
      WHERE a.status = 'accepted' AND a.assigned_path = ANY($1::text[])
      ORDER BY a.first_name, a.last_name`, [ids]);
    const byId = Object.fromEntries(paths.map((p) => [p.id, p]));
    const quietBefore = Date.now() - QUIET_DAYS * 864e5;
    return rows.map((r) => {
      const p = byId[r.assigned_path];
      const done = (typeof r.done === 'string' ? JSON.parse(r.done) : r.done || []).filter((id) => p.modules.some((m) => m.id === id));
      const total = p.modules.length;
      const lastActive = r.last_active || r.joined_at;
      const quiet = !lastActive || new Date(lastActive).getTime() < quietBefore;
      // the module they should be on next
      const next = p.modules.find((m) => !done.includes(m.id)) || null;
      return {
        studentId: r.id, name: nameOf(r), email: r.email, path: p.id, cohort: r.cohort || null,
        done: done.length, total, pct: total ? Math.round((done.length / total) * 100) : 0,
        next: next ? { id: next.id, week: next.week, title: next.title } : null,
        toReview: r.to_review, returned: r.returned, avgScore: r.avg_score, unread: r.unread,
        lastActiveAt: iso(lastActive), quiet,
      };
    });
  }

  app.get('/api/admin/mentor/home', requireAdmin, h(async (req, res) => {
    const paths = await pathsInScope(req);
    const students = await studentsFor(paths);
    const ids = paths.map((p) => p.id);
    const anns = ids.length ? (await query(`${ANN_SELECT} WHERE an.path_id = ANY($1::text[]) ORDER BY an.created_at DESC LIMIT 50`, [ids])).map(rowToAnnouncement) : [];
    const { n: toReview } = await one(`SELECT COUNT(*)::int AS n FROM submissions WHERE status = 'submitted' AND path_id = ANY($1::text[])`, [ids]);
    const { n: gradedWeek } = await one(`SELECT COUNT(*)::int AS n FROM submissions WHERE status IN ('graded','returned') AND reviewed_at > now() - interval '7 days' AND path_id = ANY($1::text[])`, [ids]);
    // projects that have at least one of these students, so the mentor knows which team each is on
    const projects = students.length ? await query(`SELECT p.id, p.name, p.client, p.status, p.meeting_url, p.repo_url,
        json_agg(json_build_object('studentId', pm.student_id, 'role', pm.role, 'isLead', pm.is_lead)) AS members
      FROM projects p JOIN project_members pm ON pm.project_id = p.id
      WHERE p.status = 'active' AND pm.student_id = ANY($1::int[]) GROUP BY p.id ORDER BY p.name`, [students.map((s) => s.studentId)]) : [];
    const meets = ids.length ? (await query(`${MEET_SELECT} WHERE mt.path_id = ANY($1::text[])`, [ids])).map(rowToMeeting) : [];
    const sessions = occurrences(meets, Date.now() - 3600e3, Date.now() + 30 * DAY, 8);
    res.json({
      sessions,
      me: { id: req.admin.id, name: req.admin.name, email: req.admin.email, role: req.admin.role },
      paths: paths.map((p) => ({ id: p.id, name: p.name, code: p.code, accent: p.accent, accentInk: p.accentInk,
        modules: p.modules.map((m) => ({ id: m.id, week: m.week, title: m.title, deliverable: m.deliverable })) })),
      students,
      counts: { students: students.length, toReview, unread: students.reduce((n, s) => n + s.unread, 0), quiet: students.filter((s) => s.quiet).length, reviewedThisWeek: gradedWeek },
      announcements: anns,
      projects: projects.map((p) => ({ id: p.id, name: p.name, client: p.client, meetingUrl: p.meeting_url, repoUrl: p.repo_url,
        members: typeof p.members === 'string' ? JSON.parse(p.members) : p.members })),
      quietDays: QUIET_DAYS,
    });
  }));

  // One student: profile, module-by-module progress with their submissions, team, and mentor notes.
  async function studentInScope(req) {
    const scope = scopePaths(req.admin);
    const r = await one(`SELECT a.*, st.id AS student_id FROM students st
      JOIN LATERAL (SELECT * FROM applications ap WHERE ap.email = st.email ORDER BY ap.created_at DESC LIMIT 1) a ON true
      WHERE st.id = $1 AND a.status = 'accepted' AND a.assigned_path IS NOT NULL AND ($2::text[] IS NULL OR a.assigned_path = ANY($2::text[]))`, [idOf(req.params.id), scope]);
    return r;
  }
  app.get('/api/admin/mentor/students/:id', requireAdmin, h(async (req, res) => {
    const r = await studentInScope(req);
    if (!r) return res.status(404).json({ error: 'Student not found in your paths.' });
    const sid = idOf(req.params.id);
    const path = (await getAllPaths()).find((p) => p.id === r.assigned_path);
    const done = Object.fromEntries((await query('SELECT module_id, done_at FROM module_progress WHERE student_id = $1', [sid])).map((x) => [x.module_id, iso(x.done_at)]));
    const subs = Object.fromEntries((await query(`SELECT s.*, ad.name AS reviewer_name, ad.email AS reviewer_email FROM submissions s LEFT JOIN admins ad ON ad.id = s.reviewer_id WHERE s.student_id = $1`, [sid]))
      .map((s) => [s.module_id, { id: s.id, status: s.status, link: s.link, note: s.note, score: s.score, feedback: s.feedback, attempt: s.attempt, submittedAt: iso(s.submitted_at), reviewedAt: iso(s.reviewed_at), reviewer: s.reviewer_name || s.reviewer_email || null }]));
    const notes = await query(`SELECT n.*, ad.name AS by_name, ad.email AS by_email FROM mentor_notes n LEFT JOIN admins ad ON ad.id = n.admin_id WHERE n.student_id = $1 ORDER BY n.id DESC LIMIT 100`, [sid]);
    const projects = await query(`SELECT p.id, p.name, p.client, p.status, pm.role, pm.is_lead FROM project_members pm JOIN projects p ON p.id = pm.project_id WHERE pm.student_id = $1 ORDER BY p.status, p.name`, [sid]);
    res.json({
      student: { studentId: sid, name: `${r.first_name} ${r.last_name}`, email: r.email, ref: r.ref, school: r.school, course: r.course, year: r.year, level: r.level,
        roles: r.roles, skills: r.skills, hours: r.hours, portfolio: r.portfolio, motivation: r.motivation, cohort: r.cohort, path: r.assigned_path, acceptedAt: iso(r.updated_at) },
      path: { id: path.id, name: path.name, code: path.code, accent: path.accent, accentInk: path.accentInk },
      modules: path.modules.map((m) => ({ id: m.id, week: m.week, title: m.title, deliverable: m.deliverable, doneAt: done[m.id] || null, submission: subs[m.id] || null })),
      projects: projects.map((p) => ({ id: p.id, name: p.name, client: p.client, status: p.status, role: p.role, isLead: p.is_lead })),
      notes: notes.map((n) => ({ id: n.id, body: n.body, createdAt: iso(n.created_at), by: n.by_name || n.by_email || 'Former team member', mine: n.admin_id === req.admin.id })),
    });
  }));

  // Private notes about a student (1:1 check-ins, concerns). Seen by staff only, never by the student.
  app.post('/api/admin/mentor/students/:id/notes', requireAdmin, h(async (req, res) => {
    const r = await studentInScope(req);
    if (!r) return res.status(404).json({ error: 'Student not found in your paths.' });
    const body = str(req.body?.body, 2000);
    if (!body) return res.status(400).json({ error: 'Write the note first.' });
    const n = await one('INSERT INTO mentor_notes (student_id, admin_id, body) VALUES ($1,$2,$3) RETURNING *', [idOf(req.params.id), req.admin.id, body]);
    res.status(201).json({ id: n.id, body: n.body, createdAt: iso(n.created_at), by: req.admin.name || req.admin.email, mine: true });
  }));
  app.delete('/api/admin/mentor/notes/:id', requireAdmin, h(async (req, res) => {
    const r = await one(`DELETE FROM mentor_notes WHERE id = $1 AND (admin_id = $2 OR $3) RETURNING id`, [idOf(req.params.id), req.admin.id, req.admin.role === 'owner']);
    if (!r) return res.status(404).json({ error: 'You can only delete your own notes.' });
    res.json({ ok: true });
  }));

  // ---------- modules and activities for a mentored path ----------
  const inScope = (req, pathId) => { const scope = scopePaths(req.admin); return !scope || scope.includes(pathId); };
  async function moduleStats(p) {
    const ids = p.modules.map((m) => m.id);
    const done = await query(`SELECT mp.module_id, COUNT(*)::int AS n FROM module_progress mp JOIN students st ON st.id = mp.student_id
      JOIN LATERAL (SELECT assigned_path, status FROM applications ap WHERE ap.email = st.email ORDER BY ap.created_at DESC LIMIT 1) a ON true
      WHERE a.status = 'accepted' AND a.assigned_path = $1 AND mp.module_id = ANY($2::text[]) GROUP BY mp.module_id`, [p.id, ids]);
    const subs = await query(`SELECT module_id, COUNT(*)::int AS n FROM submissions WHERE path_id = $1 GROUP BY module_id`, [p.id]);
    return { done: Object.fromEntries(done.map((r) => [r.module_id, r.n])), submissions: Object.fromEntries(subs.map((r) => [r.module_id, r.n])) };
  }
  app.get('/api/admin/mentor/paths/:id', requireAdmin, h(async (req, res) => {
    const p = await getPath(req.params.id);
    if (!p || !inScope(req, p.id)) return res.status(404).json({ error: 'Path not found in the paths you mentor.' });
    res.json({ id: p.id, name: p.name, code: p.code, accent: p.accent, accentInk: p.accentInk, modules: p.modules, updatedAt: p.updatedAt, stats: await moduleStats(p) });
  }));
  // Replaces the path's module list only; the path's name, mission, toolkit and panel stay with owners and officers.
  app.put('/api/admin/mentor/paths/:id/modules', requireAdmin, h(async (req, res) => {
    const existing = await getPath(req.params.id);
    if (!existing || !inScope(req, existing.id)) return res.status(404).json({ error: 'Path not found in the paths you mentor.' });
    if (req.body?.updatedAt && existing.updatedAt && req.body.updatedAt !== existing.updatedAt) {
      return res.status(409).json({ error: 'Someone else changed this path’s modules since you opened it. Reload to see their changes, then make yours again.' });
    }
    const { data, errors } = validatePath(existing.id, { ...existing, modules: req.body?.modules }, existing);
    if (errors.length) return res.status(400).json({ error: errors[0], errors });
    const saved = await savePath(existing.id, data);
    await dropUnusedVideos(existing, saved);
    const before = new Set(existing.modules.map((m) => m.id)), after = new Set(saved.modules.map((m) => m.id));
    await audit(req, 'path.modules', existing.id, { added: [...after].filter((x) => !before.has(x)).length, removed: [...before].filter((x) => !after.has(x)).length, total: saved.modules.length });
    res.json({ id: saved.id, modules: saved.modules, updatedAt: saved.updatedAt, stats: await moduleStats(saved) });
  }));

  // ---------- schedule ----------
  function cleanMeeting(body) {
    const title = str(body.title, 120);
    if (!title) return { error: 'Give the meeting a title.' };
    const start = new Date(body.startsAt);
    if (!body.startsAt || Number.isNaN(start.getTime())) return { error: 'Pick the date and time of the meeting.' };
    const duration = Math.max(5, Math.min(600, parseInt(body.durationMin, 10) || 60));
    let link = str(body.link, 500);
    if (link) { try { const u = new URL(link); if (!/^https?:$/.test(u.protocol)) throw 0; link = u.toString(); } catch { return { error: 'Use a full meeting link that starts with https://' }; } }
    const repeat = body.repeat === 'weekly' ? 'weekly' : 'none';
    let until = null;
    if (repeat === 'weekly' && body.repeatUntil) {
      const u = new Date(body.repeatUntil);
      if (Number.isNaN(u.getTime()) || u < start) return { error: 'The last week has to be after the first meeting.' };
      until = u.toISOString();
    }
    return { data: { title, notes: str(body.notes, 1500), startsAt: start.toISOString(), duration, link, repeat, until } };
  }
  app.get('/api/admin/mentor/meetings', requireAdmin, h(async (req, res) => {
    const ids = (await pathsInScope(req)).map((p) => p.id);
    const rows = (await query(`${MEET_SELECT} WHERE mt.path_id = ANY($1::text[]) ORDER BY mt.starts_at`, [ids])).map(rowToMeeting);
    const from = Date.now() - 2 * 3600e3;
    res.json({ meetings: rows, upcoming: occurrences(rows, from, from + 60 * DAY, 60) });
  }));
  app.post('/api/admin/mentor/meetings', requireAdmin, h(async (req, res) => {
    const pathId = str(req.body?.pathId, 20);
    if (!(await getPath(pathId)) || !inScope(req, pathId)) return res.status(400).json({ error: 'Pick one of the paths you mentor.' });
    const { data, error } = cleanMeeting(req.body || {});
    if (error) return res.status(400).json({ error });
    const r = await one(`INSERT INTO meetings (path_id, admin_id, title, notes, starts_at, duration_min, link, repeat, repeat_until) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [pathId, req.admin.id, data.title, data.notes, data.startsAt, data.duration, data.link, data.repeat, data.until]);
    await audit(req, 'meeting.create', data.title, { path: pathId });
    res.status(201).json(rowToMeeting(await one(`${MEET_SELECT} WHERE mt.id = $1`, [r.id])));
  }));
  async function ownMeeting(req, res) {
    const m = await one('SELECT * FROM meetings WHERE id = $1', [idOf(req.params.id)]);
    if (!m || !inScope(req, m.path_id)) { res.status(404).json({ error: 'Meeting not found.' }); return null; }
    if (req.admin.role === 'mentor' && m.admin_id !== req.admin.id) { res.status(403).json({ error: 'Only the mentor who scheduled it, an officer or an owner can change this.' }); return null; }
    return m;
  }
  app.put('/api/admin/mentor/meetings/:id', requireAdmin, h(async (req, res) => {
    const m = await ownMeeting(req, res); if (!m) return;
    const pathId = str(req.body?.pathId, 20) || m.path_id;
    if (!(await getPath(pathId)) || !inScope(req, pathId)) return res.status(400).json({ error: 'Pick one of the paths you mentor.' });
    const { data, error } = cleanMeeting(req.body || {});
    if (error) return res.status(400).json({ error });
    await query(`UPDATE meetings SET path_id=$2, title=$3, notes=$4, starts_at=$5, duration_min=$6, link=$7, repeat=$8, repeat_until=$9 WHERE id=$1`,
      [m.id, pathId, data.title, data.notes, data.startsAt, data.duration, data.link, data.repeat, data.until]);
    await audit(req, 'meeting.update', data.title, { path: pathId });
    res.json(rowToMeeting(await one(`${MEET_SELECT} WHERE mt.id = $1`, [m.id])));
  }));
  app.delete('/api/admin/mentor/meetings/:id', requireAdmin, h(async (req, res) => {
    const m = await ownMeeting(req, res); if (!m) return;
    await query('DELETE FROM meetings WHERE id = $1', [m.id]);
    await audit(req, 'meeting.delete', m.title, { path: m.path_id });
    res.json({ ok: true });
  }));

  // Announcements and sessions for a path's students.
  app.post('/api/admin/mentor/announcements', requireAdmin, h(async (req, res) => {
    const scope = scopePaths(req.admin);
    const pathId = str(req.body?.pathId, 20);
    const paths = await getAllPaths();
    if (!paths.some((p) => p.id === pathId) || (scope && !scope.includes(pathId))) return res.status(400).json({ error: 'Pick one of the paths you mentor.' });
    const title = str(req.body?.title, 120);
    if (!title) return res.status(400).json({ error: 'Give the announcement a title.' });
    const body = str(req.body?.body, 2000);
    let eventAt = null;
    if (req.body?.eventAt) {
      const d = new Date(req.body.eventAt);
      if (Number.isNaN(d.getTime())) return res.status(400).json({ error: 'That session time isn’t a valid date.' });
      eventAt = d.toISOString();
    }
    let link = str(req.body?.link, 500);
    if (link) {
      try { const u = new URL(link); if (!/^https?:$/.test(u.protocol)) throw 0; link = u.toString(); }
      catch { return res.status(400).json({ error: 'Use a full link that starts with https://' }); }
    }
    const a = await one('INSERT INTO announcements (path_id, admin_id, title, body, event_at, link) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id', [pathId, req.admin.id, title, body, eventAt, link]);
    await audit(req, 'announcement.create', title, { path: pathId });
    res.status(201).json(rowToAnnouncement(await one(`${ANN_SELECT} WHERE an.id = $1`, [a.id])));
  }));
  app.delete('/api/admin/mentor/announcements/:id', requireAdmin, h(async (req, res) => {
    const scope = scopePaths(req.admin);
    const a = await one('SELECT * FROM announcements WHERE id = $1', [idOf(req.params.id)]);
    if (!a || (scope && !scope.includes(a.path_id))) return res.status(404).json({ error: 'Announcement not found.' });
    if (req.admin.role === 'mentor' && a.admin_id !== req.admin.id) return res.status(403).json({ error: 'Only the mentor who posted it, an officer or an owner can remove this.' });
    await query('DELETE FROM announcements WHERE id = $1', [a.id]);
    await audit(req, 'announcement.delete', a.title, { path: a.path_id });
    res.json({ ok: true });
  }));
}

module.exports = { register, announcementsFor, meetingsFor, occurrences };
