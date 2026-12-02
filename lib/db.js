// Database access.
// - When DATABASE_URL (or POSTGRES_URL) is set, we use real Postgres, e.g. Neon on Vercel.
// - Otherwise we use PGlite, an embedded Postgres stored in ./data, so local dev needs no setup.
// Both speak the same SQL, so the rest of the app doesn't care which one is running.
const path = require('node:path');

const CONNECTION = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS applications (
    id          SERIAL PRIMARY KEY,
    ref         TEXT NOT NULL UNIQUE,
    first_name  TEXT NOT NULL,
    last_name   TEXT NOT NULL,
    email       TEXT NOT NULL,
    school      TEXT NOT NULL,
    course      TEXT NOT NULL,
    year        TEXT NOT NULL,
    roles       JSONB NOT NULL,
    level       TEXT NOT NULL,
    skills      JSONB NOT NULL DEFAULT '[]',
    hours       TEXT NOT NULL,
    portfolio   TEXT NOT NULL DEFAULT '',
    motivation  TEXT NOT NULL,
    status      TEXT NOT NULL DEFAULT 'pending',
    notes       TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_app_status ON applications(status);
  CREATE INDEX IF NOT EXISTS idx_app_email ON applications(email);

  CREATE TABLE IF NOT EXISTS admins (
    id            SERIAL PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,
    admin_id    INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    expires_at  BIGINT NOT NULL
  );

  ALTER TABLE applications ADD COLUMN IF NOT EXISTS assigned_path TEXT;

  CREATE TABLE IF NOT EXISTS students (
    id            SERIAL PRIMARY KEY,
    email         TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS student_sessions (
    token_hash  TEXT PRIMARY KEY,
    student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    expires_at  BIGINT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS module_progress (
    student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    module_id   TEXT NOT NULL,
    done_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (student_id, module_id)
  );

  CREATE TABLE IF NOT EXISTS paths (
    id          TEXT PRIMARY KEY,
    data        JSONB NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS messages (
    id          SERIAL PRIMARY KEY,
    student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    sender      TEXT NOT NULL CHECK (sender IN ('admin', 'student')),
    admin_id    INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    body        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    read_at     TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS idx_messages_student ON messages(student_id, id);

  CREATE TABLE IF NOT EXISTS submissions (
    id           SERIAL PRIMARY KEY,
    student_id   INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    path_id      TEXT NOT NULL,
    module_id    TEXT NOT NULL,
    link         TEXT NOT NULL,
    note         TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'graded', 'returned')),
    score        INTEGER,
    feedback     TEXT NOT NULL DEFAULT '',
    attempt      INTEGER NOT NULL DEFAULT 1,
    reviewer_id  INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    submitted_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    reviewed_at  TIMESTAMPTZ,
    UNIQUE (student_id, module_id)
  );
  CREATE INDEX IF NOT EXISTS idx_submissions_status ON submissions(status, submitted_at);

  CREATE TABLE IF NOT EXISTS projects (
    id           SERIAL PRIMARY KEY,
    name         TEXT NOT NULL,
    client       TEXT NOT NULL DEFAULT '',
    description  TEXT NOT NULL DEFAULT '',
    meeting_url  TEXT NOT NULL DEFAULT '',
    repo_url     TEXT NOT NULL DEFAULT '',
    status       TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed')),
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS project_members (
    project_id   INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    student_id   INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    role         TEXT NOT NULL DEFAULT '',
    is_lead      BOOLEAN NOT NULL DEFAULT false,
    added_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, student_id)
  );

  CREATE TABLE IF NOT EXISTS office_presence (
    student_id   INTEGER PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
    room         TEXT NOT NULL DEFAULT 'own',
    emote        TEXT NOT NULL DEFAULT '',
    emote_at     TIMESTAMPTZ,
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS office_notes (
    id           SERIAL PRIMARY KEY,
    scope        TEXT NOT NULL,
    kind         TEXT NOT NULL CHECK (kind IN ('idea', 'coffee')),
    student_id   INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    body         TEXT NOT NULL,
    likes        JSONB NOT NULL DEFAULT '[]',
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_office_notes ON office_notes(scope, kind, id);

  CREATE TABLE IF NOT EXISTS rate_limits (
    key       TEXT PRIMARY KEY,
    hits      INTEGER NOT NULL,
    reset_at  BIGINT NOT NULL
  );

  -- admin roles: owner, officer, mentor (mentors are limited to the paths listed in paths)
  ALTER TABLE admins ADD COLUMN IF NOT EXISTS role TEXT NOT NULL DEFAULT 'owner';
  ALTER TABLE admins ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '';
  ALTER TABLE admins ADD COLUMN IF NOT EXISTS paths JSONB NOT NULL DEFAULT '[]';
  ALTER TABLE admins ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;

  -- password reset and invite links (kind = student or admin); only the hash of the token is stored
  CREATE TABLE IF NOT EXISTS password_resets (
    token_hash  TEXT PRIMARY KEY,
    kind        TEXT NOT NULL CHECK (kind IN ('student', 'admin')),
    user_id     INTEGER NOT NULL,
    expires_at  BIGINT NOT NULL,
    used_at     BIGINT
  );

  CREATE TABLE IF NOT EXISTS audit_log (
    id          SERIAL PRIMARY KEY,
    admin_id    INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    actor       TEXT NOT NULL,
    action      TEXT NOT NULL,
    target      TEXT NOT NULL DEFAULT '',
    detail      JSONB NOT NULL DEFAULT '{}',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_log(created_at DESC);

  CREATE TABLE IF NOT EXISTS email_log (
    id          SERIAL PRIMARY KEY,
    to_addr     TEXT NOT NULL,
    template    TEXT NOT NULL,
    status      TEXT NOT NULL,
    error       TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );

  CREATE TABLE IF NOT EXISTS settings (
    key    TEXT PRIMARY KEY,
    value  JSONB NOT NULL
  );

  -- cohorts (intakes): every application and project belongs to one
  ALTER TABLE applications ADD COLUMN IF NOT EXISTS cohort TEXT;
  ALTER TABLE projects ADD COLUMN IF NOT EXISTS cohort TEXT;
  CREATE INDEX IF NOT EXISTS idx_app_cohort ON applications(cohort);

  -- mentor portal: posts to a path's students (optionally a session with a time and link), and private notes on a student
  CREATE TABLE IF NOT EXISTS announcements (
    id          SERIAL PRIMARY KEY,
    path_id     TEXT NOT NULL,
    admin_id    INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    title       TEXT NOT NULL,
    body        TEXT NOT NULL DEFAULT '',
    event_at    TIMESTAMPTZ,
    link        TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_announcements_path ON announcements(path_id, created_at);
  CREATE TABLE IF NOT EXISTS mentor_notes (
    id          SERIAL PRIMARY KEY,
    student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    admin_id    INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    body        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_mentor_notes_student ON mentor_notes(student_id, id);
  -- mentor schedule: meetings for a path's students, once or weekly until a date
  CREATE TABLE IF NOT EXISTS meetings (
    id            SERIAL PRIMARY KEY,
    path_id       TEXT NOT NULL,
    admin_id      INTEGER REFERENCES admins(id) ON DELETE SET NULL,
    title         TEXT NOT NULL,
    notes         TEXT NOT NULL DEFAULT '',
    starts_at     TIMESTAMPTZ NOT NULL,
    duration_min  INTEGER NOT NULL DEFAULT 60,
    link          TEXT NOT NULL DEFAULT '',
    repeat        TEXT NOT NULL DEFAULT 'none' CHECK (repeat IN ('none', 'weekly')),
    repeat_until  TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
  );
  CREATE INDEX IF NOT EXISTS idx_meetings_path ON meetings(path_id, starts_at);
`;

let clientPromise;

async function createClient() {
  if (CONNECTION) {
    const { Pool } = require('pg');
    const local = /@(localhost|127\.0\.0\.1)[:/]/.test(CONNECTION);
    const pool = new Pool({
      connectionString: CONNECTION,
      ssl: local ? false : { rejectUnauthorized: false },
      max: 3,
      idleTimeoutMillis: 10_000,
    });
    await pool.query(SCHEMA);
    return {
      query: (text, params) => pool.query(text, params).then((r) => r.rows),
      // run fn on one connection inside BEGIN/COMMIT
      transaction: async (fn) => {
        const c = await pool.connect();
        try {
          await c.query('BEGIN');
          const out = await fn((text, params) => c.query(text, params).then((r) => r.rows));
          await c.query('COMMIT');
          return out;
        } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; }
        finally { c.release(); }
      },
      kind: 'postgres',
    };
  }
  if (process.env.VERCEL) {
    throw new Error('DATABASE_URL is not set. Add a Neon Postgres database to this Vercel project (Storage tab) and redeploy.');
  }
  const { PGlite } = await import('@electric-sql/pglite');
  const dir = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'pglite');
  require('node:fs').mkdirSync(dir, { recursive: true });
  const db = await PGlite.create(dir);
  await db.exec(SCHEMA);
  return {
    query: (text, params) => db.query(text, params).then((r) => r.rows),
    transaction: (fn) => db.transaction((tx) => fn((text, params) => tx.query(text, params).then((r) => r.rows))),
    kind: 'pglite',
  };
}

function client() {
  if (!clientPromise) clientPromise = createClient().catch((err) => { clientPromise = null; throw err; });
  return clientPromise;
}

// query(sql, params) -> array of rows
async function query(text, params = []) {
  const c = await client();
  return c.query(text, params);
}
async function one(text, params) {
  return (await query(text, params))[0] || null;
}

// transaction(async (q) => { await q(sql, params); ... }) commits if fn resolves, rolls back if it throws
async function transaction(fn) {
  const c = await client();
  return c.transaction(fn);
}

module.exports = { query, one, client, transaction };
