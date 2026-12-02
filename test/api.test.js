// End-to-end API tests against a fresh embedded database. Run with `npm test`.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-test-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = DB_DIR;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
process.env.APP_URL = 'https://sandbox.test';
delete process.env.DATABASE_URL; delete process.env.POSTGRES_URL; delete process.env.RESEND_API_KEY;

const app = require('../lib/app');
const { outbox } = require('../lib/mailer');
const backup = require('../lib/backup');

let server, base;
before(async () => {
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(DB_DIR, { recursive: true, force: true }); });

// a tiny client that keeps its own cookies; each one looks like a different visitor to the rate limiter
let ip = 0;
function client() {
  const jar = {};
  const addr = `10.0.${Math.floor(++ip / 250)}.${ip % 250}`;
  return async function call(method, url, body) {
    const res = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': addr, Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv.indexOf('='); jar[kv.slice(0, i)] = kv.slice(i + 1); }
    const text = await res.text();
    let json; try { json = JSON.parse(text); } catch { json = text; }
    return { status: res.status, body: json };
  };
}
const lastMail = (to, template) => [...outbox].reverse().find((m) => m.to === to && (!template || m.template === template));
const tokenFrom = (mail) => mail.text.match(/#reset=([\w-]+)/)[1];

let n = 0;
function application(extra = {}) {
  n++;
  return { firstName: 'Ana', lastName: `Tester${n}`, email: `ana${n}@school.test`, school: 'Test U', course: 'BS Information Technology', year: '2nd year',
    roles: ['fe', 'uiux'], level: 'Beginner', skills: ['HTML'], hours: '5–8 hours', portfolio: '', agree: true,
    motivation: 'I want to practice building real products with a team and learn how an IT organization actually works day to day.', ...extra };
}

const owner = client();
test('owner signs in and is an owner', async () => {
  const r = await owner('POST', '/api/admin/login', { email: 'owner@test.local', password: 'owner-password-123' });
  assert.equal(r.status, 200);
  assert.equal(r.body.role, 'owner');
  assert.ok(r.body.areas.includes('team'));
});

test('applying saves the application in the current cohort and emails a confirmation', async () => {
  const a = application({ password: 'student-pass-1' });
  const r = await client()('POST', '/api/applications', a);
  assert.equal(r.status, 201);
  assert.match(r.body.ref, /^SBX-\d{4}-[0-9A-F]{6}$/);
  const mail = lastMail(a.email, 'applicationReceived');
  assert.ok(mail, 'confirmation email queued');
  assert.ok(mail.text.includes(r.body.ref));
  assert.ok(mail.text.includes('https://sandbox.test/portal'));
  const list = await owner('GET', '/api/admin/applications?q=' + encodeURIComponent(a.email));
  assert.equal(list.body.applications[0].cohort, 'Cohort 1');
});

test('validation and duplicate checks still hold', async () => {
  const bad = await client()('POST', '/api/applications', { ...application(), email: 'nope', motivation: 'short' });
  assert.equal(bad.status, 400);
  assert.ok(bad.body.fields.email && bad.body.fields.motivation);
  const a = application();
  assert.equal((await client()('POST', '/api/applications', a)).status, 201);
  assert.equal((await client()('POST', '/api/applications', a)).status, 409);
});

test('status changes email the applicant and land in the activity log', async () => {
  const a = application();
  await client()('POST', '/api/applications', a);
  const { body } = await owner('GET', '/api/admin/applications?q=' + encodeURIComponent(a.email));
  const id = body.applications[0].id;
  const r = await owner('PATCH', `/api/admin/applications/${id}`, { status: 'accepted', assignedPath: 'fe' });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'accepted');
  const mail = lastMail(a.email, 'statusChanged');
  assert.match(mail.subject, /Welcome/);
  assert.match(mail.text, /Frontend/);
  // notify:false skips the email
  const before = outbox.length;
  await owner('PATCH', `/api/admin/applications/${id}`, { status: 'shortlisted', notify: false });
  assert.equal(outbox.length, before);
  const log = await owner('GET', '/api/admin/audit');
  assert.ok(log.body.entries.some((e) => e.action === 'application.update' && e.detail.status));
});

test('students can reset a forgotten password', async () => {
  const a = application({ password: 'first-password' });
  await client()('POST', '/api/applications', a);
  const anon = client();
  const f = await anon('POST', '/api/student/forgot', { email: a.email });
  assert.equal(f.status, 200);
  const token = tokenFrom(lastMail(a.email, 'passwordReset'));
  const r = await anon('POST', '/api/student/reset', { token, password: 'second-password' });
  assert.equal(r.status, 200);
  assert.equal((await anon('GET', '/api/student/me')).status, 200, 'signed in after reset');
  assert.equal((await anon('POST', '/api/student/reset', { token, password: 'third-password' })).status, 400, 'link works once');
  assert.equal((await client()('POST', '/api/student/login', { email: a.email, password: 'first-password' })).status, 401);
  assert.equal((await client()('POST', '/api/student/login', { email: a.email, password: 'second-password' })).status, 200);
});

