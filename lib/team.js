// Admin team (roles and invites), password reset for students and admins, the activity log,
// cohort settings and full backups.
const crypto = require('node:crypto');
const { query, one } = require('./db');
const mailer = require('./mailer');
const { ADMIN_ROLES, audit, areasOf, getSetting, setSetting, currentCohort } = require('./access');
const { PATH_IDS } = require('./pathStore');
const { exportAll } = require('./backup');

const RESET_MS = 30 * 60 * 1000;
const INVITE_MS = 7 * 24 * 60 * 60 * 1000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const iso = (d) => (d ? new Date(d).toISOString() : null);

async function createResetLink(req, kind, userId, ttl = RESET_MS) {
  const token = crypto.randomBytes(32).toString('base64url');
  await query('DELETE FROM password_resets WHERE expires_at < $1 OR (kind = $2 AND user_id = $3 AND used_at IS NULL)', [Date.now(), kind, userId]);
  await query('INSERT INTO password_resets (token_hash, kind, user_id, expires_at) VALUES ($1,$2,$3,$4)', [sha256(token), kind, userId, Date.now() + ttl]);
  return `${mailer.baseUrl(req)}/${kind === 'admin' ? 'admin' : 'portal'}#reset=${token}`;
}
// Marks the link used and returns the user id, or null if it is unknown, used or expired.
async function useResetToken(kind, token) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const r = await one(`UPDATE password_resets SET used_at = $3 WHERE token_hash = $1 AND kind = $2 AND used_at IS NULL AND expires_at > $3 RETURNING user_id`, [sha256(token), kind, Date.now()]);
  return r ? r.user_id : null;
}

const rowToAdmin = (r) => ({ id: r.id, email: r.email, name: r.name || '', role: r.role, paths: r.paths || [], createdAt: iso(r.created_at), lastSeenAt: iso(r.last_seen_at), invited: String(r.password_hash || '').startsWith('!') });

