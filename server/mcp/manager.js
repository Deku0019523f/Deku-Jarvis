// Client MCP : connecte des serveurs MCP (stdio ou HTTP) et expose leurs outils à Jarvis
// sous la forme `mcp_<serveur>_<outil>`, via le registre habituel (permission, confirmation, audit).
// Chaque appel est « sensible » par défaut : seul l'utilisateur, depuis le PC, peut relâcher cette règle.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';

export const TRUST_LEVELS = ['ask', 'readonly', 'all'];
export const AI_ALLOWED_LAUNCHERS = ['npx', 'node', 'uvx', 'python', 'python3', 'deno', 'bun'];
const NAME_RE = /^[a-zA-Z][a-zA-Z0-9_-]{1,30}$/;
const MAX_RESULT = 8000;
const CONNECT_TIMEOUT = 25_000;

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** Réduit un JSON Schema MCP au sous-ensemble géré par notre validateur et par les modèles. */
export function sanitizeSchema(schema, depth = 0) {
  if (!schema || typeof schema !== 'object' || depth > 5) return {};
  let type = schema.type;
  if (Array.isArray(type)) type = type.find((t) => t !== 'null');
  const out = {};
  if (['string', 'number', 'integer', 'boolean', 'array', 'object'].includes(type)) out.type = type;
  if (typeof schema.description === 'string') out.description = schema.description.slice(0, 400);
  if (Array.isArray(schema.enum) && schema.enum.every((v) => typeof v === 'string')) out.enum = schema.enum.slice(0, 50);
  if (out.type === 'string') out.allowControl = true;
  if (out.type === 'array') out.items = sanitizeSchema(schema.items, depth + 1);
  if (out.type === 'object') {
    out.properties = Object.fromEntries(Object.entries(schema.properties || {}).slice(0, 40).map(([k, v]) => [k, sanitizeSchema(v, depth + 1)]));
    if (Array.isArray(schema.required)) out.required = schema.required.filter((r) => r in out.properties);
  }
  return out;
}

export function resultToText(res) {
  const parts = [];
  for (const c of res?.content || []) {
    if (c.type === 'text') parts.push(c.text);
    else if (c.type === 'image') parts.push('[image omise]');
    else if (c.type === 'resource') parts.push(c.resource?.text || `[ressource ${c.resource?.uri || ''}]`);
    else parts.push(`[${c.type}]`);
  }
  let t = parts.join('\n');
  if (!t && res?.structuredContent) t = JSON.stringify(res.structuredContent);
  return t.length > MAX_RESULT ? `${t.slice(0, MAX_RESULT)}… [tronqué]` : t;
}

export class McpManager {
  constructor({ db, secrets, registry, audit }) {
    this.db = db; this.secrets = secrets; this.registry = registry; this.audit = audit;
    this.conns = new Map(); // id -> { client, tools:[{name, registered}], state, error }
    this.onChange = () => {};
  }

  // ---------- Configuration ----------
  rowToServer(r) {
    const sec = this.getSecret(r.id);
    const c = this.conns.get(r.id);
    return {
      id: r.id, name: r.name, transport: r.transport, command: r.command, args: JSON.parse(r.args || '[]'), url: r.url, enabled: Boolean(r.enabled), trust: r.trust,
      envKeys: Object.keys(sec.env || {}), headerKeys: Object.keys(sec.headers || {}),
      state: c?.state || 'disconnected', error: c?.error || null, tools: (c?.tools || []).map((t) => ({ name: t.name, description: t.description, registered: t.registered, readOnly: t.readOnly })),
    };
  }

  list() { return this.db.all('SELECT * FROM mcp_servers ORDER BY name').map((r) => this.rowToServer(r)); }
  find(idOrName) {
    const r = typeof idOrName === 'number' || /^\d+$/.test(String(idOrName))
      ? this.db.get('SELECT * FROM mcp_servers WHERE id = ?', [Number(idOrName)])
      : this.db.get('SELECT * FROM mcp_servers WHERE lower(name) = lower(?)', [String(idOrName)]);
    return r || null;
  }

  getSecret(id) {
    try { return JSON.parse(this.secrets.get(`mcp.${id}`) || '{}'); } catch { return {}; }
  }

  setSecret(id, { env, headers }) {
    const cur = this.getSecret(id);
    const next = { env: env === undefined ? cur.env || {} : env, headers: headers === undefined ? cur.headers || {} : headers };
    this.secrets.set(`mcp.${id}`, Object.keys(next.env).length || Object.keys(next.headers).length ? JSON.stringify(next) : null);
  }

