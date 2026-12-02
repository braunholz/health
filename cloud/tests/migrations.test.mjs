// Schema migration tests on node:sqlite (no network, no wrangler).  node --test cloud/tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { NodeSql } from '../src/db.js';
import { migrate, currentVersion } from '../src/migrate.js';
import { BASELINE_VERSION, DDL, MIGRATIONS, SCHEMA_VERSION, UPGRADES } from '../src/schema.js';

const fresh = () => new NodeSql(new DatabaseSync(':memory:'));
const shape = (db) => db.all("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")
  .map((r) => `${r.type}:${r.name}:${(r.sql || '').replace(/\s+/g, ' ')}`);

test('migrations are consecutive after the baseline and have unique names', () => {
  MIGRATIONS.forEach((m, i) => assert.equal(m.version, BASELINE_VERSION + 1 + i));
  assert.equal(new Set(MIGRATIONS.map((m) => m.name)).size, MIGRATIONS.length);
  assert.equal(SCHEMA_VERSION, BASELINE_VERSION + MIGRATIONS.length);
  for (const m of MIGRATIONS) for (const q of m.up) {
    assert.ok(!/\bDROP\b|\bDELETE\b|\bRENAME\b/i.test(q), `migration ${m.version} must be additive (no DROP/DELETE/RENAME): ${q}`);
  }
});

test('empty database migrates to the latest version and records every step', () => {
  const db = fresh();
  assert.equal(currentVersion(db), 0);
  const r = migrate(db);
  assert.deepEqual([r.from, r.to], [0, SCHEMA_VERSION]);
  assert.equal(currentVersion(db), SCHEMA_VERSION);
  const rows = db.all('SELECT version FROM schema_migrations ORDER BY version').map((x) => x.version);
  assert.deepEqual(rows, Array.from({ length: SCHEMA_VERSION }, (_, i) => i + 1));
  assert.ok(db.hasTable('backup_log') && db.hasTable('activities') && db.hasTable('hidden_activities'));
});

test('running twice is a no-op', () => {
  const db = fresh(); migrate(db);
  const before = shape(db);
  const r = migrate(db);
  assert.deepEqual(r.applied, []);
  assert.deepEqual(shape(db), before);
});

test('a production-like v3 database (kv marker only, with data) upgrades without losing rows', () => {
  const db = fresh();
  for (const q of DDL) db.run(q);                       // what the deployed Worker created
  db.run("INSERT INTO kv(key,value,updated_at) VALUES ('schema_version','3','x')");
  db.run("INSERT INTO activities(id,name,sport_type,start_date_local) VALUES (1,'keep me','Ride','2026-01-01T10:00:00Z')");
  db.run("INSERT INTO health_metrics(date,hrv_ms) VALUES ('2026-01-01', 60)");
  assert.equal(currentVersion(db), 3);
  const r = migrate(db);
  assert.deepEqual([r.from, r.to], [3, SCHEMA_VERSION]);
  assert.deepEqual(r.applied, MIGRATIONS.map((m) => m.version));
  assert.equal(db.one('SELECT name FROM activities WHERE id=1').name, 'keep me');
  assert.equal(db.one("SELECT hrv_ms FROM health_metrics WHERE date='2026-01-01'").hrv_ms, 60);
});

test('fresh and upgraded databases have the identical schema', () => {
  const a = fresh(); migrate(a);
  const b = fresh(); for (const q of DDL) b.run(q); b.run("INSERT INTO kv(key,value,updated_at) VALUES ('schema_version','3','x')"); migrate(b);
  assert.deepEqual(shape(b), shape(a));
});

test('a database written by a NEWER Worker is left alone (rollback safety)', () => {
  const db = fresh(); migrate(db);
  db.run('INSERT INTO schema_migrations VALUES (?,?,?)', SCHEMA_VERSION + 1, 'from_the_future', 'x');
  db.run('CREATE TABLE future_table (x)');
  const r = migrate(db);
  assert.equal(r.newer, true);
  assert.ok(db.hasTable('future_table'));
});

test('legacy v1 database gets the destructive baseline fix-ups', () => {
  const db = fresh();
  db.run('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT)');
  db.run("INSERT INTO kv VALUES ('schema_version','1','x')");
  db.run('CREATE TABLE activity_excluded (placeholder INTEGER)');
  migrate(db);
  assert.ok(db.columns('activity_excluded').has('activity_id'));
  assert.ok(UPGRADES[2]);
});