function register(app, { h, requireAdmin, rateLimit, hashPassword, startStudentSession, startAdminSession }) {
  const forgotLimit = (name) => rateLimit({ name, windowMs: 15 * 60 * 1000, max: 5, message: 'Too many reset requests. Wait 15 minutes and try again.' });
  const resetLimit = (name) => rateLimit({ name, windowMs: 15 * 60 * 1000, max: 10, message: 'Too many attempts. Wait 15 minutes and try again.' });
  const SENT = { ok: true, message: 'If that email has an account, a reset link is on its way. Check your inbox and spam folder.' };

  /* ---------- students: forgot / reset password ---------- */
  app.post('/api/student/forgot', forgotLimit('sforgot'), h(async (req, res) => {
    const email = str(req.body?.email, 200).toLowerCase();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter the email you applied with.' });
    const st = await one('SELECT id FROM students WHERE email = $1', [email]);
    if (st) {
      await mailer.send(email, 'passwordReset', { url: await createResetLink(req, 'student', st.id) });
    } else {
      const apps = await query('SELECT first_name, ref FROM applications WHERE email = $1 ORDER BY created_at DESC LIMIT 3', [email]);
      if (apps.length) await mailer.send(email, 'noAccountYet', { firstName: apps[0].first_name, refs: apps.map((a) => a.ref), url: `${mailer.baseUrl(req)}/portal#claim` });
    }
    res.json(SENT);
  }));
  app.post('/api/student/reset', resetLimit('sreset'), h(async (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 8 || password.length > 200) return res.status(400).json({ error: 'Use at least 8 characters for your password.', fields: { password: 'Use at least 8 characters.' } });
    const id = await useResetToken('student', req.body?.token);
    if (!id) return res.status(400).json({ error: 'This reset link has expired or was already used. Ask for a new one.' });
    const st = await one('UPDATE students SET password_hash = $1 WHERE id = $2 RETURNING id, email', [await hashPassword(password), id]);
    if (!st) return res.status(400).json({ error: 'This account no longer exists.' });
    await query('DELETE FROM student_sessions WHERE student_id = $1', [id]);
    await startStudentSession(res, id);
    res.json({ email: st.email });
  }));

  /* ---------- admins: forgot / reset password (also finishes an invite) ---------- */
  app.post('/api/admin/forgot', forgotLimit('aforgot'), h(async (req, res) => {
    const email = str(req.body?.email, 200).toLowerCase();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter your admin email.' });
    const a = await one('SELECT id FROM admins WHERE email = $1', [email]);
    if (a) await mailer.send(email, 'passwordReset', { url: await createResetLink(req, 'admin', a.id), admin: true });
    res.json({ ...SENT, emailOn: mailer.configured() });
  }));
  app.post('/api/admin/reset', resetLimit('areset'), h(async (req, res) => {
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 10 || password.length > 200) return res.status(400).json({ error: 'Use at least 10 characters for your password.' });
    const id = await useResetToken('admin', req.body?.token);
    if (!id) return res.status(400).json({ error: 'This link has expired or was already used. Ask an owner for a new one.' });
    const a = await one('UPDATE admins SET password_hash = $1 WHERE id = $2 RETURNING id, email', [await hashPassword(password), id]);
    if (!a) return res.status(400).json({ error: 'This account no longer exists.' });
    await query('DELETE FROM sessions WHERE admin_id = $1', [id]);
    await audit({ admin: a }, 'password.reset', a.email);
    await startAdminSession(res, a.id);
    res.json({ email: a.email });
  }));

  /* ---------- admin: a reset link for a student, for when email is not set up or did not arrive ---------- */
  app.post('/api/admin/students/:id/reset-link', requireAdmin, h(async (req, res) => {
    const st = await one('SELECT id, email FROM students WHERE id = $1', [/^\d+$/.test(req.params.id) ? Number(req.params.id) : -1]);
    if (!st) return res.status(404).json({ error: 'This student has no portal account yet.' });
    const url = await createResetLink(req, 'student', st.id, 24 * 60 * 60 * 1000);
    await audit(req, 'student.reset_link', st.email);
    res.json({ url, expiresInHours: 24 });
  }));

  /* ---------- team (owner only) ---------- */
  const memberId = (req) => (/^\d+$/.test(req.params.id) ? Number(req.params.id) : -1);
  function cleanMember(body, existing) {
    const errors = [];
    const role = body.role ?? existing?.role;
    if (!ADMIN_ROLES.includes(role)) errors.push('Pick a role: owner, officer or mentor.');
    const paths = Array.isArray(body.paths) ? [...new Set(body.paths.filter((p) => PATH_IDS.includes(p)))] : existing?.paths || [];
    if (role === 'mentor' && !paths.length) errors.push('Pick at least one path for a mentor.');
    return { errors, data: { name: 'name' in body ? str(body.name, 80) : existing?.name || '', role, paths: role === 'mentor' ? paths : [] } };
  }
  async function ownersLeft(exceptId) {
    const { n } = await one(`SELECT COUNT(*)::int AS n FROM admins WHERE role = 'owner' AND id <> $1`, [exceptId]);
    return n;
  }

  app.get('/api/admin/team', requireAdmin, h(async (req, res) => {
    res.json({ members: (await query('SELECT * FROM admins ORDER BY id')).map(rowToAdmin), emailOn: mailer.configured() });
  }));
  app.post('/api/admin/team', requireAdmin, h(async (req, res) => {
    const email = str(req.body?.email, 200).toLowerCase();
    if (!EMAIL_RE.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
    const { errors, data } = cleanMember(req.body || {});
    if (errors.length) return res.status(400).json({ error: errors[0] });
    // "!" marks an account that has not chosen a password yet; it can never match a sign-in
    const a = await one(`INSERT INTO admins (email, password_hash, name, role, paths) VALUES ($1,'!invited',$2,$3,$4::jsonb) ON CONFLICT (email) DO NOTHING RETURNING *`,
      [email, data.name, data.role, JSON.stringify(data.paths)]);
    if (!a) return res.status(409).json({ error: 'That email is already on the team.' });
    const url = await createResetLink(req, 'admin', a.id, INVITE_MS);
    const mail = await mailer.send(email, 'adminInvite', { role: data.role, inviter: req.admin.name || req.admin.email, url });
    await audit(req, 'team.invite', email, { role: data.role, paths: data.paths });
    res.status(201).json({ member: rowToAdmin(a), inviteUrl: url, emailed: mail.sent });
  }));
  app.patch('/api/admin/team/:id', requireAdmin, h(async (req, res) => {
    const cur = await one('SELECT * FROM admins WHERE id = $1', [memberId(req)]);
    if (!cur) return res.status(404).json({ error: 'Team member not found.' });
    const { errors, data } = cleanMember(req.body || {}, cur);
    if (errors.length) return res.status(400).json({ error: errors[0] });
    if (cur.role === 'owner' && data.role !== 'owner' && (await ownersLeft(cur.id)) === 0) return res.status(400).json({ error: 'SandBox needs at least one owner. Make someone else an owner first.' });
    const u = await one('UPDATE admins SET name = $2, role = $3, paths = $4::jsonb WHERE id = $1 RETURNING *', [cur.id, data.name, data.role, JSON.stringify(data.paths)]);
    await audit(req, 'team.update', cur.email, { role: data.role, paths: data.paths });
    res.json(rowToAdmin(u));
  }));
  app.delete('/api/admin/team/:id', requireAdmin, h(async (req, res) => {
    const cur = await one('SELECT * FROM admins WHERE id = $1', [memberId(req)]);
    if (!cur) return res.status(404).json({ error: 'Team member not found.' });
    if (cur.id === req.admin.id) return res.status(400).json({ error: 'You can’t remove yourself.' });
    if (cur.role === 'owner' && (await ownersLeft(cur.id)) === 0) return res.status(400).json({ error: 'SandBox needs at least one owner.' });
    await query('DELETE FROM admins WHERE id = $1', [cur.id]);
    await audit(req, 'team.remove', cur.email);
    res.json({ ok: true });
  }));
  app.post('/api/admin/team/:id/reset-link', requireAdmin, h(async (req, res) => {
    const cur = await one('SELECT * FROM admins WHERE id = $1', [memberId(req)]);
    if (!cur) return res.status(404).json({ error: 'Team member not found.' });
    const url = await createResetLink(req, 'admin', cur.id, 24 * 60 * 60 * 1000);
    await audit(req, 'team.reset_link', cur.email);
    res.json({ url, expiresInHours: 24 });
  }));

  /* ---------- activity log ---------- */
  app.get('/api/admin/audit', requireAdmin, h(async (req, res) => {
    const before = /^\d+$/.test(String(req.query.before || '')) ? Number(req.query.before) : null;
    const rows = await query(`SELECT * FROM audit_log ${before ? 'WHERE id < $1' : ''} ORDER BY id DESC LIMIT 100`, before ? [before] : []);
    const emails = await query(`SELECT status, COUNT(*)::int AS n FROM email_log WHERE created_at > now() - interval '7 days' GROUP BY status`);
    res.json({
      entries: rows.map((r) => ({ id: r.id, actor: r.actor, action: r.action, target: r.target, detail: r.detail, createdAt: iso(r.created_at) })),
      email: { on: mailer.configured(), last7Days: Object.fromEntries(emails.map((e) => [e.status, e.n])) },
    });
  }));

  /* ---------- cohorts ---------- */
  app.get('/api/admin/settings', requireAdmin, h(async (req, res) => {
    const current = await currentCohort();
    const rows = await query(`SELECT cohort AS name, COUNT(*)::int AS applicants, COUNT(*) FILTER (WHERE status = 'accepted')::int AS accepted FROM applications GROUP BY cohort`);
    const projects = await query('SELECT cohort AS name, COUNT(*)::int AS n FROM projects GROUP BY cohort');
    const names = [...new Set([current, ...(await getSetting('cohorts', [])), ...rows.map((r) => r.name).filter(Boolean)])];
    res.json({
      currentCohort: current,
      cohorts: names.map((name) => {
        const r = rows.find((x) => x.name === name) || {};
        return { name, applicants: r.applicants || 0, accepted: r.accepted || 0, projects: projects.find((p) => p.name === name)?.n || 0, current: name === current };
      }),
      emailOn: mailer.configured(),
    });
  }));
  app.put('/api/admin/settings', requireAdmin, h(async (req, res) => {
    const name = str(req.body?.currentCohort, 60);
    if (!name) return res.status(400).json({ error: 'Name the cohort, for example "2026–27 Batch 1".' });
    const list = await getSetting('cohorts', []);
    if (!list.includes(name)) await setSetting('cohorts', [...list, name]);
    await setSetting('current_cohort', name);
    await audit(req, 'cohort.current', name);
    res.json({ currentCohort: name });
  }));

  /* ---------- backup ---------- */
  app.get('/api/admin/export', requireAdmin, h(async (req, res) => {
    const backup = await exportAll();
    await audit(req, 'backup.download', '', backup.counts);
    res.set('Content-Type', 'application/json; charset=utf-8');
    res.set('Content-Disposition', `attachment; filename="sandbox-backup-${backup.exportedAt.slice(0, 10)}.json"`);
    res.set('Cache-Control', 'no-store');
    res.send(JSON.stringify(backup));
  }));
}

module.exports = { register, rowToAdmin, areasOf };