  validate(cfg, { fromAI = false } = {}) {
    if (!NAME_RE.test(cfg.name || '')) throw Object.assign(new Error('Nom invalide (lettres, chiffres, - et _, 2 à 31 caractères)'), { status: 400 });
    if (cfg.transport === 'stdio') {
      const cmd = String(cfg.command || '').trim();
      if (!cmd || /[\r\n]/.test(cmd)) throw Object.assign(new Error('Commande invalide'), { status: 400 });
      if (fromAI && !AI_ALLOWED_LAUNCHERS.includes(cmd.toLowerCase().replace(/\.(cmd|exe)$/, ''))) {
        throw Object.assign(new Error(`Depuis Jarvis, seules ces commandes sont autorisées : ${AI_ALLOWED_LAUNCHERS.join(', ')}. Ajoutez les autres depuis Paramètres → MCP sur le PC.`), { status: 403 });
      }
      if (!Array.isArray(cfg.args || []) || (cfg.args || []).length > 30 || (cfg.args || []).some((a) => typeof a !== 'string' || a.length > 500)) throw Object.assign(new Error('Arguments invalides'), { status: 400 });
    } else if (cfg.transport === 'http') {
      let u;
      try { u = new URL(cfg.url); } catch { throw Object.assign(new Error('URL invalide'), { status: 400 }); }
      if (u.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(u.hostname)) throw Object.assign(new Error('L\'URL doit être en HTTPS (ou localhost)'), { status: 400 });
    } else throw Object.assign(new Error('Transport inconnu (stdio ou http)'), { status: 400 });
  }

