// Security regression tests: headers, cross-site requests, sign-in throttling and the
// "no inline script" rule the Content-Security-Policy depends on.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DB_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-sec-'));
process.env.NODE_ENV = 'test';
process.env.DB_PATH = DB_DIR;
process.env.ADMIN_EMAIL = 'owner@test.local';
process.env.ADMIN_PASSWORD = 'owner-password-123';
process.env.APP_URL = 'https://sandbox.test';
process.env.TRUST_PROXY = '1';
delete process.env.DATABASE_URL; delete process.env.POSTGRES_URL; delete process.env.RESEND_API_KEY;

const app = require('../lib/app');
const security = require('../lib/security');
const PUBLIC = path.join(__dirname, '..', 'public');

let server, base;
before(async () => {
  await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => { server.close(); fs.rmSync(DB_DIR, { recursive: true, force: true }); });

let ip = 0;
const post = (url, body, headers = {}) => fetch(base + url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.9.0.${++ip}`, ...headers },
  body: JSON.stringify(body),
});

test('pages and API answers carry the security headers', async () => {
  for (const url of ['/', '/admin', '/portal', '/mentor', '/api/paths']) {
    const res = await fetch(base + url);
    assert.equal(res.headers.get('content-security-policy'), security.CSP, url);
    assert.equal(res.headers.get('x-frame-options'), 'DENY', url);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff', url);
    assert.ok(res.headers.get('permissions-policy'), url);
  }
  const api = await fetch(base + '/api/paths');
  assert.equal(api.headers.get('cache-control'), 'no-store');
});

test('vercel.json sends the same headers as the app', () => {
  const v = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'vercel.json'), 'utf8'));
  const sent = Object.fromEntries(v.headers.find((x) => x.source === '/(.*)').headers.map((h) => [h.key, h.value]));
  for (const [k, val] of Object.entries(security.HEADERS)) assert.equal(sent[k], val, k);
  assert.equal(sent['Strict-Transport-Security'], security.HSTS);
});

test('no page uses inline scripts or inline event handlers (the CSP would block them)', () => {
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (f.name !== 'vendor') walk(p); } else if (/\.(html|js)$/.test(f.name)) files.push(p); } };
  walk(PUBLIC);
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8');
    if (f.endsWith('.html')) assert.doesNotMatch(src, /<script(?![^>]*\bsrc=)[^>]*>/i, `${f} has an inline <script>`);
    assert.doesNotMatch(src, /<[a-z][^>]*\son(click|load|error|submit|input|change|mouse\w+|key\w+|focus|blur)\s*=\s*["']/i, `${f} has an inline event handler`);
    assert.doesNotMatch(src, /javascript:/i, `${f} has a javascript: link`);
  }
});

test('requests from another website are refused', async () => {
  const res = await post('/api/student/login', { email: 'a@b.co', password: 'whatever1' }, { Origin: 'https://evil.example' });
  assert.equal(res.status, 403);
  const same = await post('/api/student/login', { email: 'a@b.co', password: 'whatever1' }, { Origin: base });
  assert.equal(same.status, 401);
  const none = await post('/api/student/login', { email: 'a@b.co', password: 'whatever1' });
  assert.equal(none.status, 401);
});

test('one account is throttled even when the guesses come from many addresses', async () => {
  let last;
  for (let i = 0; i < 21; i++) last = await post('/api/admin/login', { email: 'owner@test.local', password: 'wrong-password-' + i });
  assert.equal(last.status, 429);
  // a different account is unaffected
  const other = await post('/api/admin/login', { email: 'someone-else@test.local', password: 'wrong-password' });
  assert.equal(other.status, 401);
});

test('failed staff sign-ins show in the activity log', async () => {
  const db = require('../lib/db');
  const rows = await db.query(`SELECT * FROM audit_log WHERE action = 'signin.failed' AND target = 'owner@test.local'`);
  assert.ok(rows.length >= 20);
});

test('emails with markup or quotes are rejected', async () => {
  for (const email of ['<img/src/onerror=alert(1)>@x.co', 'a"b@x.co', 'a b@x.co']) {
    assert.equal(security.EMAIL_RE.test(email), false, email);
  }
  for (const email of ['juan.dela-cruz+sbx@school.edu.ph', 'ana@test.local', "o'neil@school.edu"]) assert.equal(security.EMAIL_RE.test(email), true, email);
});

test('oversized bodies on public endpoints are refused', async () => {
  const res = await post('/api/applications', { firstName: 'x'.repeat(40000) });
  assert.equal(res.status, 413);
});
