// Choix des modèles et du routage par commande (vocale ou texte). Les clés API ne sont jamais exposées.
import { PROVIDER_IDS } from '../core/ai-manager.js';

const norm = (s) => String(s).toLowerCase();
const tokens = (q) => norm(q).split(/[\s\-_/:]+/).filter(Boolean);

/** Trouve un modèle par nom approximatif : identifiant exact, puis tous les mots présents. */
export function matchModel(models, query) {
  const q = norm(query).trim();
  const exact = models.find((m) => norm(m.id) === q);
  if (exact) return { model: exact };
  const toks = tokens(q);
  let hits = models.filter((m) => toks.every((t) => norm(`${m.id} ${m.name || ''}`).includes(t)));
  if (hits.length > 1) {
    const pre = hits.filter((m) => norm(m.id).startsWith(q));
    if (pre.length) hits = pre;
  }
  if (hits.length > 1) {
    // « gemini-2.5-flash » avant « gemini-2.5-flash-lite » : le plus court l'emporte seulement s'il est le préfixe de tous les autres
    const shortest = hits.reduce((a, b) => (b.id.length < a.id.length ? b : a));
    if (hits.every((m) => m.id.startsWith(shortest.id))) hits = [shortest];
  }
  if (hits.length === 1) return { model: hits[0] };
  return { candidates: hits.slice(0, 8).map((m) => m.id) };
}

export function register(registry, { ai, settings }) {
  registry.register({
    name: 'ai_status',
    title: 'État des IA',
    description: 'Indique quels fournisseurs d\'IA (Groq, Google Gemini, FreeModel) sont configurés, le modèle actuel de chacun, le fournisseur principal/secondaire et le modèle de vision.',
    permission: 'chat',
    risk: 'read',
    handler: async () => {
      const o = ai.overview();
      return { ok: true, primary: o.primary, secondary: o.secondary, fallback: o.fallback, vision_model: settings.get('vision').model || `(modèle Gemini par défaut : ${o.providers.find((p) => p.id === 'google')?.model || 'aucun'})`, providers: o.providers.map((p) => ({ id: p.id, label: p.label, model: p.model, has_key: p.hasKey, enabled: p.enabled, state: p.status?.state })) };
    },
  });

  registry.register({
    name: 'ai_list_models',
    title: 'Lister les modèles',
    description: 'Lister les modèles disponibles chez un fournisseur (filtrer avec `query`, ex. « flash », « llama »).',
    permission: 'chat',
    timeoutMs: 30_000,
    parameters: { type: 'object', properties: { provider: { type: 'string', enum: PROVIDER_IDS }, query: { type: 'string', maxLength: 60 } }, required: ['provider'], additionalProperties: false },
    risk: 'read',
    handler: async ({ provider, query }) => {
      let models = await ai.listModels(provider);
      if (query) { const t = tokens(query); models = models.filter((m) => t.every((x) => norm(m.id).includes(x))); }
      return { ok: true, provider, count: models.length, models: models.slice(0, 40).map((m) => m.id) };
    },
  });

  registry.register({
    name: 'ai_set_model',
    title: 'Choisir un modèle',
    description: 'Choisir le modèle utilisé par un fournisseur (groq, google, freemodel) ou le modèle de vision (target="vision", modèle Gemini). Le nom peut être approximatif (« gemini flash », « llama 70b »). Si plusieurs modèles correspondent, la liste des candidats est renvoyée : demande à l\'utilisateur lequel choisir.',
    permission: 'settings',
    timeoutMs: 30_000,
    parameters: { type: 'object', properties: { target: { type: 'string', enum: [...PROVIDER_IDS, 'vision'] }, model: { type: 'string', maxLength: 120 } }, required: ['target', 'model'], additionalProperties: false },
    risk: 'write',
    summary: (a) => `Utiliser le modèle « ${a.model} » pour ${a.target === 'vision' ? 'la vision' : a.target}`,
    handler: async ({ target, model }) => {
      const provider = target === 'vision' ? 'google' : target;
      const models = await ai.listModels(provider, { refresh: true });
      const m = matchModel(models, model);
      if (!m.model) return { ok: false, error: m.candidates.length ? 'Plusieurs modèles correspondent' : `Aucun modèle ne correspond à « ${model} »`, candidates: m.candidates };
      if (target === 'vision') settings.update('vision', { model: m.model.id });
      else ai.configure(provider, { model: m.model.id });
      return { ok: true, target, model: m.model.id };
    },
  });

  registry.register({
    name: 'ai_set_routing',
    title: 'Choisir le fournisseur principal',
    description: 'Choisir le fournisseur d\'IA principal, le secondaire et le basculement automatique.',
    permission: 'settings',
    parameters: { type: 'object', properties: { primary: { type: 'string', enum: PROVIDER_IDS }, secondary: { type: 'string', enum: PROVIDER_IDS }, fallback: { type: 'boolean' } }, additionalProperties: false },
    risk: 'write',
    summary: (a) => `Fournisseur IA : ${[a.primary && `principal ${a.primary}`, a.secondary && `secondaire ${a.secondary}`, a.fallback !== undefined && `basculement ${a.fallback ? 'activé' : 'désactivé'}`].filter(Boolean).join(', ')}`,
    handler: async (a) => {
      if (a.primary && !ai.secrets.has(`ai.${a.primary}`)) return { ok: false, error: `Aucune clé API configurée pour ${a.primary}` };
      ai.setRouting(a);
      const o = ai.overview();
      return { ok: true, primary: o.primary, secondary: o.secondary, fallback: o.fallback };
    },
  });
}