test('forgot password does not reveal whether an email exists', async () => {
  const r = await client()('POST', '/api/student/forgot', { email: 'nobody@school.test' });
  assert.equal(r.status, 200);
  assert.equal(lastMail('nobody@school.test'), undefined);
});

test('applicants without a password get their reference by email instead', async () => {
  const a = application();
  await client()('POST', '/api/applications', a);
  await client()('POST', '/api/student/forgot', { email: a.email });
  assert.ok(lastMail(a.email, 'noAccountYet'));
});

test('owners invite a mentor who sets a password and only sees their path', async () => {
  const inv = await owner('POST', '/api/admin/team', { email: 'mentor@test.local', name: 'Mo', role: 'mentor', paths: ['devops'] });
  assert.equal(inv.status, 201);
  assert.ok(lastMail('mentor@test.local', 'adminInvite'));
  assert.equal((await client()('POST', '/api/admin/login', { email: 'mentor@test.local', password: '!invited' })).status, 401, 'no password before invite is used');
  const mentor = client();
  const set = await mentor('POST', '/api/admin/reset', { token: tokenFrom({ text: inv.body.inviteUrl }), password: 'mentor-password-1' });
  assert.equal(set.status, 200);
  const me = await mentor('GET', '/api/admin/me');
  assert.equal(me.body.role, 'mentor');
  assert.deepEqual(me.body.paths, ['devops']);
  assert.equal((await mentor('GET', '/api/admin/applications')).status, 403);
  assert.equal((await mentor('GET', '/api/admin/team')).status, 403);
  assert.equal((await mentor('GET', '/api/admin/export')).status, 403);
  assert.equal((await mentor('GET', '/api/admin/submissions')).status, 200);
  assert.equal((await mentor('GET', '/api/admin/conversations')).status, 200);
});

test('officers run the org but cannot manage the team, delete or back up', async () => {
  const inv = await owner('POST', '/api/admin/team', { email: 'officer@test.local', role: 'officer' });
  const officer = client();
  await officer('POST', '/api/admin/reset', { token: tokenFrom({ text: inv.body.inviteUrl }), password: 'officer-password-1' });
  assert.equal((await officer('GET', '/api/admin/applications')).status, 200);
  assert.equal((await officer('GET', '/api/admin/overview')).status, 200);
  assert.equal((await officer('GET', '/api/admin/audit')).status, 200);
  assert.equal((await officer('GET', '/api/admin/team')).status, 403);
  assert.equal((await officer('GET', '/api/admin/export')).status, 403);
  assert.equal((await officer('DELETE', '/api/admin/applications/1')).status, 403);
});

test('the last owner cannot be demoted or removed', async () => {
  const team = (await owner('GET', '/api/admin/team')).body.members;
  const me = team.find((m) => m.email === 'owner@test.local');
  assert.equal((await owner('PATCH', `/api/admin/team/${me.id}`, { role: 'officer' })).status, 400);
  assert.equal((await owner('DELETE', `/api/admin/team/${me.id}`)).status, 400);
});

test('a new current cohort applies to new applications and filters lists', async () => {
  assert.equal((await owner('PUT', '/api/admin/settings', { currentCohort: '2027 Batch 2' })).status, 200);
  const a = application();
  await client()('POST', '/api/applications', a);
  const only = await owner('GET', '/api/admin/applications?cohort=' + encodeURIComponent('2027 Batch 2'));
  assert.deepEqual(only.body.applications.map((x) => x.email), [a.email]);
  assert.equal(only.body.stats.total, 1);
  const settings = await owner('GET', '/api/admin/settings');
  assert.deepEqual(settings.body.cohorts.map((c) => c.name).sort(), ['2027 Batch 2', 'Cohort 1']);
  const ov = await owner('GET', '/api/admin/overview?cohort=' + encodeURIComponent('2027 Batch 2'));
  assert.equal(ov.body.total, 1);
  await owner('PUT', '/api/admin/settings', { currentCohort: 'Cohort 1' });
});

test('backup downloads everything and restores it exactly', async () => {
  const r = await owner('GET', '/api/admin/export');
  assert.equal(r.status, 200);
  assert.equal(r.body.app, 'sandbox');
  const count = r.body.counts.applications;
  assert.ok(count > 0);
  await client()('POST', '/api/applications', application());
  await backup.restoreAll(r.body, { force: true });
  const after = await owner('POST', '/api/admin/login', { email: 'owner@test.local', password: 'owner-password-123' });
  assert.equal(after.status, 200, 'accounts survive a restore');
  assert.equal((await owner('GET', '/api/admin/applications')).body.stats.total, count);
  // ids keep counting from where the backup left off
  assert.equal((await client()('POST', '/api/applications', application())).status, 201);
  await assert.rejects(backup.restoreAll(r.body), /already has/);
});

test('admins can generate a reset link for a student', async () => {
  const a = application({ password: 'whatever-123' });
  await client()('POST', '/api/applications', a);
  const conv = await owner('GET', '/api/admin/conversations');
  const st = conv.body.find((c) => c.email === a.email);
  const r = await owner('POST', `/api/admin/students/${st.studentId}/reset-link`);
  assert.equal(r.status, 200);
  assert.match(r.body.url, /^https:\/\/sandbox\.test\/portal#reset=/);
});
