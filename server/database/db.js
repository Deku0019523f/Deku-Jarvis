// Couche SQLite basée sur sql.js (WebAssembly) : aucune compilation native,
// fonctionne à l'identique dans Node et dans Electron empaqueté.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { SCHEMA, MIGRATIONS } from './schema.js';

const require = createRequire(import.meta.url);

export class Database {
  constructor(sqlDb, filePath) {
    this.db = sqlDb;
    this.filePath = filePath;
    this.saveTimer = null;
    this.dirty = false;
  }

  static async open(filePath) {
    const initSqlJs = require('sql.js');
    const wasmDir = path.dirname(require.resolve('sql.js/dist/sql-wasm.wasm'))
      .replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
    const SQL = await initSqlJs({ locateFile: (f) => path.join(wasmDir, f) });
    let sqlDb;
    if (filePath && fs.existsSync(filePath)) {
      sqlDb = new SQL.Database(fs.readFileSync(filePath));
    } else {
      sqlDb = new SQL.Database();
    }
    const db = new Database(sqlDb, filePath);
    db.db.run('PRAGMA foreign_keys = ON;');
    db.migrate();
    return db;
  }

  migrate() {
    this.db.exec(SCHEMA);
    const row = this.get('SELECT value FROM meta WHERE key = ?', ['schema_version']);
    let version = row ? Number(row.value) : 0;
    for (const m of MIGRATIONS) {
      if (m.version > version) {
        this.db.exec(m.sql);
        version = m.version;
      }
    }
    this.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', ['schema_version', String(version)]);
    this.saveNow();
  }

  run(sql, params = []) {
    this.db.run(sql, params);
    const changes = this.db.getRowsModified();
    const idRow = this.db.exec('SELECT last_insert_rowid() AS id');
    this.scheduleSave();
    return { changes, lastInsertRowid: idRow[0]?.values[0][0] ?? null };
  }

  all(sql, params = []) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params);
      const rows = [];
      while (stmt.step()) rows.push(stmt.getAsObject());
      return rows;
    } finally {
      stmt.free();
    }
  }

  get(sql, params = []) {
    return this.all(sql, params)[0] ?? null;
  }

  transaction(fn) {
    this.db.exec('BEGIN');
    try {
      const r = fn();
      this.db.exec('COMMIT');
      this.scheduleSave();
      return r;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  scheduleSave() {
    this.dirty = true;
    if (!this.filePath || this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 800);
  }

  /** Écriture atomique : fichier temporaire puis renommage. */
  saveNow() {
    if (!this.filePath) return;
    if (this.saveTimer) { clearTimeout(this.saveTimer); this.saveTimer = null; }
    const data = Buffer.from(this.db.export());
    const tmp = `${this.filePath}.tmp`;
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, this.filePath);
    this.dirty = false;
  }

  close() {
    this.saveNow();
    this.db.close();
  }
}
