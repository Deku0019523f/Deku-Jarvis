// Journalisation de toutes les actions (qui, quoi, résultat).
export class AuditLog {
  constructor(db) {
    this.db = db;
    this.listeners = new Set();
  }

  onEntry(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  log({ action, origin = 'system', deviceId = null, details = null, status = 'ok' }) {
    const ts = Date.now();
    const det = details == null ? null : (typeof details === 'string' ? details : JSON.stringify(details)).slice(0, 4000);
    const { lastInsertRowid } = this.db.run(
      'INSERT INTO audit_log (ts, device_id, origin, action, details, status) VALUES (?, ?, ?, ?, ?, ?)',
      [ts, deviceId, origin, action, det, status],
    );
    const entry = { id: lastInsertRowid, ts, deviceId, origin, action, details: det, status };
    for (const fn of this.listeners) { try { fn(entry); } catch { /* ignore */ } }
    // rétention : 5000 dernières entrées
    if (lastInsertRowid % 200 === 0) {
      this.db.run('DELETE FROM audit_log WHERE id <= ?', [lastInsertRowid - 5000]);
    }
    return entry;
  }

  recent({ limit = 50, before = null, action = null } = {}) {
    const where = [];
    const params = [];
    if (before) { where.push('id < ?'); params.push(before); }
    if (action) { where.push('action LIKE ?'); params.push(`%${action}%`); }
    params.push(Math.min(limit, 500));
    return this.db.all(
      `SELECT a.*, d.name AS device_name FROM audit_log a LEFT JOIN devices d ON d.id = a.device_id
       ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY a.id DESC LIMIT ?`,
      params,
    );
  }
}
