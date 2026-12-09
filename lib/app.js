// The Express app. Used by local.js for local dev and by api/index.js on Vercel.
const express = require('express');
const crypto = require('node:crypto');
const path = require('node:path');
const { query, one } = require('./db');
const { seedPaths, getPath, getAllPaths, validatePath, savePath, resetPath, PATH_IDS } = require('./pathStore');
const media = require('./media');
const work = require('./work');
const mailer = require('./mailer');
const access = require('./access');
const security = require('./security');
const { audit, scopePaths, currentCohort } = access;

const IS_PROD = process.env.NODE_ENV === 'production' || !!process.env.VERCEL;
const SESSION_DAYS = 7;

const ROLES = ['pm', 'uiux', 'fe', 'be', 'qa', 'devops'];
const LEVELS = ['Beginner', 'Intermediate', 'Experienced'];
const COURSES = ['BS Computer Science', 'BS Information Technology', 'BS Information Systems', 'BS Computer Engineering', 'Multimedia / Digital Arts', 'Other'];
const YEARS = ['1st year', '2nd year', '3rd year', '4th year', '5th year / Graduating'];
const HOURS = ['Under 5 hours', '5–8 hours', '8–12 hours', '12+ hours'];
const STATUSES = ['pending', 'shortlisted', 'accepted', 'rejected'];

// ---------- passwords (scrypt, built into Node) ----------
const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? rej(e) : res(k))));
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt);
  return `scrypt$${salt.toString('hex')}$${key.toString('hex')}`;
}
async function verifyPassword(pw, stored) {
  const [scheme, saltHex, keyHex] = String(stored).split('$');
  if (scheme !== 'scrypt' || !saltHex || !keyHex) return false;
  const key = await scrypt(pw, Buffer.from(saltHex, 'hex'));
  const expected = Buffer.from(keyHex, 'hex');
  return expected.length === key.length && crypto.timingSafeEqual(key, expected);
}
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
// Checked against when an email has no account, so a wrong email takes as long as a wrong password
// and sign-in timing doesn't reveal who has an account.
const DUMMY_HASH = `scrypt$${'0'.repeat(32)}$${'0'.repeat(128)}`;
async function checkPassword(pw, stored) {
  const ok = await verifyPassword(pw, stored || DUMMY_HASH);
  return !!stored && ok;
}
const PW_MAX = 200;

// ---------- first admin account (created once, on first request) ----------
let readyPromise;
async function ensureAdmin() {
  await seedPaths();
  // rows from before cohorts existed join the current cohort
  const cohort = await currentCohort();
  await query('UPDATE applications SET cohort = $1 WHERE cohort IS NULL', [cohort]);
  await query('UPDATE projects SET cohort = $1 WHERE cohort IS NULL', [cohort]);
  const { n } = await one('SELECT COUNT(*)::int AS n FROM admins');
  if (n > 0) return;
  const email = (process.env.ADMIN_EMAIL || 'admin@sandbox.local').trim().toLowerCase();
  let password = process.env.ADMIN_PASSWORD;
  if (!password) {
    if (process.env.VERCEL) throw new Error('ADMIN_PASSWORD is not set. Add ADMIN_EMAIL and ADMIN_PASSWORD in Vercel → Settings → Environment Variables, then redeploy.');
    password = crypto.randomBytes(9).toString('base64url');
    console.log(`\n  Created admin account\n  email:    ${email}\n  password: ${password}   (generated, change it after signing in)\n`);
  } else {
    console.log(`Created admin account for ${email}`);
  }
  await query(`INSERT INTO admins (email, password_hash, role) VALUES ($1, $2, 'owner') ON CONFLICT (email) DO NOTHING`, [email, await hashPassword(password)]);
}
function ready() {
  if (!readyPromise) readyPromise = ensureAdmin().catch((e) => { readyPromise = null; throw e; });
  return readyPromise;
}

// ---------- app ----------
const app = express();
app.disable('x-powered-by');
// Only trust X-Forwarded-For when a proxy we know about sets it (Vercel, or TRUST_PROXY for a self-hosted
// proxy). Otherwise anyone could send a fake X-Forwarded-For and dodge the sign-in rate limits.
app.set('trust proxy', process.env.TRUST_PROXY ? Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY : process.env.VERCEL ? 1 : false);
app.use(security.headers({ prod: IS_PROD }));
app.use('/api', security.sameOrigin);
app.use('/api/admin', express.json({ limit: '300kb' })); // a path with long module instructions can pass 50 kB
app.use(express.json({ limit: '32kb' }));
app.use('/api', (req, res, next) => ready().then(() => next(), next));

