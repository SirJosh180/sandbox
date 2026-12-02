// Save a full backup of the database to a JSON file.
//   DATABASE_URL=postgres://... node scripts/backup.js [file]
// Without DATABASE_URL it backs up the local embedded database. Keep backup files private: they hold student data.
const fs = require('node:fs');
const { exportAll } = require('../lib/backup');

(async () => {
  const backup = await exportAll();
  const file = process.argv[2] || `sandbox-backup-${backup.exportedAt.slice(0, 19).replace(/[:T]/g, '-')}.json`;
  fs.writeFileSync(file, JSON.stringify(backup));
  console.log(`Saved ${file}`);
  for (const [t, n] of Object.entries(backup.counts)) console.log(`  ${t.padEnd(16)} ${n}`);
  process.exit(0);
})().catch((e) => { console.error(e.message); process.exit(1); });
