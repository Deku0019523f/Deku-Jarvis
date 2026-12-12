// DEKU VISION — service de capture : consentement, captures (écran / fenêtre), masquage des zones
// sensibles, détection de changement, historique texte, surveillance périodique et arrêt d'urgence.
import { EventEmitter } from 'node:events';
import { getAgents } from '../platform/agent.js';
import { VisionEngine } from './engine.js';

export class VisionError extends Error {
  constructor(message, status = 400) { super(message); this.name = 'VisionError'; this.status = status; }
}

export function compareSignatures(a, b) {
  if (!a || !b || a.length !== b.length) return { changed: 1, mean: 255, stale: true };
  let diff = 0; let sum = 0;
  for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); sum += d; if (d > 24) diff++; }
  const changed = diff / a.length;
  const mean = sum / a.length;
  return { changed, mean, stale: changed > 0.12 || mean > 8 };
}

export class VisionService extends EventEmitter {
  constructor({ db, settings, audit, confirmations, ai }) {
    super();
    this.db = db; this.settings = settings; this.audit = audit; this.confirmations = confirmations; this.ai = ai;
    this.engine = new VisionEngine({ ai, settings });
    this.temp = 0; // autorisation ponctuelle (confirmée pour une seule demande), jamais persistée
    this.enabled = false; // autorisation explicite, jamais persistée : retombe à false au redémarrage
    this.enabledAt = null;
    this.mode = 'off'; // off | once | watch | stream
    this.watch = null;
    this.connection = { state: 'unknown', error: null };
    this.lastRegion = null;
    this.lastAnalysis = null;
    this.aborters = new Set();
    this.stopHooks = new Set();
  }

  cfg() { return this.settings.get('vision'); }
  get authorized() { return this.enabled || this.temp > 0; }
  canUpload() { return (this.enabled && this.cfg().allowProviderUpload === true) || this.temp > 0; }
  /** Exécute `fn` avec une autorisation ponctuelle (la confirmation de l'utilisateur vient d'être obtenue). */
  async withTemp(fn) { this.temp += 1; try { return await fn(); } finally { this.temp -= 1; } }
  emitEvent(name, data) { this.emit('event', name, data); }

  status() {
    const c = this.cfg();
    return {
      enabled: this.enabled, enabledAt: this.enabledAt, mode: this.mode, allowProviderUpload: c.allowProviderUpload,
      connection: this.connection, region: this.lastRegion, lastAnalysis: this.lastAnalysis,
      watch: this.watch ? { until: this.watch.until, intervalSec: this.watch.intervalSec } : null,
      busy: this.aborters.size > 0,
    };
  }

  // ---------- Consentement ----------
  enable({ allowProviderUpload, deviceId = null, origin = 'user' }) {
    this.enabled = true;
    this.enabledAt = Date.now();
    this.settings.update('vision', { allowProviderUpload: allowProviderUpload === true });
    this.audit.log({ action: 'vision.enable', origin, deviceId, details: { allowProviderUpload: allowProviderUpload === true } });
    this.emitEvent('state', this.status());
    return this.status();
  }

  disable({ deviceId = null, origin = 'user' } = {}) {
    this.stopActivity('désactivée');
    this.enabled = false;
    this.enabledAt = null;
    this.settings.update('vision', { allowProviderUpload: false });
    this.audit.log({ action: 'vision.disable', origin, deviceId });
    this.emitEvent('state', this.status());
    return this.status();
  }

  requireEnabled() {
    if (!this.authorized) throw new VisionError('La vision est désactivée. Activez-la depuis la page DEKU VISION (autorisation explicite).', 403);
  }

  // ---------- Arrêt d'urgence ----------
  stopActivity(reason) {
    for (const c of this.aborters) c.abort();
    this.aborters.clear();
    this.stopWatch();
    for (const fn of this.stopHooks) { try { fn(); } catch { /* ignore */ } }
    this.mode = 'off';
    return reason;
  }

