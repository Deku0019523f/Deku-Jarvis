// Gestionnaire multi-IA : configuration indépendante par fournisseur, liste des modèles,
// tests de connexion, fournisseur principal / secondaire et basculement automatique.
import { GroqProvider } from '../providers/groq.js';
import { GoogleProvider } from '../providers/google.js';
import { FreeModelProvider } from '../providers/freemodel.js';

export const PROVIDER_IDS = ['groq', 'google', 'freemodel'];
const LABELS = { groq: 'Groq', google: 'Google Gemini', freemodel: 'FreeModel' };

export class AIManager {
  constructor({ settings, secrets, db }) {
    this.settings = settings;
    this.secrets = secrets;
    this.db = db;
    this.status = Object.fromEntries(PROVIDER_IDS.map((id) => [id, { state: 'unknown', lastOkAt: null, lastError: null, lastErrorAt: null, latencyMs: null }]));
    this.modelCache = new Map();
    const cfg = (id) => () => this.settings.get('ai').providers[id];
    const key = (id) => () => this.secrets.get(`ai.${id}`);
    this.providers = {
      groq: new GroqProvider({ getConfig: cfg('groq'), getKey: key('groq') }),
      google: new GoogleProvider({ getConfig: cfg('google'), getKey: key('google') }),
      freemodel: new FreeModelProvider({ getConfig: cfg('freemodel'), getKey: key('freemodel') }),
    };
  }

  get(id) {
    const p = this.providers[id];
    if (!p) throw Object.assign(new Error(`Fournisseur inconnu : ${id}`), { status: 404 });
    return p;
  }

  /** Vue publique (jamais la clé complète). */
  overview() {
    const ai = this.settings.get('ai');
    return {
      primary: ai.primary, secondary: ai.secondary, fallback: ai.fallback, temperature: ai.temperature, maxToolRounds: ai.maxToolRounds,
      providers: PROVIDER_IDS.map((id) => ({
        id, label: LABELS[id], ...ai.providers[id],
        hasKey: this.secrets.has(`ai.${id}`), keyPreview: this.secrets.masked(`ai.${id}`),
        status: this.status[id],
      })),
      errors: this.db.all('SELECT * FROM provider_errors ORDER BY id DESC LIMIT 30'),
    };
  }

  setKey(id, key) {
    this.get(id);
    this.secrets.set(`ai.${id}`, key?.trim() || null);
    this.modelCache.delete(id);
    this.status[id] = { ...this.status[id], state: 'unknown', lastError: null };
  }

  configure(id, patch) {
    this.get(id);
    const allowed = {};
    if (patch.model !== undefined) allowed.model = String(patch.model).slice(0, 120);
    if (patch.enabled !== undefined) allowed.enabled = Boolean(patch.enabled);
    if (patch.baseUrl !== undefined) {
      const u = new URL(patch.baseUrl);
      if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw new Error('L\'URL de base doit être en HTTPS');
      allowed.baseUrl = u.href.replace(/\/+$/, '');
    }
    const ai = this.settings.get('ai');
    this.settings.update('ai', { providers: { ...ai.providers, [id]: { ...ai.providers[id], ...allowed } } });
    this.modelCache.delete(id);
    return this.overview();
  }

  setRouting({ primary, secondary, fallback, temperature, maxToolRounds }) {
    const patch = {};
    if (primary !== undefined) { this.get(primary); patch.primary = primary; }
    if (secondary !== undefined) { if (secondary) this.get(secondary); patch.secondary = secondary || null; }
    if (fallback !== undefined) patch.fallback = Boolean(fallback);
    if (temperature !== undefined) patch.temperature = Math.max(0, Math.min(1.5, Number(temperature)));
    if (maxToolRounds !== undefined) patch.maxToolRounds = Math.max(1, Math.min(20, Number(maxToolRounds)));
    this.settings.update('ai', patch);
    return this.overview();
  }

  async listModels(id, { refresh = false } = {}) {
    const c = this.modelCache.get(id);
    if (c && !refresh && c.expires > Date.now()) return c.models;
    try {
      const models = await this.get(id).listModels();
      this.modelCache.set(id, { models, expires: Date.now() + 10 * 60_000 });
      this.markOk(id);
      return models;
    } catch (e) {
      this.markError(id, e);
      throw e;
    }
  }

  async test(id) {
    try {
      const r = await this.get(id).test();
      this.markOk(id, r.latencyMs);
      return r;
    } catch (e) {
      this.markError(id, e);
      return { ok: false, error: e.message };
    }
  }

  markOk(id, latencyMs = null) {
    this.status[id] = { ...this.status[id], state: 'ok', lastOkAt: Date.now(), latencyMs: latencyMs ?? this.status[id].latencyMs };
  }

