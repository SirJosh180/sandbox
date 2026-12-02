// Mentor portal (/mentor). Mentors sign in with their admin account; everything here is limited to
// the paths they mentor (owners and officers see every path). Reviews and messages reuse the
// existing /api/admin/submissions and /api/admin/conversations endpoints.
const { query, one } = require('./db');
const { getAllPaths } = require('./pathStore');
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

function register(app, { h, requireAdmin, audit, scopePaths }) {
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
    res.json({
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

module.exports = { register, announcementsFor };