  emergencyStop({ deviceId = null, origin = 'user' } = {}) {
    this.stopActivity('arrêt d\'urgence');
    this.confirmations.cancelAll('emergency_stop');
    this.enabled = false;
    this.enabledAt = null;
    this.settings.update('vision', { allowProviderUpload: false });
    // relâche d'éventuels boutons de souris restés enfoncés
    const input = getAgents().input;
    for (const b of ['left', 'right', 'middle']) input.send('button', { button: b, action: 'up' }, 2000).catch(() => {});
    this.audit.log({ action: 'vision.emergency_stop', origin, deviceId, status: 'ok' });
    this.emitEvent('state', this.status());
    this.emitEvent('stopped', { at: Date.now() });
    return this.status();
  }

  /** Contrôleur d'abandon relié à l'arrêt d'urgence. */
  newAbort(parent) {
    const c = new AbortController();
    this.aborters.add(c);
    if (parent) parent.addEventListener('abort', () => c.abort(), { once: true });
    c.signal.addEventListener('abort', () => this.aborters.delete(c), { once: true });
    return { signal: c.signal, done: () => this.aborters.delete(c) };
  }

  // ---------- Écrans et fenêtres ----------
  async monitors() { return getAgents().capture.send('screens', {}, 10_000); }
  async windows() { return getAgents().capture.send('windows', {}, 10_000); }

  /** Gestion de fenêtres par morceau de titre (focus, réduire, agrandir, restaurer, fermer). */
  async windowAction(title, action) {
    const q = String(title).toLowerCase();
    const wins = (await this.windows()).filter((w) => w.title.toLowerCase().includes(q));
    if (!wins.length) throw new VisionError(`Aucune fenêtre ne correspond à « ${title} »`, 404);
    const w = wins.find((x) => x.foreground) || wins[0];
    if (this.cfg().maskSensitive && this.isSensitiveTitle(w.title) && action !== 'minimize') throw new VisionError(`Fenêtre protégée (« ${w.title} »)`, 403);
    await getAgents().input.send('window', { hwnd: w.hwnd, action }, 8000);
    return { title: w.title, action };
  }

