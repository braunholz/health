// Versioned schema migrations for an athlete's Durable Object SQLite (runs when the object wakes).
// Works on any adapter from db.js (DOSql in production, NodeSql in tests).
import { BASELINE_VERSION, DDL, MIGRATIONS, SCHEMA_VERSION, UPGRADES } from './schema.js';

const ISO = () => new Date().toISOString();

function checkMigrations() {
  let prev = BASELINE_VERSION;
  for (const m of MIGRATIONS) {
    if (m.version !== prev + 1) throw new Error(`MIGRATIONS must be consecutive: expected ${prev + 1}, got ${m.version}`);
    prev = m.version;
  }
}

/** Highest applied version: schema_migrations, else the legacy kv 'schema_version', else 0 (empty database). */
export function currentVersion(db) {
  if (db.hasTable('schema_migrations')) {
    const r = db.one('SELECT MAX(version) AS v FROM schema_migrations');
    if (r && r.v != null) return r.v;
  }
  if (db.hasTable('kv')) {
    const r = db.one("SELECT value FROM kv WHERE key='schema_version'");
    if (r) return JSON.parse(r.value);
  }
  return 0;
}

/**
 * Bring the database to SCHEMA_VERSION. Idempotent and safe to call on every wake-up.
 * Returns {from, to, applied:[versions]}. `tx` wraps the steps in a transaction when given
 * (ctx.storage.transactionSync in a Durable Object).
 */
export function migrate(db, tx = (f) => f()) {
  checkMigrations();
  const from = currentVersion(db);
  if (from > SCHEMA_VERSION) {
    // A newer Worker wrote this database and an older one was deployed (rollback). Additive-only rules
    // make this safe: run on, touch nothing.
    return { from, to: from, applied: [], newer: true };
  }
  if (from === SCHEMA_VERSION) return { from, to: from, applied: [] };   // the common case: no writes on wake
  const applied = [];
  tx(() => {
    if (from < BASELINE_VERSION) {
      if (from) for (let n = from + 1; n <= BASELINE_VERSION; n++) for (const q of UPGRADES[n] || []) db.run(q);
      for (const q of DDL) db.run(q);
    } else if (from < SCHEMA_VERSION) {
      for (const q of DDL) db.run(q);          // idempotent; keeps views and new baseline tables current
    }
    db.run(`CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT, applied_at TEXT)`);
    for (let v = 1; v <= BASELINE_VERSION; v++) {
      db.run("INSERT OR IGNORE INTO schema_migrations VALUES (?, 'baseline', ?)", v, ISO());
    }
    for (const m of MIGRATIONS) {
      if (m.version <= from || db.one('SELECT 1 AS x FROM schema_migrations WHERE version=? AND name=?', m.version, m.name)) continue;
      for (const q of m.up) db.run(q);
      db.run('INSERT OR REPLACE INTO schema_migrations VALUES (?,?,?)', m.version, m.name, ISO());
      applied.push(m.version);
    }
    // legacy marker, read by older code paths and by the status endpoint
    db.run('INSERT OR REPLACE INTO kv(key, value, updated_at) VALUES (?,?,?)', 'schema_version', JSON.stringify(SCHEMA_VERSION), ISO());
  });
  return { from, to: SCHEMA_VERSION, applied };
}
