// Automatisations : suites d'étapes (outils, scripts, demandes à Jarvis, pauses)
// exécutables à la demande ou selon une programmation (une fois, intervalle, quotidien, hebdomadaire).

const DAY = 24 * 3600 * 1000;

/** Calcule la prochaine exécution (heure locale du PC). */
export function computeNextRun(schedule, from = Date.now()) {
  if (!schedule || schedule.type === 'manual') return null;
  const at = (hhmm, base) => {
    const [h, m] = String(hhmm || '08:00').split(':').map(Number);
    const d = new Date(base);
    d.setHours(h, m, 0, 0);
    return d;
  };
  switch (schedule.type) {
    case 'once': {
      const t = new Date(schedule.datetime).getTime();
      return Number.isFinite(t) && t > from ? t : null;
    }
    case 'interval': {
      const mins = Math.max(1, Number(schedule.minutes) || 60);
      return from + mins * 60_000;
    }
    case 'daily': {
      const d = at(schedule.time, from);
      if (d.getTime() <= from) d.setTime(d.getTime() + DAY);
      return d.getTime();
    }
    case 'weekly': {
      const days = (schedule.days || []).map(Number).filter((n) => n >= 0 && n <= 6);
      if (!days.length) return null;
      for (let i = 0; i < 8; i++) {
        const d = at(schedule.time, from + i * DAY);
        if (days.includes(d.getDay()) && d.getTime() > from) return d.getTime();
      }
      return null;
    }
    default: return null;
  }
}

export const STEP_TYPES = ['tool', 'script', 'ai', 'delay'];

export class TaskManager {
  constructor({ db, registry, audit, getBrain }) {
    this.db = db;
    this.registry = registry;
    this.audit = audit;
    this.getBrain = getBrain;
    this.running = new Set();
    this.timer = null;
    this.listeners = new Set();
  }

  on(fn) { this.listeners.add(fn); }
  emit(evt, data) { for (const fn of this.listeners) fn(evt, data); }

  parse(row) {
    return row && { ...row, steps: JSON.parse(row.steps), schedule: row.schedule ? JSON.parse(row.schedule) : null, enabled: Boolean(row.enabled), running: this.running.has(row.id) };
  }

  list() { return this.db.all('SELECT * FROM automations ORDER BY name').map((r) => this.parse(r)); }
  get(id) { return this.parse(this.db.get('SELECT * FROM automations WHERE id = ?', [id])); }
  findByName(name) {
    const q = String(name).toLowerCase();
    return this.list().find((a) => a.name.toLowerCase() === q) || this.list().find((a) => a.name.toLowerCase().includes(q)) || null;
  }

  validateSteps(steps) {
    if (!Array.isArray(steps) || !steps.length || steps.length > 30) throw new Error('Une automatisation contient de 1 à 30 étapes');
    for (const s of steps) {
      if (!STEP_TYPES.includes(s.type)) throw new Error(`Type d'étape inconnu : ${s.type}`);
      if (s.type === 'tool') {
        const t = this.registry.get(s.tool);
        if (!t) throw new Error(`Outil inconnu : ${s.tool}`);
        if (['run_powershell'].includes(s.tool)) throw new Error('Les commandes libres sont interdites dans les automatisations');
      }
      if (s.type === 'script' && !s.script) throw new Error('Étape script : nom manquant');
      if (s.type === 'ai' && !String(s.prompt || '').trim()) throw new Error('Étape IA : consigne manquante');
      if (s.type === 'delay' && !(Number(s.seconds) > 0 && Number(s.seconds) <= 3600)) throw new Error('Pause : 1 à 3600 secondes');
    }
  }

