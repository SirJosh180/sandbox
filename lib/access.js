// Admin roles, what each role may open, the audit log, and small shared settings.
//
//   owner    everything, including the team, backups and deleting applications
//   officer  runs the org day to day: applicants, content, reviews, projects, messages, cohorts, activity log
//   mentor   uses the mentor portal (/mentor): their students, modules and activities, schedule, reviews, messages
//            and announcements, only for the paths they mentor
const { query, one } = require('./db');

const ADMIN_ROLES = ['owner', 'officer', 'mentor'];
const AREAS = {
  owner: null, // all
  officer: ['overview', 'applicants', 'content', 'reviews', 'projects', 'messages', 'mentoring', 'uploads', 'audit', 'settings'],
  mentor: ['reviews', 'messages', 'mentoring', 'uploads'],
};

// First match wins. `null` area = any signed-in admin. Anything not listed is owner-only.
const RULES = [
  [null, /^\/api\/admin\/(me|password|logout|unread)$/, null],
  ['DELETE', /^\/api\/admin\/applications\/\d+$/, 'delete'],
  [null, /^\/api\/admin\/applications(\.csv)?(\/|$)/, 'applicants'],
  [null, /^\/api\/admin\/students\/\d+\/reset-link$/, 'applicants'],
  [null, /^\/api\/admin\/overview$/, 'overview'],
  [null, /^\/api\/admin\/uploads(\/|$)/, 'uploads'],
  [null, /^\/api\/admin\/paths(\/|$)/, 'content'],
  [null, /^\/api\/admin\/submissions(\/|$)/, 'reviews'],
  [null, /^\/api\/admin\/(students|projects)(\/|$)/, 'projects'],
  [null, /^\/api\/admin\/conversations(\/|$)/, 'messages'],
  [null, /^\/api\/admin\/mentor(\/|$)/, 'mentoring'],
  [null, /^\/api\/admin\/audit$/, 'audit'],
  [null, /^\/api\/admin\/settings$/, 'settings'],
  [null, /^\/api\/admin\/team(\/|$)/, 'team'],
  [null, /^\/api\/admin\/export$/, 'backup'],
];

function areaFor(method, path) {
  for (const [m, re, area] of RULES) if ((!m || m === method) && re.test(path)) return area;
  return 'owner-only';
}
function can(role, area) {
  if (area === null) return true;
  if (role === 'owner') return true;
  return (AREAS[role] || []).includes(area);
}
function areasOf(role) {
  return role === 'owner' ? ['overview', 'applicants', 'content', 'reviews', 'projects', 'messages', 'mentoring', 'uploads', 'audit', 'settings', 'team', 'backup', 'delete'] : AREAS[role] || [];
}

// Paths an admin is limited to: null = all paths, [] = none.
const scopePaths = (admin) => (admin && admin.role === 'mentor' ? admin.paths || [] : null);

async function audit(req, action, target, detail = {}) {
  try {
    await query('INSERT INTO audit_log (admin_id, actor, action, target, detail) VALUES ($1,$2,$3,$4,$5::jsonb)',
      [req.admin?.id ?? null, req.admin?.email || 'system', action, String(target ?? ''), JSON.stringify(detail)]);
  } catch (e) { console.error('audit failed', e.message); }
}

// ---------- settings (key/value) ----------
const DEFAULT_COHORT = 'Cohort 1';
async function getSetting(key, fallback) {
  const r = await one('SELECT value FROM settings WHERE key = $1', [key]);
  return r ? r.value : fallback;
}
async function setSetting(key, value) {
  await query('INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
}
const currentCohort = () => getSetting('current_cohort', DEFAULT_COHORT);

module.exports = { ADMIN_ROLES, areaFor, can, areasOf, scopePaths, audit, getSetting, setSetting, currentCohort, DEFAULT_COHORT };
