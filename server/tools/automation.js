// Outils d'automatisation exposés à Jarvis.
export function register(registry, { tasks }) {
  registry.register({
    name: 'list_automations',
    title: 'Automatisations',
    description: 'Lister les automatisations enregistrées (nom, étapes, programmation, dernière exécution).',
    permission: 'automation',
    handler: async () => ({ automations: tasks.list().map((a) => ({ id: a.id, name: a.name, description: a.description, schedule: a.schedule, enabled: a.enabled, last_run_at: a.last_run_at, next_run_at: a.next_run_at, steps: a.steps.length })) }),
  });

  registry.register({
    name: 'run_automation',
    title: 'Lancer une automatisation',
    description: 'Exécuter maintenant une automatisation enregistrée, par son nom.',
    permission: 'automation',
    parameters: { type: 'object', properties: { name: { type: 'string', maxLength: 80 } }, required: ['name'], additionalProperties: false },
    risk: 'write',
    timeoutMs: 600_000,
    summary: (a) => `Lancer l'automatisation « ${a.name} »`,
    check: (a) => { if (!tasks.findByName(a.name)) throw new Error(`Automatisation inconnue : ${a.name}`); },
    handler: async ({ name }, ctx) => tasks.run(tasks.findByName(name).id, { trigger: 'jarvis', session: ctx.session }),
  });

  registry.register({
    name: 'create_automation',
    title: 'Créer une automatisation',
    description: 'Créer une automatisation. steps : liste d\'étapes {type:"tool", tool, args} | {type:"script", script, params} | {type:"ai", prompt} | {type:"delay", seconds}. schedule : {type:"manual"} | {type:"once", datetime ISO} | {type:"interval", minutes} | {type:"daily", time:"HH:MM"} | {type:"weekly", days:[0-6, 0=dimanche], time:"HH:MM"}.',
    permission: 'automation',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', maxLength: 80 },
        description: { type: 'string', maxLength: 500 },
        steps: { type: 'array', maxItems: 30, items: { type: 'object' } },
        schedule: { type: 'object' },
      },
      required: ['name', 'steps'],
      additionalProperties: false,
    },
    // Les étapes seront ensuite exécutées sans nouvelle confirmation : validation obligatoire
    risk: 'sensitive',
    summary: (a) => `Créer l'automatisation « ${a.name} » : ${a.steps.map((s) => s.tool || s.script || s.prompt?.slice(0, 40) || `${s.type} ${s.seconds || ''}`).join(' → ')}${a.schedule?.type && a.schedule.type !== 'manual' ? ` (programmée : ${JSON.stringify(a.schedule)})` : ''}`,
    check: (a) => tasks.validateSteps(a.steps),
    handler: async (a) => ({ ok: true, automation: tasks.save(a) }),
  });
}