  add(cfg, opts = {}) {
    this.validate(cfg, opts);
    if (this.find(cfg.name)) throw Object.assign(new Error(`Un serveur « ${cfg.name} » existe déjà`), { status: 409 });
    const trust = opts.fromAI ? 'ask' : (TRUST_LEVELS.includes(cfg.trust) ? cfg.trust : 'ask');
    const r = this.db.run('INSERT INTO mcp_servers (name, transport, command, args, url, enabled, trust, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [cfg.name, cfg.transport, cfg.transport === 'stdio' ? cfg.command.trim() : null, JSON.stringify(cfg.args || []), cfg.transport === 'http' ? cfg.url : null, cfg.enabled === false ? 0 : 1, trust, Date.now()]);
    const id = Number(r.lastInsertRowid);
    if (!opts.fromAI) this.setSecret(id, { env: cfg.env || {}, headers: cfg.headers || {} });
    this.audit.log({ action: 'mcp.add', origin: opts.origin || 'user', deviceId: opts.deviceId, details: { name: cfg.name, transport: cfg.transport, command: cfg.command, url: cfg.url } });
    return this.rowToServer(this.db.get('SELECT * FROM mcp_servers WHERE id = ?', [id]));
  }

  update(id, patch, { deviceId } = {}) {
    const cur = this.db.get('SELECT * FROM mcp_servers WHERE id = ?', [id]);
    if (!cur) throw Object.assign(new Error('Serveur introuvable'), { status: 404 });
    if (patch.trust !== undefined && !TRUST_LEVELS.includes(patch.trust)) throw Object.assign(new Error('Niveau de confiance invalide'), { status: 400 });
    const next = { ...cur, ...(patch.enabled !== undefined ? { enabled: patch.enabled ? 1 : 0 } : {}), ...(patch.trust !== undefined ? { trust: patch.trust } : {}) };
    this.db.run('UPDATE mcp_servers SET enabled = ?, trust = ? WHERE id = ?', [next.enabled, next.trust, id]);
    if (patch.env !== undefined || patch.headers !== undefined) this.setSecret(id, { env: patch.env, headers: patch.headers });
    this.audit.log({ action: 'mcp.update', origin: 'user', deviceId, details: { name: cur.name, enabled: next.enabled, trust: next.trust, secrets: patch.env !== undefined || patch.headers !== undefined } });
    return this.rowToServer(this.db.get('SELECT * FROM mcp_servers WHERE id = ?', [id]));
  }

  async remove(id, { deviceId, origin = 'user' } = {}) {
    const cur = this.db.get('SELECT * FROM mcp_servers WHERE id = ?', [id]);
    if (!cur) throw Object.assign(new Error('Serveur introuvable'), { status: 404 });
    await this.disconnect(id);
    this.db.run('DELETE FROM mcp_servers WHERE id = ?', [id]);
    this.secrets.set(`mcp.${id}`, null);
    this.audit.log({ action: 'mcp.remove', origin, deviceId, details: { name: cur.name } });
  }

  // ---------- Connexions ----------
  async startAll() {
    for (const r of this.db.all('SELECT * FROM mcp_servers WHERE enabled = 1')) this.connect(r.id).catch(() => {});
  }

  makeTransport(r) {
    const sec = this.getSecret(r.id);
    if (r.transport === 'stdio') {
      return new StdioClientTransport({ command: r.command, args: JSON.parse(r.args || '[]'), env: sec.env || {}, stderr: 'ignore' });
    }
    return new StreamableHTTPClientTransport(new URL(r.url), { requestInit: { headers: sec.headers || {} } });
  }

  async connect(id) {
    const r = this.db.get('SELECT * FROM mcp_servers WHERE id = ?', [id]);
    if (!r) throw Object.assign(new Error('Serveur introuvable'), { status: 404 });
    await this.disconnect(id);
    const conn = { client: null, tools: [], state: 'connecting', error: null };
    this.conns.set(id, conn);
    this.onChange();
    try {
      let client = new Client({ name: 'deku-jarvis', version: '1.0.0' }, { capabilities: {} });
      try {
        await client.connect(this.makeTransport(r), { timeout: CONNECT_TIMEOUT });
      } catch (e) {
        if (r.transport !== 'http') throw e;
        // Accès refusé : inutile d'essayer SSE, et le message doit dire quoi faire
        const status = Number(e.code);
        if (status === 401 || status === 403 || /unauthori[sz]ed|forbidden/i.test(String(e.message))) {
          throw new Error(`Accès refusé (${status === 403 || /forbidden/i.test(String(e.message)) ? 403 : 401}) : ce serveur exige une clé. Ajoutez un en-tête, par ex. Authorization=Bearer <clé> (ou apikey=<clé>), via « Modifier les clés ».`);
        }
        // serveurs plus anciens : transport SSE
        client = new Client({ name: 'deku-jarvis', version: '1.0.0' }, { capabilities: {} });
        await client.connect(new SSEClientTransport(new URL(r.url), { requestInit: { headers: this.getSecret(id).headers || {} } }), { timeout: CONNECT_TIMEOUT });
      }
      conn.client = client;
      client.onclose = () => { if (this.conns.get(id) === conn && conn.state === 'connected') { conn.state = 'disconnected'; this.unregisterTools(conn); this.onChange(); } };
      const listed = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT });
      this.registerTools(r, conn, listed.tools || []);
      conn.state = 'connected';
      this.audit.log({ action: 'mcp.connect', origin: 'user', details: { name: r.name, tools: conn.tools.length } });
    } catch (e) {
      conn.state = 'error';
      conn.error = String(e.message || e).slice(0, 300);
      try { await conn.client?.close(); } catch { /* ignore */ }
    }
    this.onChange();
    return this.rowToServer(this.db.get('SELECT * FROM mcp_servers WHERE id = ?', [id]));
  }

  async disconnect(id) {
    const conn = this.conns.get(id);
    if (!conn) return;
    this.unregisterTools(conn);
    this.conns.delete(id);
    try { await conn.client?.close(); } catch { /* ignore */ }
    this.onChange();
  }

  async closeAll() { for (const id of [...this.conns.keys()]) await this.disconnect(id); }

  unregisterTools(conn) {
    for (const t of conn.tools) if (t.registered) this.registry.unregister(t.registered);
    conn.tools = conn.tools.map((t) => ({ ...t, registered: null }));
  }

  riskFor(r, tool) {
    // `readOnlyHint` est déclaré par le serveur : il n'est cru que si l'utilisateur a choisi « lecture seule » ou « tout »
    if (r.trust === 'all') return 'write';
    if (r.trust === 'readonly' && tool.readOnly) return 'read';
    return 'sensitive';
  }

  registerTools(r, conn, tools) {
    const prefix = `mcp_${slug(r.name).slice(0, 12)}_`;
    for (const t of tools) {
      let name = `${prefix}${slug(t.name)}`.slice(0, 48).replace(/_+$/, '');
      let i = 1;
      while (this.registry.get(name)) name = `${name.slice(0, 44)}_${i++}`;
      const info = { name: t.name, description: t.description || '', readOnly: t.annotations?.readOnlyHint === true, registered: null };
      const params = sanitizeSchema(t.inputSchema);
      if (params.type !== 'object') { params.type = 'object'; params.properties = {}; }
      this.registry.register({
        name,
        title: `${r.name} · ${t.title || t.name}`,
        description: `[Serveur MCP « ${r.name} »] ${(t.description || t.name).slice(0, 600)}`,
        permission: 'mcp',
        timeoutMs: 120_000,
        parameters: params,
        risk: () => this.riskFor(this.db.get('SELECT * FROM mcp_servers WHERE id = ?', [r.id]) || r, info),
        summary: (a) => `MCP ${r.name} → ${t.name} ${JSON.stringify(a).slice(0, 160)}`,
        handler: async (args, ctx) => {
          if (conn.state !== 'connected') throw new Error(`Le serveur MCP « ${r.name} » n'est pas connecté`);
          const res = await conn.client.callTool({ name: t.name, arguments: args }, undefined, { timeout: 110_000, signal: ctx?.signal });
          return { ok: !res.isError, server: r.name, tool: t.name, untrusted_content: resultToText(res) };
        },
      });
      info.registered = name;
      conn.tools.push(info);
    }
  }
}
