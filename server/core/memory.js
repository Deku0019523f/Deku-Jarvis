// Mémoire structurée de Jarvis (SQLite) : préférences, applications favorites, habitudes,
// notes, conversations utiles + projets (chemin, commande de démarrage, port).
import { constants } from '../config.js';

export const MEMORY_CATEGORIES = constants.memoryCategories;

const now = () => Date.now();
const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

export class Memory {
  constructor(db) { this.db = db; }

  // ---------- Souvenirs ----------
  list({ category, q } = {}) {
    const where = [];
    const params = [];
    if (category) { where.push('category = ?'); params.push(category); }
    if (q) { where.push('(key LIKE ? OR value LIKE ?)'); params.push(`%${q}%`, `%${q}%`); }
    return this.db.all(`SELECT * FROM memories ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY category, updated_at DESC`, params);
  }

  get(id) { return this.db.get('SELECT * FROM memories WHERE id = ?', [id]); }

  remember({ category, key, value, source = 'user' }) {
    if (!MEMORY_CATEGORIES.includes(category)) throw new Error(`Catégorie inconnue : ${category}`);
    const t = now();
    this.db.run(`INSERT INTO memories (category, key, value, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(category, key) DO UPDATE SET value = excluded.value, source = excluded.source, updated_at = excluded.updated_at`,
    [category, key.trim().slice(0, 120), String(value).slice(0, 4000), source, t, t]);
    return this.db.get('SELECT * FROM memories WHERE category = ? AND key = ?', [category, key.trim().slice(0, 120)]);
  }

  update(id, { category, key, value }) {
    const cur = this.get(id);
    if (!cur) throw new Error('Souvenir introuvable');
    if (category && !MEMORY_CATEGORIES.includes(category)) throw new Error('Catégorie inconnue');
    this.db.run('UPDATE memories SET category = ?, key = ?, value = ?, updated_at = ? WHERE id = ?',
      [category ?? cur.category, (key ?? cur.key).slice(0, 120), String(value ?? cur.value).slice(0, 4000), now(), id]);
    return this.get(id);
  }

  forget(id) { return this.db.run('DELETE FROM memories WHERE id = ?', [id]).changes > 0; }

  search(query, limit = 20) {
    const words = norm(query).split(/\s+/).filter((w) => w.length > 1);
    const all = this.db.all('SELECT * FROM memories');
    return all
      .map((m) => {
        const hay = norm(`${m.category} ${m.key} ${m.value}`);
        return { m, score: words.reduce((s, w) => s + (hay.includes(w) ? 1 : 0), 0) };
      })
      .filter((x) => x.score > 0 || !words.length)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .map((x) => x.m);
  }

  // ---------- Projets ----------
  listProjects() { return this.db.all('SELECT * FROM projects ORDER BY name'); }

  getProject(id) { return this.db.get('SELECT * FROM projects WHERE id = ?', [id]); }

  findProject(name) {
    const q = norm(name).replace(/[^a-z0-9]/g, '');
    const all = this.listProjects();
    return all.find((p) => norm(p.name).replace(/[^a-z0-9]/g, '') === q)
      || all.find((p) => norm(p.name).replace(/[^a-z0-9]/g, '').includes(q))
      || all.find((p) => q.includes(norm(p.name).replace(/[^a-z0-9]/g, '')))
      || null;
  }

  saveProject({ id, name, path, editor = 'vscode', start_command = null, port = null, url = null, notes = null }) {
    const t = now();
    if (id) {
      this.db.run('UPDATE projects SET name = ?, path = ?, editor = ?, start_command = ?, port = ?, url = ?, notes = ?, updated_at = ? WHERE id = ?',
        [name, path, editor, start_command, port, url, notes, t, id]);
      return this.getProject(id);
    }
    const existing = this.db.get('SELECT id FROM projects WHERE name = ?', [name]);
    if (existing) return this.saveProject({ id: existing.id, name, path, editor, start_command, port, url, notes });
    const r = this.db.run('INSERT INTO projects (name, path, editor, start_command, port, url, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [name, path, editor, start_command, port, url, notes, t, t]);
    return this.getProject(Number(r.lastInsertRowid));
  }

  deleteProject(id) { return this.db.run('DELETE FROM projects WHERE id = ?', [id]).changes > 0; }

  /** Contexte injecté dans le prompt système (compact). */
  promptContext() {
    const mem = this.db.all('SELECT category, key, value FROM memories ORDER BY updated_at DESC LIMIT 60');
    const projects = this.listProjects();
    const lines = [];
    const byCat = {};
    for (const m of mem) (byCat[m.category] ||= []).push(`${m.key} : ${m.value.slice(0, 200)}`);
    const labels = { preference: 'Préférences', favorite_app: 'Applications favorites', habit: 'Habitudes / tâches habituelles', note: 'Notes', contact: 'Contacts', conversation: 'Éléments de conversations passées' };
    for (const [cat, items] of Object.entries(byCat)) lines.push(`${labels[cat] || cat} :\n- ${items.join('\n- ')}`);
    if (projects.length) {
      lines.push(`Projets connus :\n- ${projects.map((p) => `${p.name} → ${p.path}${p.start_command ? ` (démarrage : ${p.start_command})` : ''}${p.port ? ` port ${p.port}` : ''}`).join('\n- ')}`);
    }
    return lines.join('\n\n');
  }
}