  save({ id, name, description = '', steps, schedule = null, enabled = true }) {
    this.validateSteps(steps);
    if (!name || name.length > 80) throw new Error('Nom invalide');
    const next = enabled ? computeNextRun(schedule) : null;
    const t = Date.now();
    if (id) {
      this.db.run('UPDATE automations SET name = ?, description = ?, steps = ?, schedule = ?, enabled = ?, next_run_at = ?, updated_at = ? WHERE id = ?',
        [name, description, JSON.stringify(steps), schedule ? JSON.stringify(schedule) : null, enabled ? 1 : 0, next, t, id]);
    } else {
      const r = this.db.run('INSERT INTO automations (name, description, steps, schedule, enabled, next_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [name, description, JSON.stringify(steps), schedule ? JSON.stringify(schedule) : null, enabled ? 1 : 0, next, t, t]);
      id = Number(r.lastInsertRowid);
    }
    const a = this.get(id);
    this.emit('changed', a);
    return a;
  }

  delete(id) { this.db.run('DELETE FROM automations WHERE id = ?', [id]); this.emit('changed', { id, deleted: true }); }

  runs(id = null, limit = 30) {
    return id
      ? this.db.all('SELECT r.*, a.name FROM automation_runs r LEFT JOIN automations a ON a.id = r.automation_id WHERE automation_id = ? ORDER BY r.id DESC LIMIT ?', [id, limit])
      : this.db.all('SELECT r.*, a.name FROM automation_runs r LEFT JOIN automations a ON a.id = r.automation_id ORDER BY r.id DESC LIMIT ?', [limit]);
  }

  /**
   * Exécute une automatisation. Les automatisations ont été créées et validées par l'utilisateur :
   * leurs étapes sont pré-approuvées (preApproved), sauf origine IA directe.
   */
  async run(id, { trigger = 'manual', session, preApproved = true } = {}) {
    const a = this.get(id);
    if (!a) throw new Error('Automatisation introuvable');
    if (this.running.has(id)) throw new Error('Déjà en cours d\'exécution');
    this.running.add(id);
    const runId = Number(this.db.run('INSERT INTO automation_runs (automation_id, trigger, status, started_at) VALUES (?, ?, ?, ?)', [id, trigger, 'running', Date.now()]).lastInsertRowid);
    this.emit('run', { id, runId, status: 'running' });
    const log = [];
    let status = 'success';
    const ctxSession = session || { deviceId: 'automation', permissions: ['chat', 'system', 'apps', 'files', 'terminal', 'remote', 'automation'], kind: 'automation' };
    try {
      for (const [i, step] of a.steps.entries()) {
        const label = `#${i + 1} ${step.type}${step.tool ? `:${step.tool}` : ''}${step.script ? `:${step.script}` : ''}`;
        try {
          let out;
          if (step.type === 'delay') {
            await new Promise((r) => setTimeout(r, Number(step.seconds) * 1000));
            out = `pause ${step.seconds}s`;
          } else if (step.type === 'tool') {
            out = await this.registry.execute(step.tool, step.args || {}, { origin: 'automation', session: ctxSession, preApproved });
          } else if (step.type === 'script') {
            out = await this.registry.execute('run_script', { name: step.script, params: step.params || {} }, { origin: 'automation', session: ctxSession, preApproved });
          } else if (step.type === 'ai') {
            out = await this.getBrain().runOnce(step.prompt, { session: ctxSession, origin: 'automation' });
          }
          const text = typeof out === 'string' ? out : JSON.stringify(out, (k, v) => (k === '_image' ? undefined : v));
          log.push(`✔ ${label} → ${text.slice(0, 1500)}`);
          if (out && out.rejected) { status = 'failed'; break; }
        } catch (e) {
          log.push(`✖ ${label} → ${e.message}`);
          if (!step.continueOnError) { status = 'failed'; break; }
          status = 'partial';
        }
      }
    } finally {
      this.running.delete(id);
      const t = Date.now();
      this.db.run('UPDATE automation_runs SET status = ?, output = ?, finished_at = ? WHERE id = ?', [status, log.join('\n').slice(0, 20_000), t, runId]);
      const nextRun = a.enabled ? computeNextRun(a.schedule, t) : null;
      this.db.run('UPDATE automations SET last_run_at = ?, next_run_at = ? WHERE id = ?', [t, a.schedule?.type === 'once' ? null : nextRun, id]);
      this.audit.log({ action: 'automation.run', origin: trigger, details: { name: a.name, status }, status: status === 'success' ? 'ok' : 'error' });
      this.emit('run', { id, runId, status });
    }
    return { status, log };
  }

  start() {
    this.tick();
    this.timer = setInterval(() => this.tick(), 20_000);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); }

  tick() {
    const due = this.db.all('SELECT id FROM automations WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?', [Date.now()]);
    for (const { id } of due) {
      if (this.running.has(id)) continue;
      this.run(id, { trigger: 'schedule' }).catch(() => {});
    }
  }
}