// async route helper so errors reach the error handler
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
function setCookie(res, name, token, maxAgeSec) {
  const attrs = [`${name}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict', `Max-Age=${maxAgeSec}`];
  if (IS_PROD) attrs.push('Secure');
  res.append('Set-Cookie', attrs.join('; '));
}
const setSessionCookie = (res, token, maxAgeSec) => setCookie(res, 'sbx_admin', token, maxAgeSec);
const setStudentCookie = (res, token, maxAgeSec) => setCookie(res, 'sbx_student', token, maxAgeSec);
async function startStudentSession(res, studentId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await query('DELETE FROM student_sessions WHERE expires_at < $1', [Date.now()]);
  await query('INSERT INTO student_sessions (token_hash, student_id, expires_at) VALUES ($1,$2,$3)', [sha256(token), studentId, Date.now() + SESSION_DAYS * 864e5]);
  setStudentCookie(res, token, SESSION_DAYS * 86400);
}

async function startAdminSession(res, adminId) {
  const token = crypto.randomBytes(32).toString('base64url');
  await query('DELETE FROM sessions WHERE expires_at < $1', [Date.now()]);
  await query('INSERT INTO sessions (token_hash, admin_id, expires_at) VALUES ($1,$2,$3)', [sha256(token), adminId, Date.now() + SESSION_DAYS * 864e5]);
  setSessionCookie(res, token, SESSION_DAYS * 86400);
}

// Signs the admin in from the session cookie, then checks their role may use this endpoint (see lib/access.js).
const requireAdmin = h(async (req, res, next) => {
  const token = getCookie(req, 'sbx_admin');
  if (!token) return res.status(401).json({ error: 'Sign in to continue.' });
  const row = await one(`SELECT s.admin_id, s.expires_at, a.email, a.name, a.role, a.paths, a.last_seen_at FROM sessions s JOIN admins a ON a.id = s.admin_id WHERE s.token_hash = $1`, [sha256(token)]);
  if (!row || Number(row.expires_at) < Date.now()) {
    if (row) await query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
    return res.status(401).json({ error: 'Your session has ended. Sign in again.' });
  }
  req.admin = { id: row.admin_id, email: row.email, name: row.name || '', role: row.role, paths: row.paths || [] };
  if (!access.can(row.role, access.areaFor(req.method, req.path))) return res.status(403).json({ error: 'Your role doesn’t have access to this. Ask an owner if you need it.' });
  if (!row.last_seen_at || Date.now() - new Date(row.last_seen_at) > 5 * 60 * 1000) await query('UPDATE admins SET last_seen_at = now() WHERE id = $1', [row.admin_id]);
  next();
});

// rate limiter stored in the database, so it works across serverless instances
// `by` picks what to count (default: the caller's IP). Return null to skip counting.
function rateLimit({ name, windowMs, max, message, by }) {
  return h(async (req, res, next) => {
    const who = by ? by(req) : req.ip;
    if (!who) return next();
    const key = `${name}:${who}`;
    const now = Date.now();
    if (Math.random() < 0.01) await query('DELETE FROM rate_limits WHERE reset_at < $1', [now]);
    const row = await one(
      `INSERT INTO rate_limits (key, hits, reset_at) VALUES ($1, 1, $2)
       ON CONFLICT (key) DO UPDATE SET
         hits = CASE WHEN rate_limits.reset_at < $3 THEN 1 ELSE rate_limits.hits + 1 END,
         reset_at = CASE WHEN rate_limits.reset_at < $3 THEN $2 ELSE rate_limits.reset_at END
       RETURNING hits`,
      [key, now + windowMs, now]
    );
    if (row.hits > max) return res.status(429).json({ error: message });
    next();
  });
}

// Sign-in limits per account as well as per IP, so guessing one person's password from many
// addresses is slowed down too.
const emailKey = (req) => (typeof req.body?.email === 'string' && req.body.email.trim() ? sha256(req.body.email.trim().toLowerCase()) : null);
const accountLimit = (name) => rateLimit({ name, windowMs: 15 * 60 * 1000, max: 20, by: emailKey, message: 'Too many sign-in attempts for this account. Wait 15 minutes and try again, or reset your password.' });

// ---------- validation ----------
const { EMAIL_RE } = security;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function validateApplication(body) {
  const errors = {};
  const d = {
    firstName: str(body.firstName, 80),
    lastName: str(body.lastName, 80),
    email: str(body.email, 200).toLowerCase(),
    school: str(body.school, 160),
    course: str(body.course, 80),
    year: str(body.year, 40),
    roles: Array.isArray(body.roles) ? [...new Set(body.roles.filter((r) => ROLES.includes(r)))] : [],
    level: str(body.level, 30),
    skills: Array.isArray(body.skills) ? body.skills.map((s) => str(s, 30)).filter(Boolean).slice(0, 15) : [],
    hours: str(body.hours, 30),
    portfolio: str(body.portfolio, 300),
    motivation: str(body.motivation, 800),
    agree: body.agree === true,
  };
  if (!d.firstName) errors.firstName = 'Enter your first name.';
  if (!d.lastName) errors.lastName = 'Enter your last name.';
  if (!EMAIL_RE.test(d.email)) errors.email = 'Enter a valid email address.';
  if (!d.school) errors.school = 'Enter the name of your school.';
  if (!COURSES.includes(d.course)) errors.course = 'Choose your course.';
  if (!YEARS.includes(d.year)) errors.year = 'Choose your year level.';
  if (d.roles.length < 1 || d.roles.length > 3) errors.roles = 'Pick 1 to 3 roles.';
  if (!LEVELS.includes(d.level)) errors.level = 'Choose your experience level.';
  if (!HOURS.includes(d.hours)) errors.hours = 'Choose your weekly hours.';
  if (d.portfolio) {
    try { const u = new URL(d.portfolio); if (!/^https?:$/.test(u.protocol)) throw 0; }
    catch { errors.portfolio = 'Use a full link that starts with https://'; }
  }
  if (d.motivation.length < 80) errors.motivation = 'Write at least 80 characters about why you want to join.';
  if (!d.agree) errors.agree = 'Please confirm you can attend weekly meetings.';
  return { d, errors };
}

const newRef = () => `SBX-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;

function rowToApp(r) {
  return {
    id: r.id, ref: r.ref, firstName: r.first_name, lastName: r.last_name, email: r.email,
    school: r.school, course: r.course, year: r.year, roles: r.roles, level: r.level,
    skills: r.skills, hours: r.hours, portfolio: r.portfolio, motivation: r.motivation,
    status: r.status, notes: r.notes, assignedPath: r.assigned_path || null, cohort: r.cohort || null,
    hasAccount: r.student_id === undefined ? undefined : r.student_id != null,
    studentId: r.student_id ?? undefined,
    createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString(),
  };
}

// ---------- public API ----------
app.post('/api/applications',
  rateLimit({ name: 'apply', windowMs: 60 * 60 * 1000, max: 10, message: 'Too many applications from this connection. Try again in an hour.' }),
  h(async (req, res) => {
    if (typeof req.body?.website === 'string' && req.body.website) return res.status(201).json({ ref: newRef() }); // honeypot
    const { d, errors } = validateApplication(req.body || {});
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password && (password.length < 8 || password.length > PW_MAX)) errors.password = 'Use at least 8 characters for your password.';
    if (Object.keys(errors).length) return res.status(400).json({ error: 'Some fields need attention.', fields: errors });
    const dup = await one(`SELECT ref FROM applications WHERE email = $1 AND status IN ('pending','shortlisted')`, [d.email]);
    if (dup) return res.status(409).json({ error: `An application with this email is already being reviewed (reference ${dup.ref}).`, fields: { email: 'This email already has an application under review.' } });
    for (let attempt = 0; attempt < 5; attempt++) {
      const ref = newRef();
      const row = await one(
        `INSERT INTO applications (ref, first_name, last_name, email, school, course, year, roles, level, skills, hours, portfolio, motivation, cohort)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11,$12,$13,$14) ON CONFLICT (ref) DO NOTHING RETURNING ref`,
        [ref, d.firstName, d.lastName, d.email, d.school, d.course, d.year, JSON.stringify(d.roles), d.level, JSON.stringify(d.skills), d.hours, d.portfolio, d.motivation, await currentCohort()]
      );
      if (row) {
        let account = false;
        const existing = await one('SELECT id FROM students WHERE email = $1', [d.email]);
        if (existing) account = 'existing';
        else if (password) {
          const st = await one('INSERT INTO students (email, password_hash) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING RETURNING id', [d.email, await hashPassword(password)]);
          if (st) { await startStudentSession(res, st.id); account = 'created'; }
        }
        const mail = await mailer.send(d.email, 'applicationReceived', { firstName: d.firstName, ref: row.ref, portalUrl: `${mailer.baseUrl(req)}/portal` });
        return res.status(201).json({ ref: row.ref, account, emailed: mail.sent });
      }
    }
    throw new Error('Could not generate a unique reference.');
  }));

// ---------- admin auth ----------
app.post('/api/admin/login',
  rateLimit({ name: 'login', windowMs: 15 * 60 * 1000, max: 10, message: 'Too many sign-in attempts. Wait 15 minutes and try again.' }),
  accountLimit('login-acct'),
  h(async (req, res) => {
    const email = str(req.body?.email, 200).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, PW_MAX) : '';
    const admin = await one('SELECT * FROM admins WHERE email = $1', [email]);
    if (!(await checkPassword(password, admin?.password_hash))) {
      // owners can see repeated failures for a real staff account in the activity log
      if (admin) await audit({ admin: null }, 'signin.failed', admin.email, { ip: req.ip || null });
      return res.status(401).json({ error: 'Email or password is incorrect.' });
    }
    await startAdminSession(res, admin.id);
    await audit({ admin }, 'signin', '');
    res.json(meOf(admin));
  }));

