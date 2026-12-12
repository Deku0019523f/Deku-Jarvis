// Registre des outils (liste blanche) + exécuteur unique.
// Toute action — demandée par l'IA, par un bouton du dashboard ou par une automatisation —
// passe ici : contrôle de permission, validation des paramètres, confirmation, journalisation.
import { validate } from '../security/validate.js';

export class ToolError extends Error {
  constructor(message, status = 400) { super(message); this.name = 'ToolError'; this.status = status; }
}

export class ToolRegistry {
  constructor({ settings, audit, confirmations }) {
    this.tools = new Map();
    this.settings = settings;
    this.audit = audit;
    this.confirmations = confirmations;
  }

  register(def) {
    if (!/^[a-z][a-z0-9_]{1,48}$/.test(def.name)) throw new Error(`Nom d'outil invalide : ${def.name}`);
    if (this.tools.has(def.name)) throw new Error(`Outil déjà enregistré : ${def.name}`);
    this.tools.set(def.name, {
      risk: 'read', ai: true, timeoutMs: 60_000,
      parameters: { type: 'object', properties: {}, additionalProperties: false },
      ...def,
    });
  }

  unregister(name) { return this.tools.delete(name); }

  get(name) { return this.tools.get(name); }

  isAvailable(tool, session) {
    if (typeof tool.available === 'function' && !tool.available()) return false;
    if (session && tool.permission && !session.permissions.includes(tool.permission)) return false;
    return true;
  }

  /** Définitions envoyées au modèle (format OpenAI « tools »). */
  forAI(session) {
    return [...this.tools.values()]
      .filter((t) => t.ai && this.isAvailable(t, session))
      .map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: stripInternal(t.parameters) } }));
  }

  /** Catalogue pour l'interface (générateur d'automatisations). */
  catalog(session) {
    return [...this.tools.values()].filter((t) => this.isAvailable(t, session)).map((t) => ({
      name: t.name, description: t.description, permission: t.permission, parameters: stripInternal(t.parameters),
      risk: typeof t.risk === 'function' ? 'variable' : t.risk,
    }));
  }

  riskOf(tool, args) {
    return typeof tool.risk === 'function' ? tool.risk(args) : tool.risk;
  }

  needsConfirmation(risk) {
    const level = this.settings.get('security').confirmationLevel;
    return risk === 'sensitive' || (level === 'strict' && risk === 'write');
  }

  /**
   * @param {string} name
   * @param {object} rawArgs
   * @param {{origin:'ai'|'user'|'automation', session:object, confirmed?:boolean, signal?:AbortSignal, onStatus?:Function}} ctx
   */
  async execute(name, rawArgs, ctx) {
    const tool = this.tools.get(name);
    const deviceId = ctx.session?.deviceId ?? null;
    if (!tool) throw new ToolError(`Outil inconnu ou non autorisé : ${name}`, 404);
    if (ctx.origin === 'ai' && !tool.ai) throw new ToolError(`L'outil ${name} n'est pas accessible à l'IA`, 403);
    if (!this.isAvailable(tool, null)) throw new ToolError(`L'outil ${name} est désactivé`, 403);
    if (tool.permission && ctx.session && !ctx.session.permissions.includes(tool.permission)) {
      this.audit.log({ action: `tool.${name}`, origin: ctx.origin, deviceId, details: 'permission refusée', status: 'denied' });
      throw new ToolError(`Cet appareil n'a pas la permission « ${tool.permission} »`, 403);
    }
    const args = validate(tool.parameters, rawArgs || {});
    if (tool.check) await tool.check(args); // validations métier (chemins, etc.) avant confirmation
    const risk = this.riskOf(tool, args);
    const summary = tool.summary ? tool.summary(args) : `${name} ${JSON.stringify(args)}`;

    if (this.needsConfirmation(risk)) {
      const preApproved = (ctx.origin === 'user' && ctx.confirmed === true) || (ctx.origin === 'automation' && ctx.preApproved === true);
      if (!preApproved) {
        if (ctx.origin === 'user') throw new ToolError('Confirmation requise pour cette action', 428);
        ctx.onStatus?.({ status: 'awaiting_confirmation', summary });
        const ok = await this.confirmations.request({
          tool: name, title: tool.title || name, summary, args, risk, origin: ctx.origin, deviceId, permission: tool.permission,
        });
        if (!ok) {
          this.audit.log({ action: `tool.${name}`, origin: ctx.origin, deviceId, details: summary, status: 'rejected' });
          return { ok: false, rejected: true, message: 'Action refusée ou non confirmée par l\'utilisateur.' };
        }
      }
    }

    ctx.onStatus?.({ status: 'running', summary });
    const started = Date.now();
    try {
      const result = await withTimeout(tool.handler(args, ctx), tool.timeoutMs, name);
      if (risk !== 'read') this.audit.log({ action: `tool.${name}`, origin: ctx.origin, deviceId, details: summary });
      return result ?? { ok: true };
    } catch (e) {
      this.audit.log({ action: `tool.${name}`, origin: ctx.origin, deviceId, details: `${summary} — ${e.message}`, status: 'error' });
      throw e;
    } finally {
      ctx.durationMs = Date.now() - started;
    }
  }
}

function withTimeout(promise, ms, name) {
  let t;
  return Promise.race([
    Promise.resolve(promise).finally(() => clearTimeout(t)),
    new Promise((_, rej) => { t = setTimeout(() => rej(new ToolError(`L'outil ${name} a dépassé le délai`, 504)), ms); }),
  ]);
}

/** Retire les mots-clés internes (allowControl…) avant d'envoyer le schéma au modèle. */
function stripInternal(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(stripInternal);
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'allowControl') continue;
    out[k] = typeof v === 'object' ? stripInternal(v) : v;
  }
  return out;
}