  markError(id, e, model = null) {
    this.status[id] = { ...this.status[id], state: 'error', lastError: e.message, lastErrorAt: Date.now() };
    this.db.run('INSERT INTO provider_errors (provider, model, message, ts) VALUES (?, ?, ?, ?)', [id, model, String(e.message).slice(0, 1000), Date.now()]);
    this.db.run('DELETE FROM provider_errors WHERE id NOT IN (SELECT id FROM provider_errors ORDER BY id DESC LIMIT 200)');
  }

  /** Ordre d'essai : principal puis secondaire (si basculement actif), fournisseurs activés et configurés. */
  chain() {
    const ai = this.settings.get('ai');
    const order = [ai.primary];
    if (ai.fallback && ai.secondary && ai.secondary !== ai.primary) order.push(ai.secondary);
    if (ai.fallback) for (const id of PROVIDER_IDS) if (!order.includes(id)) order.push(id);
    return order.filter((id) => ai.providers[id]?.enabled && ai.providers[id]?.model && this.secrets.has(`ai.${id}`));
  }

  /**
   * Génère une réponse en streaming avec basculement automatique.
   * Le basculement n'a lieu que si aucun texte n'a encore été transmis (pas de réponse mélangée).
   * @returns {Promise<{content:string, toolCalls:Array, provider:string, model:string, usage:any}>}
   */
  async generate({ messages, tools, signal, onText, onProvider }) {
    const chain = this.chain();
    if (!chain.length) {
      throw Object.assign(new Error('Aucun fournisseur IA configuré. Ajoutez une clé API et choisissez un modèle dans Paramètres → IA.'), { status: 412 });
    }
    const ai = this.settings.get('ai');
    const errors = [];
    for (const id of chain) {
      const provider = this.providers[id];
      const model = ai.providers[id].model;
      let content = '';
      let toolCalls = [];
      let usage = null;
      let streamed = false;
      const attempt = async (withTools) => {
        content = ''; toolCalls = []; usage = null;
        onProvider?.({ provider: id, model });
        const t0 = Date.now();
        for await (const ev of provider.stream({ model, messages, tools: withTools ? tools : undefined, temperature: ai.temperature, signal })) {
          if (ev.type === 'text') { content += ev.text; streamed = true; onText?.(ev.text); }
          else if (ev.type === 'tool_calls') toolCalls = ev.calls;
          else if (ev.type === 'done') usage = ev.usage;
        }
        this.markOk(id, Date.now() - t0);
      };
      try {
        try {
          await attempt(true);
        } catch (e) {
          // Modèle sans support des outils (fréquent sur FreeModel) : nouvelle tentative sans outils
          if (!streamed && tools?.length && /tool|function/i.test(e.message) && e.status === 400) await attempt(false);
          else throw e;
        }
        return { content, toolCalls, provider: id, model, usage };
      } catch (e) {
        if (signal?.aborted || e.name === 'AbortError') throw Object.assign(new Error('Réponse interrompue'), { name: 'AbortError' });
        this.markError(id, e, model);
        errors.push(`${LABELS[id]} : ${e.message}`);
        if (streamed) throw e;
      }
    }
    throw Object.assign(new Error(`Tous les fournisseurs ont échoué.\n${errors.join('\n')}`), { status: 502 });
  }

  /** Appel direct à un fournisseur précis (ex. vision Gemini), sans basculement : renvoie le texte complet. */
  async generateWith(id, { model, messages, json = false, temperature = 0.2, signal }) {
    const provider = this.get(id);
    if (!this.secrets.has(`ai.${id}`)) throw Object.assign(new Error(`${LABELS[id]} : clé API non configurée (Paramètres → IA)`), { status: 412 });
    const m = model || this.settings.get('ai').providers[id].model;
    if (!m) throw Object.assign(new Error(`${LABELS[id]} : aucun modèle choisi`), { status: 412 });
    let text = '';
    const t0 = Date.now();
    try {
      for await (const ev of provider.stream({ model: m, messages, temperature, signal, json })) if (ev.type === 'text') text += ev.text;
      this.markOk(id, Date.now() - t0);
    } catch (e) {
      if (signal?.aborted || e.name === 'AbortError') throw Object.assign(new Error('Interrompu'), { name: 'AbortError' });
      this.markError(id, e, m);
      throw e;
    }
    return { text, model: m, provider: id };
  }

  /** Vérifie qu'un modèle répond réellement (la liste du fournisseur contient parfois des modèles indisponibles pour cette clé). */
  async testModel(id, model) {
    const t0 = Date.now();
    try {
      const r = await this.generateWith(id, { model, messages: [{ role: 'user', content: 'Réponds uniquement : OK' }], temperature: 0, signal: AbortSignal.timeout(25_000) });
      return { ok: true, latencyMs: Date.now() - t0, reply: r.text.trim().slice(0, 40) };
    } catch (e) {
      return { ok: false, error: String(e.message || e).slice(0, 300) };
    }
  }

  supportsVision(providerId, model) {
    return this.providers[providerId]?.supportsVision(model) ?? false;
  }
}
