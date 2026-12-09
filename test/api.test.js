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
process.env.TRUST_PROXY = '1'; // the test client fakes a different X-Forwarded-For address per visitor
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

test('mentor portal: students, notes and announcements stay inside the mentor’s paths', async () => {
  // two accepted students: one in QA (mentored), one in PM (not)
  const accept = async (path) => {
    const a = application({ password: 'student-pass-9' });
    const s = client();
    await s('POST', '/api/applications', a);
    const { body } = await owner('GET', '/api/admin/applications?q=' + encodeURIComponent(a.email));
    await owner('PATCH', `/api/admin/applications/${body.applications[0].id}`, { status: 'accepted', assignedPath: path, notify: false });
    return { s, studentId: body.applications[0].studentId };
  };
  const qa = await accept('qa');
  const pm = await accept('pm');
  const inv = await owner('POST', '/api/admin/team', { email: 'qa-mentor@test.local', name: 'Quinn', role: 'mentor', paths: ['qa'] });
  const mentor = client();
  await mentor('POST', '/api/admin/reset', { token: tokenFrom({ text: inv.body.inviteUrl }), password: 'mentor-password-2' });

  const home = await mentor('GET', '/api/admin/mentor/home');
  assert.equal(home.status, 200);
  assert.deepEqual(home.body.paths.map((p) => p.id), ['qa']);
  assert.ok(home.body.students.some((s) => s.studentId === qa.studentId));
  assert.ok(!home.body.students.some((s) => s.studentId === pm.studentId), 'other paths hidden');

  // a submission shows up as work to review, and grading it moves progress
  const me = await qa.s('GET', '/api/student/me');
  const mod = me.body.path.modules[0].id;
  await qa.s('PUT', `/api/student/submissions/${mod}`, { link: 'https://example.com/test-plan', note: 'First try' });
  const row = (await mentor('GET', '/api/admin/mentor/home')).body.students.find((s) => s.studentId === qa.studentId);
  assert.equal(row.toReview, 1);
  const detail = await mentor('GET', `/api/admin/mentor/students/${qa.studentId}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.modules[0].submission.status, 'submitted');
  assert.equal((await mentor('GET', `/api/admin/mentor/students/${pm.studentId}`)).status, 404);
  await mentor('PATCH', `/api/admin/submissions/${detail.body.modules[0].submission.id}`, { action: 'grade', score: 92, feedback: 'Nice' });
  const after = (await mentor('GET', '/api/admin/mentor/home')).body.students.find((s) => s.studentId === qa.studentId);
  assert.equal(after.done, 1);
  assert.equal(after.avgScore, 92);

  // private notes
  const note = await mentor('POST', `/api/admin/mentor/students/${qa.studentId}/notes`, { body: 'Wants help with test cases' });
  assert.equal(note.status, 201);
  assert.equal((await mentor('POST', `/api/admin/mentor/students/${pm.studentId}/notes`, { body: 'x' })).status, 404);
  assert.equal((await owner('GET', `/api/admin/mentor/students/${qa.studentId}`)).body.notes[0].body, 'Wants help with test cases');
  assert.ok(!JSON.stringify((await qa.s('GET', '/api/student/me')).body).includes('Wants help'), 'students never see notes');

  // announcements reach the path's students only
  assert.equal((await mentor('POST', '/api/admin/mentor/announcements', { pathId: 'pm', title: 'Nope' })).status, 400);
  const ann = await mentor('POST', '/api/admin/mentor/announcements', { pathId: 'qa', title: 'Bug bash Friday', body: 'Bring a laptop', eventAt: new Date(Date.now() + 864e5).toISOString(), link: 'https://meet.example.com/qa' });
  assert.equal(ann.status, 201);
  assert.equal(ann.body.by, 'Quinn');
  assert.equal((await qa.s('GET', '/api/student/me')).body.announcements[0].title, 'Bug bash Friday');
  assert.equal((await pm.s('GET', '/api/student/me')).body.announcements.length, 0);
  assert.equal((await mentor('DELETE', `/api/admin/mentor/announcements/${ann.body.id}`)).status, 200);
  assert.equal((await qa.s('GET', '/api/student/me')).body.announcements.length, 0);

  // mentors still can’t reach admin-only areas
  assert.equal((await mentor('GET', '/api/admin/overview')).status, 403);
});

test('mentors build modules and activities for their own paths only', async () => {
  const inv = await owner('POST', '/api/admin/team', { email: 'ux-mentor@test.local', name: 'Uma', role: 'mentor', paths: ['uiux'] });
  const mentor = client();
  await mentor('POST', '/api/admin/reset', { token: tokenFrom({ text: inv.body.inviteUrl }), password: 'mentor-password-3' });
  const p = await mentor('GET', '/api/admin/mentor/paths/uiux');
  assert.equal(p.status, 200);
  assert.equal((await mentor('GET', '/api/admin/mentor/paths/pm')).status, 404);
  assert.equal((await mentor('PUT', '/api/admin/mentor/paths/pm/modules', { modules: [] })).status, 404);
  assert.equal((await mentor('GET', '/api/admin/uploads/config')).status, 200, 'mentors can upload materials');
  assert.equal((await mentor('PUT', '/api/admin/paths/uiux', {})).status, 403, 'but not edit the path itself');

  const keepId = p.body.modules[0].id;
  const modules = [
    { ...p.body.modules[0], instructions: 'Interview 3 classmates.', due: '2027-01-15', resources: [{ label: 'Interview guide', url: 'https://example.com/guide' }] },
    { title: 'Accessibility audit', week: 9, desc: 'Check contrast and focus.', deliverable: 'Audit report', instructions: 'Use the checklist.', due: '', resources: [], files: [], video: { kind: 'youtube', url: 'https://youtu.be/dQw4w9WgXcQ' } },
  ];
  const saved = await mentor('PUT', '/api/admin/mentor/paths/uiux/modules', { modules, updatedAt: p.body.updatedAt });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.modules.length, 2);
  assert.equal(saved.body.modules[0].id, keepId, 'existing module keeps its id');
  assert.match(saved.body.modules[1].id, /^uiux-/);
  assert.equal(saved.body.modules[0].due, '2027-01-15');
  assert.equal(saved.body.modules[1].video.kind, 'youtube');
  // the path's own fields are untouched
  const full = (await owner('GET', '/api/admin/paths')).body.find((x) => x.id === 'uiux');
  assert.equal(full.name, 'UI/UX Designer');
  assert.equal(full.modules[0].instructions, 'Interview 3 classmates.');
  // stale save is refused, bad links rejected
  assert.equal((await mentor('PUT', '/api/admin/mentor/paths/uiux/modules', { modules, updatedAt: p.body.updatedAt })).status, 409);
  const bad = await mentor('PUT', '/api/admin/mentor/paths/uiux/modules', { modules: [{ ...modules[1], resources: [{ label: 'x', url: 'javascript:alert(1)' }] }] });
  assert.equal(bad.status, 400);
  const badFile = await mentor('PUT', '/api/admin/mentor/paths/uiux/modules', { modules: [{ ...modules[1], files: [{ url: 'https://evil.example.com/a.pdf', name: 'a.pdf' }] }] });
  assert.equal(badFile.status, 400);
  // owners' CMS save keeps the activity fields
  const again = (await owner('GET', '/api/admin/paths')).body.find((x) => x.id === 'uiux');
  const cms = await owner('PUT', '/api/admin/paths/uiux', again);
  assert.equal(cms.status, 200);
  assert.equal(cms.body.modules[0].due, '2027-01-15');
});

test('mentors schedule meetings that their path’s students see with the link', async () => {
  const a = application({ password: 'student-pass-7' });
  const s = client();
  await s('POST', '/api/applications', a);
  const { body } = await owner('GET', '/api/admin/applications?q=' + encodeURIComponent(a.email));
  await owner('PATCH', `/api/admin/applications/${body.applications[0].id}`, { status: 'accepted', assignedPath: 'be', notify: false });
  const inv = await owner('POST', '/api/admin/team', { email: 'be-mentor@test.local', name: 'Ben', role: 'mentor', paths: ['be'] });
  const mentor = client();
  await mentor('POST', '/api/admin/reset', { token: tokenFrom({ text: inv.body.inviteUrl }), password: 'mentor-password-4' });

  const start = new Date(Date.now() + 2 * 864e5).toISOString();
  assert.equal((await mentor('POST', '/api/admin/mentor/meetings', { pathId: 'fe', title: 'x', startsAt: start })).status, 400);
  assert.equal((await mentor('POST', '/api/admin/mentor/meetings', { pathId: 'be', title: 'Stand-up', startsAt: start, link: 'ftp://x' })).status, 400);
  const m = await mentor('POST', '/api/admin/mentor/meetings', { pathId: 'be', title: 'Backend stand-up', startsAt: start, durationMin: 30, link: 'https://meet.google.com/abc-defg-hij', repeat: 'weekly', repeatUntil: new Date(Date.now() + 30 * 864e5).toISOString() });
  assert.equal(m.status, 201);
  const list = await mentor('GET', '/api/admin/mentor/meetings');
  assert.ok(list.body.upcoming.length >= 4, 'weekly meeting expands into sessions');
  const me = await s('GET', '/api/student/me');
  assert.equal(me.body.meetings[0].title, 'Backend stand-up');
  assert.equal(me.body.meetings[0].link, 'https://meet.google.com/abc-defg-hij');
  // another mentor of a different path can't touch it
  const other = client();
  await other('POST', '/api/admin/login', { email: 'ux-mentor@test.local', password: 'mentor-password-3' });
  assert.equal((await other('DELETE', `/api/admin/mentor/meetings/${m.body.id}`)).status, 404);
  const upd = await mentor('PUT', `/api/admin/mentor/meetings/${m.body.id}`, { title: 'Backend sync', startsAt: start, link: 'https://zoom.us/j/123', repeat: 'none' });
  assert.equal(upd.status, 200);
  assert.equal((await s('GET', '/api/student/me')).body.meetings.length, 1);
  assert.equal((await mentor('DELETE', `/api/admin/mentor/meetings/${m.body.id}`)).status, 200);
  assert.equal((await s('GET', '/api/student/me')).body.meetings.length, 0);
});