app.post('/api/admin/logout', h(async (req, res) => {
  const token = getCookie(req, 'sbx_admin');
  if (token) await query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
}));

const meOf = (a) => ({ email: a.email, name: a.name || '', role: a.role, paths: a.paths || [], areas: access.areasOf(a.role), emailOn: mailer.configured() });
app.get('/api/admin/me', requireAdmin, (req, res) => res.json(meOf(req.admin)));

app.post('/api/admin/password',
  rateLimit({ name: 'apw', windowMs: 15 * 60 * 1000, max: 10, message: 'Too many attempts. Wait 15 minutes and try again.' }),
  requireAdmin, h(async (req, res) => {
  const { current, next } = req.body || {};
  const admin = await one('SELECT * FROM admins WHERE id = $1', [req.admin.id]);
  if (!(await verifyPassword(String(current || '').slice(0, PW_MAX), admin.password_hash))) return res.status(400).json({ error: 'Your current password is incorrect.' });
  if (typeof next !== 'string' || next.length < 10 || next.length > PW_MAX) return res.status(400).json({ error: 'Use 10 to 200 characters for the new password.' });
  await query('UPDATE admins SET password_hash = $1 WHERE id = $2', [await hashPassword(next), admin.id]);
  await query('DELETE FROM sessions WHERE admin_id = $1 AND token_hash <> $2', [admin.id, sha256(getCookie(req, 'sbx_admin'))]);
  await audit(req, 'password.change', admin.email);
  res.json({ ok: true });
}));

