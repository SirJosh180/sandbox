// Restore a backup made by scripts/backup.js or the admin "Download backup" button.
//   DATABASE_URL=postgres://... node scripts/restore.js backup.json [--force]
// Restores everything in one transaction. Without --force it refuses to touch a database that already has applications.
const fs = require('node:fs');
const { restoreAll } = require('../lib/backup');

(async () => {
  const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
  if (!file) throw new Error('Usage: node scripts/restore.js <backup.json> [--force]');
  const counts = await restoreAll(JSON.parse(fs.readFileSync(file, 'utf8')), { force: process.argv.includes('--force') });
  console.log(`Restored ${file}`);
  for (const [t, n] of Object.entries(counts)) console.log(`  ${t.padEnd(16)} ${n}`);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
