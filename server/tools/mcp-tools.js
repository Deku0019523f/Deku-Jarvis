// Gestion des serveurs MCP par commande vocale : lister, connecter, ajouter, retirer.
// Les clés/variables d'environnement ne passent jamais par l'IA : elles se saisissent dans Paramètres → MCP.
export function register(registry, { mcp }) {
  const nameParam = { type: 'string', maxLength: 31 };
  const find = (name) => {
    const r = mcp.find(name);
    if (!r) throw new Error(`Aucun serveur MCP nommé « ${name} »`);
    return r;
  };

  registry.register({
    name: 'mcp_list_servers',
    title: 'Lister les serveurs MCP',
    description: 'Lister les serveurs MCP configurés, leur état de connexion et leurs outils.',
    permission: 'mcp',
    risk: 'read',
    handler: async () => ({ ok: true, servers: mcp.list().map((s) => ({ name: s.name, transport: s.transport, enabled: s.enabled, state: s.state, error: s.error, tools: s.tools.map((t) => t.name) })) }),
  });

  registry.register({
    name: 'mcp_connect',
    title: 'Connecter un serveur MCP',
    description: 'Connecter (ou reconnecter) un serveur MCP déjà configuré ; ses outils deviennent disponibles.',
    permission: 'mcp',
    timeoutMs: 60_000,
    parameters: { type: 'object', properties: { name: nameParam }, required: ['name'], additionalProperties: false },
    risk: 'write',
    summary: (a) => `Connecter le serveur MCP « ${a.name} »`,
    handler: async ({ name }) => {
      const r = find(name);
      const s = await mcp.connect(r.id);
      return { ok: s.state === 'connected', state: s.state, error: s.error, tools: s.tools.map((t) => t.name) };
    },
  });

  registry.register({
    name: 'mcp_disconnect',
    title: 'Déconnecter un serveur MCP',
    description: 'Déconnecter un serveur MCP (ses outils disparaissent).',
    permission: 'mcp',
    parameters: { type: 'object', properties: { name: nameParam }, required: ['name'], additionalProperties: false },
    risk: 'write',
    summary: (a) => `Déconnecter le serveur MCP « ${a.name} »`,
    handler: async ({ name }) => { await mcp.disconnect(find(name).id); return { ok: true }; },
  });

  registry.register({
    name: 'mcp_add_server',
    title: 'Ajouter un serveur MCP',
    description: 'Ajouter un serveur MCP : transport "stdio" (command parmi npx, node, uvx, python, deno, bun + args) ou "http" (url HTTPS). Exemple : name="fichiers", transport="stdio", command="npx", args=["-y","@modelcontextprotocol/server-filesystem","C:\\\\Users"]. Ne demande jamais de clé API dans la conversation : l\'utilisateur les saisit dans Paramètres → MCP. Le serveur est ajouté et connecté après confirmation.',
    permission: 'mcp',
    timeoutMs: 60_000,
    parameters: {
      type: 'object',
      properties: { name: nameParam, transport: { type: 'string', enum: ['stdio', 'http'] }, command: { type: 'string', maxLength: 100 }, args: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 500 } }, url: { type: 'string', maxLength: 500 } },
      required: ['name', 'transport'], additionalProperties: false,
    },
    risk: 'sensitive', // lancer un programme sur le PC : validation explicite avec la commande complète
    check: (a) => mcp.validate(a, { fromAI: true }),
    summary: (a) => (a.transport === 'stdio' ? `Ajouter le serveur MCP « ${a.name} » et EXÉCUTER : ${a.command} ${(a.args || []).join(' ')}` : `Ajouter le serveur MCP « ${a.name} » : ${a.url}`),
    handler: async (a, ctx) => {
      const added = mcp.add(a, { fromAI: true, origin: ctx?.origin, deviceId: ctx?.session?.deviceId });
      const s = await mcp.connect(added.id);
      return { ok: s.state === 'connected', name: s.name, state: s.state, error: s.error, tools: s.tools.map((t) => t.name), note: 'Chaque outil de ce serveur demandera une confirmation (réglable depuis Paramètres → MCP sur le PC).' };
    },
  });

  registry.register({
    name: 'mcp_remove_server',
    title: 'Retirer un serveur MCP',
    description: 'Supprimer un serveur MCP configuré.',
    permission: 'mcp',
    parameters: { type: 'object', properties: { name: nameParam }, required: ['name'], additionalProperties: false },
    risk: 'sensitive',
    summary: (a) => `Supprimer le serveur MCP « ${a.name} »`,
    handler: async ({ name }, ctx) => { await mcp.remove(find(name).id, { origin: ctx?.origin, deviceId: ctx?.session?.deviceId }); return { ok: true }; },
  });
}
