// Full-database backup and restore as one JSON file.
// Used by the owner's "Download backup" button (GET /api/admin/export) and by scripts/backup.js and scripts/restore.js.
const { query, transaction } = require('./db');

// Parents before children, so foreign keys hold during a restore.
const TABLES = [
  'admins', 'students', 'applications', 'paths', 'settings', 'module_progress', 'messages', 'submissions',
  'projects', 'project_members', 'office_presence', 'office_notes', 'announcements', 'mentor_notes', 'meetings', 'audit_log', 'email_log',
];
const SERIAL = new Set(['admins', 'students', 'applications', 'messages', 'submissions', 'projects', 'office_notes', 'announcements', 'mentor_notes', 'meetings', 'audit_log', 'email_log']);
// Not backed up: sessions, reset links and rate limits are short-lived and safe to lose.
const VERSION = 1;

async function exportAll() {
  const data = {};
  for (const t of TABLES) data[t] = await query(`SELECT * FROM ${t}`);
  return { app: 'sandbox', version: VERSION, exportedAt: new Date().toISOString(), counts: Object.fromEntries(TABLES.map((t) => [t, data[t].length])), data };
}

// Restores into the current database, all or nothing. Refuses to overwrite existing applicants unless force is set.
async function restoreAll(backup, { force = false } = {}) {
  if (!backup || backup.app !== 'sandbox' || !backup.data) throw new Error('This is not a SandBox backup file.');
  if (backup.version > VERSION) throw new Error(`Backup version ${backup.version} is newer than this app understands.`);
  const [{ n }] = await query('SELECT COUNT(*)::int AS n FROM applications');
  if (n > 0 && !force) throw new Error(`The database already has ${n} applications. Pass --force to replace everything.`);
  await transaction(async (q) => {
    await q(`TRUNCATE ${[...TABLES, 'sessions', 'student_sessions', 'password_resets'].join(', ')} RESTART IDENTITY CASCADE`);
    for (const t of TABLES) {
      const rows = backup.data[t] || [];
      // json_populate_recordset maps JSON keys onto the table's columns and types
      for (let i = 0; i < rows.length; i += 500) {
        await q(`INSERT INTO ${t} SELECT * FROM json_populate_recordset(NULL::${t}, $1::json)`, [JSON.stringify(rows.slice(i, i + 500))]);
      }
      if (!SERIAL.has(t)) continue;
      const [{ seq }] = await q(`SELECT pg_get_serial_sequence($1, 'id') AS seq`, [t]);
      await q(`SELECT setval($1::regclass, GREATEST(COALESCE((SELECT MAX(id) FROM ${t}), 0), 1), (SELECT COUNT(*) > 0 FROM ${t}))`, [seq]);
    }
  });
  return Object.fromEntries(TABLES.map((t) => [t, (backup.data[t] || []).length]));
}

module.exports = { exportAll, restoreAll, TABLES };
