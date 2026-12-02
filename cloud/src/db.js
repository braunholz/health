// Minimal synchronous SQL adapter. The same model code runs on a Durable Object's SQLite
// (ctx.storage.sql) and, for parity tests, on Node's built-in node:sqlite.

export class DOSql {
  constructor(sql) { this.sql = sql; this.read = 0; this.written = 0; }
  _note(c) { this.read += c.rowsRead || 0; this.written += c.rowsWritten || 0; }
  all(q, ...p) { const c = this.sql.exec(q, ...p); const r = c.toArray(); this._note(c); return r; }
  one(q, ...p) { const r = this.all(q, ...p); return r.length ? r[0] : null; }
  *iter(q, ...p) { const c = this.sql.exec(q, ...p); for (const r of c) yield r; this._note(c); }
  run(q, ...p) { this._note(this.sql.exec(q, ...p)); }
  hasTable(name) {
    return !!this.one("SELECT 1 AS x FROM sqlite_master WHERE type IN ('table','view') AND name=?", name);
  }
  columns(table) { return new Set(this.all(`PRAGMA table_info(${table})`).map((r) => r.name)); }
}

export class NodeSql {
  constructor(db) { this.db = db; }
  all(q, ...p) { return this.db.prepare(q).all(...p).map((r) => ({ ...r })); }
  one(q, ...p) { const r = this.db.prepare(q).get(...p); return r ? { ...r } : null; }
  *iter(q, ...p) { for (const r of this.db.prepare(q).iterate(...p)) yield { ...r }; }
  run(q, ...p) { this.db.prepare(q).run(...p); }
  hasTable(name) {
    return !!this.one("SELECT 1 AS x FROM sqlite_master WHERE type IN ('table','view') AND name=?", name);
  }
  columns(table) { return new Set(this.all(`PRAGMA table_info(${table})`).map((r) => r.name)); }
}

/** SQL fragment: json_extract on activities.raw_json that tolerates invalid JSON (Python: except → {}). */
export const J = (path, alias = 'a') =>
  `(CASE WHEN json_valid(${alias}.raw_json) THEN json_extract(${alias}.raw_json, '$.${path}') END)`;