  patterns() {
    return String(this.cfg().sensitivePatterns || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  }

  isSensitiveTitle(title) {
    const t = String(title || '').toLowerCase();
    return this.patterns().some((p) => t.includes(p));
  }

  async region({ monitor = 0, hwnd = null }) {
    if (hwnd) {
      const [x, y, w, h] = String(await getAgents().capture.send('windowRect', { hwnd }, 8000)).split(',').map(Number);
      return { x, y, w, h };
    }
    const screens = await this.monitors();
    const m = screens.find((s) => s.index === monitor) || screens.find((s) => s.primary) || screens[0];
    if (!m) throw new VisionError('Aucun écran détecté');
    return { x: m.x, y: m.y, w: m.width, h: m.height };
  }

  /**
   * Capture masquée. Les fenêtres dont le titre correspond aux motifs sensibles sont noircies
   * (gestionnaires de mots de passe, banque…) avant toute transmission ou affichage.
   */
  async capture({ monitor = 0, hwnd = null, maxWidth, quality } = {}) {
    const c = this.cfg();
    const region = await this.region({ monitor, hwnd });
    let masks = [];
    let maskedTitles = [];
    if (c.maskSensitive) {
      const wins = await this.windows();
      const target = hwnd && wins.find((w) => w.hwnd === hwnd);
      if (target && this.isSensitiveTitle(target.title)) throw new VisionError(`Fenêtre protégée (« ${target.title} ») : capture refusée.`, 403);
      const sens = wins.filter((w) => !w.minimized && this.isSensitiveTitle(w.title));
      masks = sens.flatMap((w) => [w.x, w.y, w.width, w.height]);
      maskedTitles = sens.map((w) => w.title);
    }
    const t0 = Date.now();
    let f;
    try {
      f = await getAgents().capture.send('vcapture', {
        x: region.x, y: region.y, w: region.w, h: region.h, maxWidth: maxWidth || c.maxWidth, quality: quality || c.quality, masks, cursor: true,
      }, 15_000);
    } catch (e) {
      this.connection = { state: 'error', error: e.message };
      this.emitEvent('state', this.status());
      throw e;
    }
    this.connection = { state: 'ok', error: null };
    const real = { x: f.regionX, y: f.regionY, w: f.regionWidth, h: f.regionHeight };
    this.lastRegion = { ...real, monitor, hwnd, imageWidth: f.width, imageHeight: f.height };
    return {
      buffer: Buffer.from(f.jpeg, 'base64'), base64: f.jpeg, width: f.width, height: f.height, region: real, monitor, hwnd,
      sig: Buffer.from(f.sig, 'base64'), masked: f.masked, maskedTitles, captureMs: Date.now() - t0, ts: Date.now(),
    };
  }

  /** L'écran a-t-il changé de façon significative depuis l'analyse (signature de la même zone) ? */
  async staleness(frame) {
    const sig = Buffer.from(await getAgents().capture.send('signature', { x: frame.region.x, y: frame.region.y, w: frame.region.w, h: frame.region.h }, 8000), 'base64');
    return compareSignatures(frame.sig, sig);
  }

  // ---------- Analyse ----------
  async analyze(frame, { question, signal } = {}) {
    if (!this.canUpload()) throw new VisionError('L\'envoi des captures à Google Gemini n\'est pas autorisé.', 403);
    const d = await this.engine.describe({ frame, question, signal });
    return { ...d, ts: Date.now(), width: frame.region.w, height: frame.region.h };
  }

  record({ kind, goal = null, summary, detail = null, provider = null, model = null, width = null, height = null, origin = 'user' }) {
    if (!this.cfg().saveHistory) return null;
    const r = this.db.run('INSERT INTO vision_analyses (ts, kind, goal, summary, detail, provider, model, width, height, origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [Date.now(), kind, goal, String(summary || '').slice(0, 2000), detail ? JSON.stringify(detail).slice(0, 20_000) : null, provider, model, width, height, origin]);
    const row = this.db.get('SELECT * FROM vision_analyses WHERE id = ?', [Number(r.lastInsertRowid)]);
    this.lastAnalysis = { id: row.id, ts: row.ts, kind: row.kind, summary: row.summary };
    this.emitEvent('analysis', this.parseRow(row));
    return row.id;
  }

  parseRow(r) { return { ...r, detail: r.detail ? JSON.parse(r.detail) : null }; }
  history(limit = 40) { return this.db.all('SELECT * FROM vision_analyses ORDER BY id DESC LIMIT ?', [limit]).map((r) => this.parseRow(r)); }
  clearHistory() { this.db.run('DELETE FROM vision_analyses'); this.lastAnalysis = null; }

  // ---------- Surveillance périodique ----------
  startWatch({ minutes = 10, intervalSec, monitor = 0, hwnd = null, deviceId = null, origin = 'user' }) {
    this.requireEnabled();
    this.stopWatch();
    const iv = Math.max(10, Math.min(600, Number(intervalSec) || this.cfg().watchIntervalSec));
    const until = Date.now() + Math.max(1, Math.min(120, Number(minutes) || 10)) * 60_000;
    this.watch = { until, intervalSec: iv, monitor, hwnd, timer: null, lastSig: null, running: false };
    this.mode = 'watch';
    this.audit.log({ action: 'vision.watch_start', origin, deviceId, details: { minutes, intervalSec: iv } });
    const tick = async () => {
      const w = this.watch;
      if (!w) return;
      if (Date.now() >= w.until || !this.authorized) { this.stopWatch(); this.mode = 'off'; this.emitEvent('state', this.status()); return; }
      if (!w.running) {
        w.running = true;
        try {
          const frame = await this.capture({ monitor: w.monitor, hwnd: w.hwnd });
          const cmp = compareSignatures(w.lastSig, frame.sig);
          this.emitEvent('frame', { frame });
          if (!w.lastSig || cmp.stale) {
            w.lastSig = frame.sig;
            if (this.canUpload()) {
              const d = await this.analyze(frame);
              this.record({ kind: 'watch', summary: d.summary, detail: d, provider: d.provider, model: d.model, width: d.width, height: d.height, origin: 'watch' });
            }
          }
        } catch (e) {
          this.emitEvent('error', { message: e.message });
        } finally { if (this.watch === w) w.running = false; }
      }
      if (this.watch === w) w.timer = setTimeout(tick, w.intervalSec * 1000);
    };
    this.watch.timer = setTimeout(tick, 100);
    this.emitEvent('state', this.status());
    return this.status();
  }

  stopWatch() {
    if (this.watch) { clearTimeout(this.watch.timer); this.watch = null; if (this.mode === 'watch') this.mode = 'off'; }
  }
}