// ---------- admin data ----------
function buildFilter(q) {
  const where = [], params = [];
  const p = (v) => { params.push(v); return `$${params.length}`; };
  if (q.status && STATUSES.includes(q.status)) where.push(`status = ${p(q.status)}`);
  if (q.role && ROLES.includes(q.role)) where.push(`roles @> ${p(JSON.stringify([q.role]))}::jsonb`);
  if (q.cohort && typeof q.cohort === 'string') where.push(`cohort = ${p(q.cohort.slice(0, 60))}`);
  if (q.q) {
    const like = p(`%${String(q.q).trim().slice(0, 100).replace(/[%_\\]/g, (c) => '\\' + c)}%`);
    where.push(`(first_name || ' ' || last_name ILIKE ${like} OR email ILIKE ${like} OR school ILIKE ${like} OR ref ILIKE ${like} OR skills::text ILIKE ${like})`);
  }
  return { sql: where.length ? 'WHERE ' + where.join(' AND ') : '', params };
}

app.get('/api/admin/applications', requireAdmin, h(async (req, res) => {
  const { sql, params } = buildFilter(req.query);
  const sort = req.query.sort === 'oldest' ? 'ASC' : 'DESC';
  const rows = await query(`SELECT *, (SELECT s.id FROM students s WHERE s.email = applications.email) AS student_id FROM applications ${sql} ORDER BY created_at ${sort}, id ${sort} LIMIT 1000`, params);
  const stats = { total: 0 };
  for (const s of STATUSES) stats[s] = 0;
  const cohort = typeof req.query.cohort === 'string' && req.query.cohort ? req.query.cohort.slice(0, 60) : null;
  for (const r of await query('SELECT status, COUNT(*)::int AS n FROM applications WHERE ($1::text IS NULL OR cohort = $1) GROUP BY status', [cohort])) { stats[r.status] = r.n; stats.total += r.n; }
  const roleCounts = {};
  for (const r of await query(`SELECT role, COUNT(*)::int AS n FROM applications, jsonb_array_elements_text(roles) AS role WHERE ($1::text IS NULL OR cohort = $1) GROUP BY role`, [cohort])) roleCounts[r.role] = r.n;
  res.json({ applications: rows.map(rowToApp), stats, roleCounts });
}));

