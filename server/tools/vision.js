// Outils DEKU VISION exposés à Jarvis (et au dashboard). Les images ne sont jamais renvoyées
// au modèle de conversation ni enregistrées : seul le texte de l'analyse Gemini l'est.
export function register(registry, { vision, visionAgent }) {
  const svc = vision;
  const authorizedRisk = (base) => () => (svc.canUpload() ? base : 'sensitive');
  const consentText = 'une capture de votre écran sera envoyée à Google Gemini pour analyse';

  async function resolveWindow(title) {
    if (!title) return null;
    const q = title.toLowerCase();
    const w = (await svc.windows()).find((x) => x.title.toLowerCase().includes(q) && !x.minimized);
    if (!w) throw new Error(`Fenêtre « ${title} » introuvable ou réduite`);
    return w.hwnd;
  }

  const run = (fn) => (svc.canUpload() ? fn() : svc.withTemp(fn));

  registry.register({
    name: 'vision_look',
    title: 'Regarder l\'écran',
    description: 'Regarder l\'écran du PC (ou une fenêtre) et l\'analyser avec Gemini : décrit le contenu, les applications, les fenêtres, les erreurs, les textes et les éléments cliquables. Utiliser `question` pour une question précise (« pourquoi cette erreur ? », « que dois-je faire ensuite ? »).',
    permission: 'remote',
    timeoutMs: 90_000,
    parameters: { type: 'object', properties: { question: { type: 'string', maxLength: 500 }, monitor: { type: 'integer', minimum: 0, maximum: 8, default: 0 }, window_title: { type: 'string', maxLength: 120 } }, additionalProperties: false },
    risk: authorizedRisk('read'),
    summary: (a) => `Regarder l'écran${a.question ? ` (« ${a.question.slice(0, 80)} »)` : ''} — ${consentText}`,
    handler: ({ question, monitor, window_title }, ctx) => run(async () => {
      const { signal, done } = svc.newAbort(ctx?.signal);
      try {
        const hwnd = await resolveWindow(window_title);
        const frame = await svc.capture({ monitor, hwnd });
        const d = await svc.analyze(frame, { question, signal });
        svc.record({ kind: 'look', goal: question || null, summary: d.summary, detail: d, provider: d.provider, model: d.model, width: d.width, height: d.height, origin: ctx?.origin || 'ai' });
        svc.emitEvent('frame', { frame });
        const { provider, model, ts, ...out } = d;
        return { ok: true, resolution: `${frame.region.w}x${frame.region.h}`, masked_windows: frame.maskedTitles.length, ...out, elements: out.elements.map((e) => ({ id: e.id, label: e.label, type: e.type })) };
      } finally { done(); }
    }),
  });

  registry.register({
    name: 'vision_do',
    title: 'Agir sur l\'écran',
    description: 'Accomplir un objectif visuel sur le PC en observant l\'écran : clique, saisit, défile, utilise des raccourcis, gère les fenêtres, en vérifiant le résultat après chaque action (ex. « clique sur le bouton Continuer », « ouvre le menu Paramètres »). Les actions sensibles demandent une confirmation à l\'utilisateur.',
    permission: 'remote',
    timeoutMs: 300_000,
    parameters: { type: 'object', properties: { goal: { type: 'string', maxLength: 500 }, monitor: { type: 'integer', minimum: 0, maximum: 8, default: 0 }, window_title: { type: 'string', maxLength: 120 } }, required: ['goal'], additionalProperties: false },
    risk: authorizedRisk('write'),
    summary: (a) => `Piloter l'écran : « ${a.goal.slice(0, 100)} » — ${consentText}`,
    handler: ({ goal, monitor, window_title }, ctx) => run(async () => {
      const hwnd = await resolveWindow(window_title);
      const r = await visionAgent.run({ goal, monitor, hwnd, origin: ctx?.origin || 'ai', deviceId: ctx?.session?.deviceId, signal: ctx?.signal });
      return { ok: r.ok, finished: r.finished, rejected: r.rejected || undefined, reason: r.reason, steps: r.steps.map((s) => `${s.n}. ${s.status}${s.action ? ` — ${s.action}` : ''}${s.observation ? ` (${s.observation})` : ''}`) };
    }),
  });

  registry.register({
    name: 'vision_list_windows',
    title: 'Lister les fenêtres',
    description: 'Lister les fenêtres ouvertes (titre, application, état). Les fenêtres sensibles (gestionnaire de mots de passe, banque) sont omises.',
    permission: 'remote',
    risk: 'read',
    handler: async () => {
      const wins = await svc.windows();
      return { ok: true, windows: wins.filter((w) => !(svc.cfg().maskSensitive && svc.isSensitiveTitle(w.title))).map(({ hwnd, ...w }) => w) };
    },
  });

  registry.register({
    name: 'vision_window',
    title: 'Gérer une fenêtre',
    description: 'Mettre au premier plan, réduire, agrandir, restaurer ou fermer une fenêtre dont le titre contient le texte donné.',
    permission: 'remote',
    parameters: { type: 'object', properties: { action: { type: 'string', enum: ['focus', 'minimize', 'maximize', 'restore', 'close'] }, title: { type: 'string', maxLength: 120 } }, required: ['action', 'title'], additionalProperties: false },
    risk: (a) => (a.action === 'close' ? 'sensitive' : 'write'),
    summary: (a) => `Fenêtre « ${a.title} » : ${a.action}`,
    handler: async ({ action, title }) => ({ ok: true, ...(await svc.windowAction(title, action)) }),
  });

  registry.register({
    name: 'vision_enable',
    title: 'Activer la vision',
    description: 'Activer DEKU VISION : autorise Jarvis à regarder l\'écran et à envoyer les captures à Google Gemini jusqu\'à désactivation ou redémarrage. Demande l\'autorisation explicite de l\'utilisateur.',
    permission: 'remote',
    parameters: { type: 'object', properties: { allow_provider_upload: { type: 'boolean', default: true } }, additionalProperties: false },
    risk: 'sensitive',
    summary: (a) => `Activer la vision : Jarvis pourra regarder votre écran${a.allow_provider_upload === false ? ' (sans envoi à Gemini)' : ' et envoyer les captures à Google Gemini pour analyse'}`,
    handler: async ({ allow_provider_upload }, ctx) => ({ ok: true, status: svc.enable({ allowProviderUpload: allow_provider_upload !== false, deviceId: ctx?.session?.deviceId, origin: ctx?.origin }) }),
  });

  registry.register({
    name: 'vision_disable',
    title: 'Désactiver la vision',
    description: 'Désactiver DEKU VISION (arrête aussi la surveillance et les actions en cours).',
    permission: 'remote',
    risk: 'read',
    handler: async (_a, ctx) => ({ ok: true, status: svc.disable({ deviceId: ctx?.session?.deviceId, origin: ctx?.origin }) }),
  });

  registry.register({
    name: 'vision_stop',
    title: 'Arrêt d\'urgence de la vision',
    description: 'Arrêt d\'urgence : interrompt immédiatement toute action visuelle, surveillance et diffusion d\'écran, et désactive la vision. À utiliser dès que l\'utilisateur dit « stop », « arrête-toi », « arrêt d\'urgence ».',
    permission: 'remote',
    risk: 'read',
    handler: async (_a, ctx) => ({ ok: true, status: svc.emergencyStop({ deviceId: ctx?.session?.deviceId, origin: ctx?.origin }) }),
  });

  registry.register({
    name: 'vision_watch',
    title: 'Surveillance visuelle',
    description: 'Démarrer une surveillance visuelle périodique de l\'écran pendant une durée limitée (Jarvis analyse l\'écran quand il change). `minutes` = 0 arrête la surveillance.',
    permission: 'remote',
    parameters: { type: 'object', properties: { minutes: { type: 'integer', minimum: 0, maximum: 120, default: 10 }, interval_sec: { type: 'integer', minimum: 10, maximum: 600 } }, additionalProperties: false },
    risk: (a) => (a.minutes === 0 ? 'read' : 'sensitive'),
    summary: (a) => `Surveiller l'écran pendant ${a.minutes ?? 10} min (captures analysées par Google Gemini)`,
    handler: async ({ minutes, interval_sec }, ctx) => {
      if (minutes === 0) { svc.stopWatch(); svc.emitEvent('state', svc.status()); return { ok: true, status: svc.status() }; }
      if (!svc.enabled) svc.enable({ allowProviderUpload: true, deviceId: ctx?.session?.deviceId, origin: ctx?.origin });
      return { ok: true, status: svc.startWatch({ minutes, intervalSec: interval_sec, deviceId: ctx?.session?.deviceId, origin: ctx?.origin }) };
    },
  });

  registry.register({
    name: 'vision_status',
    title: 'État de la vision',
    description: 'État de DEKU VISION : activée ou non, mode, résolution, dernière analyse.',
    permission: 'remote',
    risk: 'read',
    handler: async () => ({ ok: true, ...svc.status() }),
  });
}