app.get('/api/admin/applications.csv', requireAdmin, h(async (req, res) => {
  const { sql, params } = buildFilter(req.query);
  const rows = (await query(`SELECT * FROM applications ${sql} ORDER BY created_at DESC`, params)).map(rowToApp);
  const cols = ['ref', 'cohort', 'status', 'createdAt', 'firstName', 'lastName', 'email', 'school', 'course', 'year', 'roles', 'level', 'skills', 'hours', 'portfolio', 'motivation', 'notes'];
  const cell = (v) => {
    let s = Array.isArray(v) ? v.join('; ') : String(v ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // stop spreadsheet formula injection
    return `"${s.replace(/"/g, '""')}"`;
  };
  const csv = [cols.join(','), ...rows.map((r) => cols.map((c) => cell(r[c])).join(','))].join('\r\n');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="sandbox-applications-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send('﻿' + csv);
}));

const idParam = (req) => (/^\d+$/.test(req.params.id) ? Number(req.params.id) : -1);

app.get('/api/admin/applications/:id', requireAdmin, h(async (req, res) => {
  const r = await one('SELECT *, (SELECT s.id FROM students s WHERE s.email = applications.email) AS student_id FROM applications WHERE id = $1', [idParam(req)]);
  if (!r) return res.status(404).json({ error: 'Application not found.' });
  res.json(rowToApp(r));
}));

app.patch('/api/admin/applications/:id', requireAdmin, h(async (req, res) => {
  const r = await one('SELECT * FROM applications WHERE id = $1', [idParam(req)]);
  if (!r) return res.status(404).json({ error: 'Application not found.' });
  const status = req.body?.status ?? r.status;
  const notes = typeof req.body?.notes === 'string' ? req.body.notes.slice(0, 2000) : r.notes;
  if (!STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status.' });
  let path = r.assigned_path;
  if (req.body && 'assignedPath' in req.body) {
    path = req.body.assignedPath || null;
    if (path !== null && !PATH_IDS.includes(path)) return res.status(400).json({ error: 'Unknown path.' });
  }
  const cohort = typeof req.body?.cohort === 'string' && req.body.cohort.trim() ? req.body.cohort.trim().slice(0, 60) : r.cohort;
  const u = await one(`UPDATE applications SET status = $1, notes = $2, assigned_path = $3, cohort = $4, updated_at = now() WHERE id = $5 RETURNING *, (SELECT s.id FROM students s WHERE s.email = applications.email) AS student_id`, [status, notes, path, cohort, r.id]);
  const changed = {};
  if (status !== r.status) changed.status = [r.status, status];
  if (path !== r.assigned_path) changed.path = [r.assigned_path, path];
  if (cohort !== r.cohort) changed.cohort = [r.cohort, cohort];
  if (notes !== r.notes) changed.notes = true;
  if (Object.keys(changed).length) await audit(req, 'application.update', r.ref, changed);
  // tell the applicant when their status moves (admins can opt out per change with notify: false)
  let emailed = null;
  if (changed.status && req.body?.notify !== false) {
    const p = path ? await getPath(path) : null;
    emailed = (await mailer.send(r.email, 'statusChanged', { firstName: r.first_name, ref: r.ref, status, pathName: p?.name || null, portalUrl: `${mailer.baseUrl(req)}/portal` })).sent;
  }
  res.json({ ...rowToApp(u), emailed });
}));

app.delete('/api/admin/applications/:id', requireAdmin, h(async (req, res) => {
  const r = await one('DELETE FROM applications WHERE id = $1 RETURNING id, ref, email', [idParam(req)]);
  if (!r) return res.status(404).json({ error: 'Application not found.' });
  await audit(req, 'application.delete', r.ref, { email: r.email });
  res.json({ ok: true });
}));

// ---------- student portal ----------
const requireStudent = h(async (req, res, next) => {
  const token = getCookie(req, 'sbx_student');
  if (!token) return res.status(401).json({ error: 'Sign in to see your application.' });
  const row = await one('SELECT s.id, s.email, ss.expires_at FROM student_sessions ss JOIN students s ON s.id = ss.student_id WHERE ss.token_hash = $1', [sha256(token)]);
  if (!row || Number(row.expires_at) < Date.now()) {
    if (row) await query('DELETE FROM student_sessions WHERE token_hash = $1', [sha256(token)]);
    return res.status(401).json({ error: 'Your session has ended. Sign in again.' });
  }
  req.student = { id: row.id, email: row.email };
  next();
});

app.post('/api/student/login',
  rateLimit({ name: 'slogin', windowMs: 15 * 60 * 1000, max: 10, message: 'Too many sign-in attempts. Wait 15 minutes and try again.' }),
  accountLimit('slogin-acct'),
  h(async (req, res) => {
    const email = str(req.body?.email, 200).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password.slice(0, PW_MAX) : '';
    const st = await one('SELECT * FROM students WHERE email = $1', [email]);
    if (!(await checkPassword(password, st?.password_hash))) return res.status(401).json({ error: 'Email or password is incorrect. First time here? Use "Set up my account" with your reference number.' });
    await startStudentSession(res, st.id);
    res.json({ email: st.email });
  }));

// first-time setup for students who applied without a password: prove ownership with email + reference number
app.post('/api/student/claim',
  rateLimit({ name: 'claim', windowMs: 15 * 60 * 1000, max: 10, message: 'Too many attempts. Wait 15 minutes and try again.' }),
  accountLimit('claim-acct'),
  h(async (req, res) => {
    const email = str(req.body?.email, 200).toLowerCase();
    const ref = str(req.body?.ref, 40).toUpperCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (password.length < 8 || password.length > PW_MAX) return res.status(400).json({ error: 'Use 8 to 200 characters for your password.', fields: { password: 'Use 8 to 200 characters.' } });
    const app_ = await one('SELECT id FROM applications WHERE email = $1 AND ref = $2', [email, ref]);
    if (!app_) return res.status(400).json({ error: 'We couldn’t find an application with that email and reference number. Check your confirmation screen or email.' });
    const st = await one('INSERT INTO students (email, password_hash) VALUES ($1,$2) ON CONFLICT (email) DO NOTHING RETURNING id', [email, await hashPassword(password)]);
    if (!st) return res.status(409).json({ error: 'This email already has an account. Sign in with your password instead.' });
    await startStudentSession(res, st.id);
    res.status(201).json({ email });
  }));

app.post('/api/student/logout', h(async (req, res) => {
  const token = getCookie(req, 'sbx_student');
  if (token) await query('DELETE FROM student_sessions WHERE token_hash = $1', [sha256(token)]);
  setStudentCookie(res, '', 0);
  res.json({ ok: true });
}));

app.get('/api/student/me', requireStudent, h(async (req, res) => {
  const rows = await query('SELECT * FROM applications WHERE email = $1 ORDER BY created_at DESC', [req.student.email]);
  const apps = rows.map((r) => { const a = rowToApp(r); delete a.notes; delete a.hasAccount; delete a.studentId; delete a.id; return a; });
  const current = apps[0] || null;
  const path = current && current.status === 'accepted' && current.assignedPath ? await getPath(current.assignedPath) : null;
  const progress = path ? (await query('SELECT module_id FROM module_progress WHERE student_id = $1', [req.student.id])).map((r) => r.module_id) : [];
  const submissions = path ? await work.submissionsFor(req.student.id) : {};
  const projects = current && current.status === 'accepted' ? await work.projectsFor(req.student.id) : [];
  const announcements = path ? await require('./mentor').announcementsFor(path.id) : [];
  const meetings = path ? await require('./mentor').meetingsFor(path.id) : [];
  res.json({ email: req.student.email, studentId: req.student.id, application: current, previous: apps.slice(1).map((a) => ({ ref: a.ref, status: a.status, createdAt: a.createdAt })), path, progress, submissions, projects, announcements, meetings });
}));

app.put('/api/student/modules/:moduleId', requireStudent, h(async (req, res) => {
  const cur = await one(`SELECT assigned_path FROM applications WHERE email = $1 AND status = 'accepted' ORDER BY created_at DESC LIMIT 1`, [req.student.email]);
  const path = cur && (await getPath(cur.assigned_path));
  if (!path || !path.modules.some((m) => m.id === req.params.moduleId)) return res.status(404).json({ error: 'That module isn’t part of your path.' });
  if (req.body?.done) await query('INSERT INTO module_progress (student_id, module_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [req.student.id, req.params.moduleId]);
  else await query('DELETE FROM module_progress WHERE student_id = $1 AND module_id = $2', [req.student.id, req.params.moduleId]);
  res.json({ ok: true });
}));

app.get('/api/paths', h(async (req, res) => res.json((await getAllPaths()).map((p) => ({ id: p.id, name: p.name, code: p.code, accent: p.accent })))));

// ---------- admin: dashboard ----------
app.get('/api/admin/overview', requireAdmin, h(async (req, res) => {
  // optional ?cohort= narrows every application-based number to one intake
  const c = typeof req.query.cohort === 'string' && req.query.cohort ? req.query.cohort.slice(0, 60) : null;
  const statusRows = await query('SELECT status, COUNT(*)::int AS n FROM applications WHERE ($1::text IS NULL OR cohort = $1) GROUP BY status', [c]);
  const byStatus = { pending: 0, shortlisted: 0, accepted: 0, rejected: 0 };
  let total = 0;
  for (const r of statusRows) { byStatus[r.status] = r.n; total += r.n; }
  const days = await query(`SELECT to_char(date_trunc('day', created_at), 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
                            FROM applications WHERE created_at >= now() - interval '14 days' AND ($1::text IS NULL OR cohort = $1) GROUP BY 1 ORDER BY 1`, [c]);
  const demand = await query(`SELECT role, COUNT(*)::int AS n FROM applications, jsonb_array_elements_text(roles) AS role WHERE ($1::text IS NULL OR cohort = $1) GROUP BY role`, [c]);
  const assigned = await query(`SELECT assigned_path AS path, COUNT(*)::int AS n FROM applications WHERE status = 'accepted' AND assigned_path IS NOT NULL AND ($1::text IS NULL OR cohort = $1) GROUP BY 1`, [c]);
  const { n: accounts } = await one(`SELECT COUNT(*)::int AS n FROM students st WHERE $1::text IS NULL OR EXISTS (SELECT 1 FROM applications a WHERE a.email = st.email AND a.cohort = $1)`, [c]);
  const { n: unassigned } = await one(`SELECT COUNT(*)::int AS n FROM applications WHERE status = 'accepted' AND assigned_path IS NULL AND ($1::text IS NULL OR cohort = $1)`, [c]);
  const paths = await getAllPaths();
  const completion = [];
  for (const p of paths) {
    const ids = p.modules.map((m) => m.id);
    const r = await one(`SELECT COUNT(DISTINCT st.id)::int AS students, COUNT(mp.module_id)::int AS done
      FROM applications a JOIN students st ON st.email = a.email
      LEFT JOIN module_progress mp ON mp.student_id = st.id AND mp.module_id = ANY($2::text[])
      WHERE a.status = 'accepted' AND a.assigned_path = $1 AND ($3::text IS NULL OR a.cohort = $3)`, [p.id, ids, c]);
    completion.push({ path: p.id, students: r.students, avg: r.students && ids.length ? Math.round((r.done / (r.students * ids.length)) * 100) : 0 });
  }
  const recent = (await query('SELECT * FROM applications WHERE ($1::text IS NULL OR cohort = $1) ORDER BY created_at DESC LIMIT 5', [c])).map(rowToApp);
  res.json({ total, byStatus, days, demand: Object.fromEntries(demand.map((d) => [d.role, d.n])), assigned: Object.fromEntries(assigned.map((a) => [a.path, a.n])), accounts, unassigned, completion, recent,
    paths: paths.map((p) => ({ id: p.id, name: p.name, code: p.code, accent: p.accent })) });
}));

// ---------- admin: path content (CMS) ----------
async function pathStats(p) {
  const rows = await query(`SELECT mp.module_id, COUNT(*)::int AS n FROM module_progress mp
      JOIN students st ON st.id = mp.student_id JOIN applications a ON a.email = st.email
      WHERE a.status = 'accepted' AND a.assigned_path = $1 GROUP BY mp.module_id`, [p.id]);
  const { n: students } = await one(`SELECT COUNT(*)::int AS n FROM applications WHERE status = 'accepted' AND assigned_path = $1`, [p.id]);
  return { students, doneByModule: Object.fromEntries(rows.map((r) => [r.module_id, r.n])) };
}
// delete video files a save removed, unless another path still uses them
async function dropUnusedVideos(before, after) {
  const keep = new Set((await getAllPaths()).flatMap(media.fileUrls));
  const gone = media.fileUrls(before).filter((u) => !keep.has(u));
  if (gone.length) await media.removeVideos(gone);
  return after;
}
app.get('/api/admin/paths', requireAdmin, h(async (req, res) => {
  const paths = await getAllPaths();
  res.json(await Promise.all(paths.map(async (p) => ({ ...p, stats: await pathStats(p) }))));
}));
app.put('/api/admin/paths/:id', requireAdmin, h(async (req, res) => {
  const existing = await getPath(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Path not found.' });
  const { data, errors } = validatePath(existing.id, req.body || {}, existing);
  if (errors.length) return res.status(400).json({ error: errors[0], errors });
  const saved = await savePath(existing.id, data);
  await dropUnusedVideos(existing, saved);
  await audit(req, 'path.save', existing.id);
  res.json({ ...saved, stats: await pathStats(saved) });
}));
app.post('/api/admin/paths/:id/reset', requireAdmin, h(async (req, res) => {
  const existing = await getPath(req.params.id);
  if (!existing) return res.status(404).json({ error: 'Path not found.' });
  const saved = await resetPath(req.params.id);
  await dropUnusedVideos(existing, saved);
  await audit(req, 'path.reset', existing.id);
  res.json({ ...saved, stats: await pathStats(saved) });
}));

// ---------- admin: module video uploads ----------
app.get('/api/admin/uploads/config', requireAdmin, (req, res) => res.json({ mode: media.uploadMode(), maxMB: media.MAX_MB, types: Object.keys(media.TYPES), fileMaxMB: media.FILE_MAX_MB, fileTypes: Object.keys(media.FILE_TYPES) }));

// Vercel Blob: the browser asks for a short-lived upload token, then sends the file straight to Blob.
app.post('/api/admin/uploads/blob', requireAdmin, h(async (req, res) => {
  if (media.uploadMode() !== 'blob') return res.status(400).json({ error: 'Video storage isn’t connected. Add a Blob store to this Vercel project.' });
  if (req.body?.type !== 'blob.generate-client-token') return res.status(400).json({ error: 'Unsupported upload request.' });
  const pathname = req.body?.payload?.pathname;
  if (typeof pathname !== 'string' || !/^module-(videos|files)\/[\w\-.]{1,120}$/.test(pathname)) return res.status(400).json({ error: 'Rename the file using letters, numbers and dashes, then try again.' });
  const isFile = pathname.startsWith('module-files/');
  const { handleUpload } = require('@vercel/blob/client');
  const out = await handleUpload({
    body: req.body,
    request: req,
    onBeforeGenerateToken: async () => {
      return isFile
        ? { allowedContentTypes: Object.keys(media.FILE_TYPES), maximumSizeInBytes: media.FILE_MAX_BYTES, addRandomSuffix: true }
        : { allowedContentTypes: Object.keys(media.TYPES), maximumSizeInBytes: media.MAX_BYTES, addRandomSuffix: true };
    },
  });
  res.json(out);
}));

// Local dev: the browser sends the raw file body here.
app.post('/api/admin/uploads/local', requireAdmin, h(async (req, res) => {
  if (media.uploadMode() !== 'local') return res.status(400).json({ error: 'Local uploads are only for local development.' });
  try { res.status(201).json(await media.saveLocalUpload(req, req.query.kind === 'file' ? 'file' : 'video')); }
  catch (e) { res.status(e.status || 500).json({ error: e.status ? e.message : 'Upload failed. Try again.' }); }
}));

// ---------- chat between admins and students ----------
const MSG_MAX = 2000;
function rowToMsg(r) {
  return { id: r.id, from: r.sender, body: r.body, createdAt: new Date(r.created_at).toISOString(), readAt: r.read_at ? new Date(r.read_at).toISOString() : null, ...(r.admin_email !== undefined ? { by: r.admin_email } : {}) };
}
const afterParam = (req) => (/^\d+$/.test(String(req.query.after || '')) ? Number(req.query.after) : 0);
const msgBody = (req) => (typeof req.body?.body === 'string' ? req.body.body.replace(/\r\n/g, '\n').trim() : '');

// student side
app.get('/api/student/messages', requireStudent, h(async (req, res) => {
  if (req.query.read === '1') await query(`UPDATE messages SET read_at = now() WHERE student_id = $1 AND sender = 'admin' AND read_at IS NULL`, [req.student.id]);
  const rows = await query('SELECT * FROM messages WHERE student_id = $1 AND id > $2 ORDER BY id LIMIT 500', [req.student.id, afterParam(req)]);
  const { n, seen } = await one(`SELECT COUNT(*) FILTER (WHERE sender = 'admin' AND read_at IS NULL)::int AS n,
      COALESCE(MAX(id) FILTER (WHERE sender = 'student' AND read_at IS NOT NULL), 0) AS seen FROM messages WHERE student_id = $1`, [req.student.id]);
  res.json({ messages: rows.map(rowToMsg), unread: n, seenUpTo: Number(seen) });
}));
app.post('/api/student/messages',
  rateLimit({ name: 'smsg', windowMs: 60 * 1000, max: 20, message: 'You’re sending messages too fast. Wait a minute.' }),
  requireStudent, h(async (req, res) => {
    const body = msgBody(req);
    if (!body) return res.status(400).json({ error: 'Write a message first.' });
    if (body.length > MSG_MAX) return res.status(400).json({ error: `Keep messages under ${MSG_MAX} characters.` });
    const r = await one(`INSERT INTO messages (student_id, sender, body) VALUES ($1, 'student', $2) RETURNING *`, [req.student.id, body]);
    res.status(201).json(rowToMsg(r));
  }));

// admin side. Mentors only see students whose latest application is in one of their paths.
const STUDENT_PATH = `(SELECT ap.assigned_path FROM applications ap WHERE ap.email = s.email ORDER BY ap.created_at DESC LIMIT 1)`;
// SQL condition on students aliased `s`; parameter n is the mentor's path list (or NULL for everyone)
const inScope = (n) => `($${n}::text[] IS NULL OR ${STUDENT_PATH} = ANY($${n}::text[]))`;
async function studentInScope(req, studentId) {
  return one(`SELECT s.id, s.email FROM students s WHERE s.id = $1 AND ${inScope(2)}`, [studentId, scopePaths(req.admin)]);
}
app.get('/api/admin/unread', requireAdmin, h(async (req, res) => {
  const scope = scopePaths(req.admin);
  const { n } = await one(`SELECT COUNT(*)::int AS n FROM messages m JOIN students s ON s.id = m.student_id WHERE m.sender = 'student' AND m.read_at IS NULL AND ${inScope(1)}`, [scope]);
  const { r } = await one(`SELECT COUNT(*)::int AS r FROM submissions WHERE status = 'submitted' AND ($1::text[] IS NULL OR path_id = ANY($1::text[]))`, [scope]);
  res.json({ unread: n, toReview: r });
}));
app.get('/api/admin/conversations', requireAdmin, h(async (req, res) => {
  const rows = await query(`
    SELECT s.id, s.email, a.first_name, a.last_name, a.status, a.assigned_path,
           lm.body AS last_body, lm.sender AS last_sender, lm.created_at AS last_at,
           (SELECT COUNT(*)::int FROM messages m WHERE m.student_id = s.id AND m.sender = 'student' AND m.read_at IS NULL) AS unread
    FROM students s
    LEFT JOIN LATERAL (SELECT * FROM applications ap WHERE ap.email = s.email ORDER BY ap.created_at DESC LIMIT 1) a ON true
    LEFT JOIN LATERAL (SELECT * FROM messages m WHERE m.student_id = s.id ORDER BY m.id DESC LIMIT 1) lm ON true
    WHERE ${inScope(1)}
    ORDER BY lm.id DESC NULLS LAST, s.id DESC LIMIT 1000`, [scopePaths(req.admin)]);
  res.json(rows.map((r) => ({
    studentId: r.id, email: r.email,
    name: r.first_name ? `${r.first_name} ${r.last_name}` : r.email,
    status: r.status || null, path: r.assigned_path || null, unread: r.unread,
    last: r.last_at ? { body: r.last_body.slice(0, 140), from: r.last_sender, createdAt: new Date(r.last_at).toISOString() } : null,
  })));
}));
const studentParam = (req) => (/^\d+$/.test(req.params.studentId) ? Number(req.params.studentId) : -1);
app.get('/api/admin/conversations/:studentId', requireAdmin, h(async (req, res) => {
  const st = await studentInScope(req, studentParam(req));
  if (!st) return res.status(404).json({ error: 'Student not found.' });
  await query(`UPDATE messages SET read_at = now() WHERE student_id = $1 AND sender = 'student' AND read_at IS NULL`, [st.id]);
  const rows = await query(`SELECT m.*, ad.email AS admin_email FROM messages m LEFT JOIN admins ad ON ad.id = m.admin_id
                            WHERE m.student_id = $1 AND m.id > $2 ORDER BY m.id LIMIT 500`, [st.id, afterParam(req)]);
  const a = await one('SELECT * FROM applications WHERE email = $1 ORDER BY created_at DESC LIMIT 1', [st.email]);
  const { seen } = await one(`SELECT COALESCE(MAX(id), 0) AS seen FROM messages WHERE student_id = $1 AND sender = 'admin' AND read_at IS NOT NULL`, [st.id]);
  res.json({
    seenUpTo: Number(seen),
    student: { studentId: st.id, email: st.email, name: a ? `${a.first_name} ${a.last_name}` : st.email, status: a?.status || null, path: a?.assigned_path || null, applicationId: a?.id || null, ref: a?.ref || null },
    messages: rows.map(rowToMsg),
  });
}));
app.post('/api/admin/conversations/:studentId', requireAdmin, h(async (req, res) => {
  const st = await studentInScope(req, studentParam(req));
  if (!st) return res.status(404).json({ error: 'Student not found.' });
  const body = msgBody(req);
  if (!body) return res.status(400).json({ error: 'Write a message first.' });
  if (body.length > MSG_MAX) return res.status(400).json({ error: `Keep messages under ${MSG_MAX} characters.` });
  const r = await one(`INSERT INTO messages (student_id, sender, admin_id, body) VALUES ($1, 'admin', $2, $3) RETURNING *, (SELECT email FROM admins WHERE id = $2) AS admin_email`, [st.id, req.admin.id, body]);
  res.status(201).json(rowToMsg(r));
}));

work.register(app, { h, requireAdmin, requireStudent, audit, scopePaths, currentCohort });
require('./team').register(app, { h, requireAdmin, rateLimit, hashPassword, startStudentSession, startAdminSession });
require('./office').register(app, { h, requireStudent, rateLimit });
const mentor = require('./mentor');
mentor.register(app, { h, requireAdmin, audit, scopePaths, dropUnusedVideos });

// ---------- pages (local dev; on Vercel, static files are served by the CDN) ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.get('/admin', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'admin', 'index.html')));
app.get('/portal', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'portal', 'index.html')));
app.get('/mentor', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'mentor', 'index.html')));
// uploaded files can't run as pages: PDFs, images and videos open inline, everything else downloads
app.use('/uploads', express.static(media.UPLOAD_DIR, { maxAge: '7d', setHeaders: (res, file) => {
  if (!/\.(pdf|png|jpg|mp4|webm|mov|m4v)$/i.test(file)) res.set('Content-Disposition', 'attachment');
  res.set('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
} }));
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));
app.use((err, req, res, next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request body.' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That request is too large.' });
  console.error(err);
  const setup = /DATABASE_URL|ADMIN_PASSWORD|APP_URL is not set/.test(err.message);
  res.status(500).json({ error: setup ? `Server setup is incomplete: ${err.message}` : 'Something went wrong on our side. Try again.' });
});

module.exports = app;
