// API REST de DEKU JARVIS.
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import QRCode from 'qrcode';
import { body } from '../security/validate.js';
import { AuthService, rateLimit, isLoopback, ALL_PERMISSIONS } from '../security/auth.js';
import { DEFAULT_SETTINGS } from '../core/settings.js';
import { staticInfo, liveStats, networkInfo } from '../tools/system.js';
import { listLanAddresses } from '../services/network.js';
import { PROVIDER_IDS } from '../core/ai-manager.js';
import { MEMORY_CATEGORIES } from '../core/memory.js';
import { PERSONAL_FIELDS, sanitizePersonal } from '../core/personal.js';
import { DEKU_CORE_SHA256, DEKU_CORE_PROMPT } from '../core/deku-core.js';

const str = (max = 200, extra = {}) => ({ type: 'string', maxLength: max, ...extra });

export function createRouter(ctx) {
  const { vision, visionAgent, mcp, auth, pairing, registry, settings, ai, jarvis, memory, scripts, tasks, audit, confirmations, paths, certs, getServerInfo, desktop, version } = ctx;
  const r = express.Router();
  const A = (perm) => auth.middleware(perm);
  const pcOnly = auth.requirePc();
  const userCtx = (req, confirmed) => ({ origin: 'user', session: req.session, confirmed });

  // ---------------- Public ----------------
  r.get('/health', (_req, res) => res.json({ name: 'DEKU JARVIS', version, ok: true }));

  r.post('/pair/request', rateLimit({ windowMs: 10 * 60_000, max: 10 }), body({
    type: 'object', properties: { code: str(20), deviceName: str(60) }, required: ['code', 'deviceName'], additionalProperties: false,
  }), (req, res) => {
    res.json(pairing.request({ ...req.valid, ip: req.socket.remoteAddress, userAgent: req.headers['user-agent'] }));
  });

  r.get('/pair/status/:id', rateLimit({ windowMs: 60_000, max: 120 }), (req, res) => {
    res.json(pairing.status(req.params.id, String(req.query.secret || '')));
  });

  r.post('/auth/session', rateLimit({ windowMs: 10 * 60_000, max: 30 }), body({
    type: 'object', properties: { deviceId: str(60), deviceSecret: str(200) }, required: ['deviceId', 'deviceSecret'], additionalProperties: false,
  }), (req, res) => {
    res.json(auth.createSession({ ...req.valid, ip: req.socket.remoteAddress }));
  });

  r.post('/auth/admin', rateLimit({ windowMs: 60_000, max: 20 }), (req, res) => {
    res.json(auth.createAdminSession({ adminToken: String(req.body?.adminToken || ''), ip: req.socket.remoteAddress }));
  });

  // ---------------- Session ----------------
  r.get('/auth/me', A(), (req, res) => {
    const s = req.session;
    res.json({ device: { id: s.deviceId, name: s.deviceName, kind: s.kind, permissions: s.permissions }, expiresAt: s.expiresAt });
  });
  r.post('/auth/logout', A(), (req, res) => { auth.logout(AuthService.bearer(req)); res.json({ ok: true }); });

  // ---------------- Appairage (console PC uniquement) ----------------
  r.get('/pairing', A(), pcOnly, async (_req, res) => {
    const info = getServerInfo();
    const { code, expiresAt } = pairing.current();
    const url = info.pairBaseUrl ? `${info.pairBaseUrl}/pair?code=${code}` : null;
    const qr = url ? await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#00E5FF', light: '#00000000' } }) : null;
    res.json({ code, expiresAt, url, qr, pending: pairing.pending(), fingerprint: info.https ? certs.caFingerprint() : null, lanUrl: info.lanUrl });
  });
  r.post('/pairing/rotate', A(), pcOnly, (_req, res) => { pairing.rotate(); res.json(pairing.current()); });
  r.post('/pairing/:id/decide', A(), pcOnly, body({
    type: 'object',
    properties: { approve: { type: 'boolean' }, name: str(60), permissions: { type: 'array', items: { type: 'string', enum: ALL_PERMISSIONS } } },
    required: ['approve'], additionalProperties: false,
  }), (req, res) => res.json(pairing.decide(req.params.id, req.valid)));

  // ---------------- Appareils ----------------
  r.get('/devices', A('settings'), (_req, res) => res.json({ devices: auth.listDevices(), permissions: ALL_PERMISSIONS }));
  r.patch('/devices/:id', A('settings'), body({
    type: 'object', properties: { name: str(60), permissions: { type: 'array', items: { type: 'string', enum: ALL_PERMISSIONS } } }, additionalProperties: false,
  }), (req, res) => {
    auth.updateDevice(req.params.id, req.valid);
    audit.log({ action: 'device.update', origin: 'user', deviceId: req.session.deviceId, details: { target: req.params.id, ...req.valid } });
    res.json({ ok: true });
  });
  r.post('/devices/:id/revoke', A('settings'), (req, res) => {
    auth.revokeDevice(req.params.id);
    audit.log({ action: 'device.revoke', origin: 'user', deviceId: req.session.deviceId, details: { target: req.params.id } });
    res.json({ ok: true });
  });
  r.delete('/devices/:id', A('settings'), (req, res) => {
    auth.deleteDevice(req.params.id);
    audit.log({ action: 'device.delete', origin: 'user', deviceId: req.session.deviceId, details: { target: req.params.id } });
    res.json({ ok: true });
  });

  // ---------------- Outils (point d'entrée unique des actions du dashboard) ----------------
  r.get('/tools', A(), (req, res) => res.json({ tools: registry.catalog(req.session) }));
  r.post('/tools/:name', A(), async (req, res) => {
    const result = await registry.execute(req.params.name, req.body?.args || {}, userCtx(req, req.body?.confirmed === true));
    if (result && result._image) {
      result.image = { mime: result._image.mime, base64: result._image.base64 };
      delete result._image;
    }
    res.json(result);
  });
  r.get('/confirmations', A(), (_req, res) => res.json({ pending: confirmations.list() }));

  // ---------------- Système ----------------
  r.get('/system/overview', A('system'), async (_req, res) => {
    const [system, live, network] = await Promise.all([staticInfo(), liveStats(), networkInfo()]);
    res.json({ system, live, network });
  });

  // ---------------- Fichiers : aperçu/téléchargement et envoi ----------------
  r.get('/files/raw', (req, _res, next) => {
    // les balises <img> ne peuvent pas envoyer d'en-tête Authorization
    if (!req.headers.authorization && req.query.access_token) req.headers.authorization = `Bearer ${req.query.access_token}`;
    next();
  }, A('files'), async (req, res) => {
    const file = paths.resolve(String(req.query.path || ''));
    const st = fs.statSync(file);
    if (st.isDirectory()) throw Object.assign(new Error('C\'est un dossier'), { status: 400 });
    audit.log({ action: 'files.download', origin: 'user', deviceId: req.session.deviceId, details: file });
    if (req.query.download === '1') res.attachment(path.basename(file));
    res.sendFile(file, { dotfiles: 'allow', headers: { 'Cache-Control': 'private, max-age=60' } });
  });

  r.post('/files/upload', A('files'), express.raw({ type: '*/*', limit: '100mb' }), async (req, res) => {
    const dir = paths.resolve(String(req.query.dir || ''));
    const name = String(req.query.name || '').replace(/[\\/:*?"<>|]/g, '_').slice(0, 200);
    if (!name || name === '.' || name === '..') throw Object.assign(new Error('Nom de fichier invalide'), { status: 400 });
    let target = paths.resolve(path.join(dir, name));
    if (fs.existsSync(target)) {
      const ext = path.extname(name);
      target = paths.resolve(path.join(dir, `${path.basename(name, ext)} (${Date.now()})${ext}`));
    }
    fs.writeFileSync(target, req.body);
    audit.log({ action: 'files.upload', origin: 'user', deviceId: req.session.deviceId, details: target });
    res.json({ ok: true, path: target, size: req.body.length });
  });

  // ---------------- Scripts autorisés ----------------
  const scriptSchema = {
    type: 'object',
    properties: {
      name: str(50), description: str(300), body: str(20_000, { allowControl: true }), auto_approve: { type: 'boolean' }, confirmed: { type: 'boolean' },
      params: { type: 'array', maxItems: 10, items: { type: 'object', properties: { name: str(30), type: { type: 'string', enum: ['string', 'number', 'boolean', 'path'] }, required: { type: 'boolean' }, description: str(200) }, required: ['name', 'type'], additionalProperties: false } },
    },
    additionalProperties: false,
  };
  r.get('/scripts', A('terminal'), (_req, res) => res.json({ scripts: scripts.list() }));
  // Créer/modifier un script = autoriser du code : confirmation explicite côté interface
  r.post('/scripts', A('terminal'), body({ ...scriptSchema, required: ['name', 'body'] }), (req, res) => {
    if (req.body.confirmed !== true) throw Object.assign(new Error('Confirmation requise'), { status: 428 });
    const s = scripts.create(req.valid);
    audit.log({ action: 'script.create', origin: 'user', deviceId: req.session.deviceId, details: { name: s.name, auto_approve: s.auto_approve } });
    res.json(s);
  });
  r.put('/scripts/:id', A('terminal'), body(scriptSchema), (req, res) => {
    if (req.body.confirmed !== true) throw Object.assign(new Error('Confirmation requise'), { status: 428 });
    const s = scripts.update(Number(req.params.id), req.valid);
    audit.log({ action: 'script.update', origin: 'user', deviceId: req.session.deviceId, details: { name: s.name } });
    res.json(s);
  });
  r.delete('/scripts/:id', A('terminal'), (req, res) => {
    scripts.delete(Number(req.params.id));
    audit.log({ action: 'script.delete', origin: 'user', deviceId: req.session.deviceId, details: req.params.id });
    res.json({ ok: true });
  });

  // ---------------- Mémoire & projets ----------------
  const memSchema = { type: 'object', properties: { category: { type: 'string', enum: MEMORY_CATEGORIES }, key: str(120), value: str(4000, { allowControl: true }) }, additionalProperties: false };
  r.get('/memory', A('chat'), (req, res) => res.json({ memories: memory.list({ category: req.query.category, q: req.query.q }), categories: MEMORY_CATEGORIES }));
  r.post('/memory', A('chat'), body({ ...memSchema, required: ['category', 'key', 'value'] }), (req, res) => res.json(memory.remember({ ...req.valid, source: 'user' })));
  r.put('/memory/:id', A('chat'), body(memSchema), (req, res) => res.json(memory.update(Number(req.params.id), req.valid)));
  r.delete('/memory/:id', A('chat'), (req, res) => {
    memory.forget(Number(req.params.id));
    audit.log({ action: 'memory.delete', origin: 'user', deviceId: req.session.deviceId, details: req.params.id });
    res.json({ ok: true });
  });

  const projSchema = {
    type: 'object',
    properties: {
      name: str(80), path: str(1000), editor: { type: 'string', enum: ['vscode', 'cursor', 'explorer'] },
      start_command: { type: 'string', maxLength: 500, nullable: true }, port: { type: 'integer', minimum: 1, maximum: 65535, nullable: true },
      url: { type: 'string', maxLength: 500, nullable: true }, notes: { type: 'string', maxLength: 2000, nullable: true },
    },
    additionalProperties: false,
  };
  r.get('/projects', A('apps'), (_req, res) => res.json({ projects: memory.listProjects() }));
  const saveProject = (req, res, id) => {
    const cur = id ? memory.getProject(id) : null;
    const data = { ...(cur || {}), ...req.valid };
    if (!data.name || !data.path) throw Object.assign(new Error('Nom et dossier requis'), { status: 400 });
    data.path = paths.assertProjectPathAllowed(data.path);
    if (!fs.existsSync(data.path)) throw Object.assign(new Error('Dossier introuvable'), { status: 400 });
    const p = memory.saveProject({ ...data, id });
    audit.log({ action: 'project.save', origin: 'user', deviceId: req.session.deviceId, details: { name: p.name, path: p.path, start_command: p.start_command } });
    res.json(p);
  };
  r.post('/projects', A('apps'), body({ ...projSchema, required: ['name', 'path'] }), (req, res) => saveProject(req, res, null));
  r.put('/projects/:id', A('apps'), body(projSchema), (req, res) => saveProject(req, res, Number(req.params.id)));
  r.delete('/projects/:id', A('apps'), (req, res) => { memory.deleteProject(Number(req.params.id)); res.json({ ok: true }); });

  // ---------------- Automatisations ----------------
  const autoSchema = {
    type: 'object',
    properties: {
      name: str(80), description: str(500), enabled: { type: 'boolean' },
      steps: { type: 'array', maxItems: 30, items: { type: 'object' } },
      schedule: { type: 'object', nullable: true }, confirmed: { type: 'boolean' },
    },
    additionalProperties: false,
  };
  r.get('/automations', A('automation'), (_req, res) => res.json({ automations: tasks.list() }));
  r.get('/automations/runs', A('automation'), (req, res) => res.json({ runs: tasks.runs(req.query.id ? Number(req.query.id) : null) }));
  // Une automatisation s'exécute ensuite sans redemander : enregistrer ses étapes exige une confirmation explicite
  const needConfirm = (req) => { if (req.valid.steps && req.body.confirmed !== true) throw Object.assign(new Error('Confirmation requise'), { status: 428 }); };
  const autoData = ({ confirmed: _c, ...rest }) => rest;
  r.post('/automations', A('automation'), body({ ...autoSchema, required: ['name', 'steps'] }), (req, res) => {
    needConfirm(req);
    const a = tasks.save(autoData(req.valid));
    audit.log({ action: 'automation.save', origin: 'user', deviceId: req.session.deviceId, details: { name: a.name, steps: a.steps } });
    res.json(a);
  });
  r.put('/automations/:id', A('automation'), body(autoSchema), (req, res) => {
    const cur = tasks.get(Number(req.params.id));
    if (!cur) throw Object.assign(new Error('Introuvable'), { status: 404 });
    needConfirm(req);
    const a = tasks.save({ ...cur, ...autoData(req.valid), id: cur.id });
    audit.log({ action: 'automation.save', origin: 'user', deviceId: req.session.deviceId, details: { name: a.name, steps: a.steps } });
    res.json(a);
  });
  r.delete('/automations/:id', A('automation'), (req, res) => { tasks.delete(Number(req.params.id)); res.json({ ok: true }); });
  r.post('/automations/:id/run', A('automation'), async (req, res) => {
    const id = Number(req.params.id);
    if (!tasks.get(id)) throw Object.assign(new Error('Introuvable'), { status: 404 });
    tasks.run(id, { trigger: 'manual', session: req.session }).catch(() => {});
    res.json({ ok: true, started: true });
  });

  // ---------------- Conversations ----------------
  r.get('/conversations', A('chat'), (_req, res) => res.json({ conversations: jarvis.listConversations() }));
  r.get('/conversations/daily', A('chat'), (_req, res) => res.json({ conversation: jarvis.dailyConversation() }));
  r.get('/conversations/:id/messages', A('chat'), (req, res) => res.json({ messages: jarvis.getMessages(req.params.id) }));
  r.patch('/conversations/:id', A('chat'), body({ type: 'object', properties: { title: str(80), pinned: { type: 'boolean' } }, additionalProperties: false }), (req, res) => {
    if (req.valid.title) jarvis.renameConversation(req.params.id, req.valid.title);
    if (req.valid.pinned !== undefined) jarvis.pinConversation(req.params.id, req.valid.pinned);
    res.json({ ok: true });
  });
  r.delete('/conversations/:id', A('chat'), (req, res) => { jarvis.deleteConversation(req.params.id); res.json({ ok: true }); });

  // ---------------- IA ----------------
  const pid = (req) => {
    if (!PROVIDER_IDS.includes(req.params.id)) throw Object.assign(new Error('Fournisseur inconnu'), { status: 404 });
    return req.params.id;
  };
  r.get('/ai', A('chat'), (_req, res) => res.json(ai.overview()));
  r.put('/ai/routing', A('settings'), body({
    type: 'object',
    properties: {
      primary: { type: 'string', enum: PROVIDER_IDS }, secondary: { type: 'string', enum: [...PROVIDER_IDS, ''], nullable: true },
      fallback: { type: 'boolean' }, temperature: { type: 'number', minimum: 0, maximum: 1.5 }, maxToolRounds: { type: 'integer', minimum: 1, maximum: 20 },
    },
    additionalProperties: false,
  }), (req, res) => res.json(ai.setRouting(req.valid)));
  r.put('/ai/providers/:id', A('settings'), body({
    type: 'object', properties: { model: str(120), enabled: { type: 'boolean' }, baseUrl: str(300) }, additionalProperties: false,
  }), (req, res) => res.json(ai.configure(pid(req), req.valid)));
  r.put('/ai/providers/:id/key', A('settings'), body({
    type: 'object', properties: { key: str(400) }, additionalProperties: false,
  }), (req, res) => {
    ai.setKey(pid(req), req.valid.key);
    audit.log({ action: 'ai.key_updated', origin: 'user', deviceId: req.session.deviceId, details: { provider: req.params.id, removed: !req.valid.key } });
    res.json(ai.overview());
  });
  r.post('/ai/providers/:id/test', A('settings'), async (req, res) => res.json(await ai.test(pid(req))));
  r.post('/ai/providers/:id/test-model', A('settings'), body({ type: 'object', properties: { model: str(120) }, required: ['model'], additionalProperties: false }), async (req, res) => res.json(await ai.testModel(pid(req), req.valid.model)));
  r.get('/ai/providers/:id/models', A('chat'), async (req, res) => res.json({ models: await ai.listModels(pid(req), { refresh: req.query.refresh === '1' }) }));

  // ---------------- Voix ----------------
  r.post('/voice/transcribe', A('chat'), express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '15mb' }), async (req, res) => {
    if (!req.body?.length) throw Object.assign(new Error('Audio vide'), { status: 400 });
    const lang = (settings.get('voice').lang || 'fr-FR').slice(0, 2);
    const text = await ai.get('groq').transcribe(req.body, { mime: req.headers['content-type'] || 'audio/webm', language: lang });
    res.json({ text });
  });

  // ---------------- Prompts : DEKU CORE (lecture seule, empreinte) et PERSONAL (modifiable) ----------------
  r.get('/personal', A('chat'), (_req, res) => res.json({
    personal: settings.get('personal'),
    fields: Object.fromEntries(Object.entries(PERSONAL_FIELDS).map(([k, f]) => [k, { label: f.label, max: f.max, enum: f.enum || null, multiline: Boolean(f.multiline) }])),
    core: { locked: true, sha256: DEKU_CORE_SHA256, characters: DEKU_CORE_PROMPT.length },
  }));
  r.put('/personal', A('chat'), (req, res) => {
    const patch = sanitizePersonal(req.body);
    const next = settings.update('personal', patch);
    audit.log({ action: 'personal.update', origin: 'user', deviceId: req.session.deviceId, details: { fields: Object.keys(patch) } });
    res.json({ personal: next });
  });

  // ---------------- Paramètres ----------------
  const SECTIONS = Object.keys(DEFAULT_SETTINGS).filter((s) => !['ai', 'personal'].includes(s));
  r.get('/settings', A(), (req, res) => {
    const all = settings.all();
    delete all.ai;
    delete all.personal; // via /api/personal
    if (!req.session.permissions.includes('settings')) { delete all.security; delete all.network; }
    res.json({ settings: all, defaultRoots: ctx.defaultRoots(), desktop: desktop ? { autoStart: desktop.getAutoStart?.() ?? null, version } : null });
  });
  r.put('/settings/:section', A(), async (req, res) => {
    const section = req.params.section;
    const patch0 = req.body || {};
    if (!SECTIONS.includes(section)) throw Object.assign(new Error('Section inconnue'), { status: 404 });
    if (section === 'vision') {
      if (!req.session.permissions.includes('remote')) throw Object.assign(new Error('Permission « remote » requise'), { status: 403 });
      if (patch0.allowProviderUpload !== undefined) throw Object.assign(new Error('Le consentement s\'accorde via l\'activation de la vision'), { status: 400 });
    }
    const needsSettings = ['security', 'network', 'desktop', 'remote'].includes(section);
    if (needsSettings && !req.session.permissions.includes('settings')) throw Object.assign(new Error('Permission « settings » requise'), { status: 403 });
    const patch = req.body || {};
    const allowedKeys = Object.keys(DEFAULT_SETTINGS[section]);
    for (const k of Object.keys(patch)) {
      if (!allowedKeys.includes(k)) throw Object.assign(new Error(`Paramètre inconnu : ${k}`), { status: 400 });
      const def = DEFAULT_SETTINGS[section][k];
      const v = patch[k];
      const bad = def !== null && v !== null && typeof v !== typeof def;
      if (bad || (typeof v === 'string' && v.length > 500) || (typeof v === 'number' && !Number.isFinite(v))) throw Object.assign(new Error(`Valeur invalide : ${k}`), { status: 400 });
    }
    if (section === 'security' && patch.allowedRoots !== undefined && patch.allowedRoots !== null) {
      if (!Array.isArray(patch.allowedRoots) || patch.allowedRoots.length > 30) throw Object.assign(new Error('Liste de dossiers invalide'), { status: 400 });
      patch.allowedRoots = patch.allowedRoots.map((p) => paths.assertProjectPathAllowed(String(p)));
    }
    if (section === 'security' && patch.allowRawCommands === true && req.session.kind !== 'pc') {
      throw Object.assign(new Error('Les commandes PowerShell libres ne peuvent être activées que depuis le PC'), { status: 403 });
    }
    if (section === 'network' && req.session.kind !== 'pc') throw Object.assign(new Error('Réglages réseau modifiables uniquement depuis le PC'), { status: 403 });
    const next = settings.update(section, patch);
    if (section === 'desktop' && desktop && patch.autoStart !== undefined) desktop.setAutoStart?.(Boolean(patch.autoStart));
    audit.log({ action: `settings.${section}`, origin: 'user', deviceId: req.session.deviceId, details: patch });
    res.json({ [section]: next, restartRequired: section === 'network' });
  });

  // ---------------- Réseau ----------------
  r.get('/network', A(), (_req, res) => {
    const info = getServerInfo();
    res.json({ ...info, addresses: listLanAddresses(), caFingerprint: info.https ? certs.caFingerprint() : null });
  });
  r.post('/network/regenerate-cert', A('settings'), pcOnly, (_req, res) => {
    ctx.regenerateCert();
    res.json({ ok: true, restartRequired: true });
  });
  r.post('/app/restart', A('settings'), pcOnly, (_req, res) => {
    res.json({ ok: true });
    setTimeout(() => ctx.restart?.(), 300);
  });
  r.post('/app/check-updates', A('settings'), async (_req, res) => {
    if (!desktop?.checkUpdates) return res.json({ ok: false, message: 'Mises à jour disponibles uniquement dans l\'application installée' });
    res.json(await desktop.checkUpdates());
  });

  // ---------------- Journal ----------------
  r.get('/audit', A(), (req, res) => res.json({
    entries: audit.recent({ limit: Number(req.query.limit) || 50, before: req.query.before ? Number(req.query.before) : null, action: req.query.action || null }),
  }));

  // ---------------- DEKU VISION ----------------
  const vErr = (m, status = 400) => Object.assign(new Error(m), { status });
  const frameOut = (f) => ({ image: f.base64, width: f.width, height: f.height, region: f.region, masked: f.masked, maskedTitles: f.maskedTitles, ts: f.ts, captureMs: f.captureMs });
  r.get('/vision/status', A('remote'), (_req, res) => res.json({ ...vision.status(), settings: settings.get('vision') }));
  r.post('/vision/enable', A('remote'), body({ type: 'object', properties: { allowProviderUpload: { type: 'boolean' }, confirmed: { type: 'boolean' } }, additionalProperties: false }), (req, res) => {
    // Autorisation explicite obligatoire : l'interface affiche le consentement avant d'envoyer confirmed:true
    if (req.valid.confirmed !== true) throw vErr('Autorisation explicite requise', 428);
    res.json(vision.enable({ allowProviderUpload: req.valid.allowProviderUpload === true, deviceId: req.session.deviceId }));
  });
  r.post('/vision/disable', A('remote'), (req, res) => res.json(vision.disable({ deviceId: req.session.deviceId })));
  r.post('/vision/stop', A('remote'), (req, res) => res.json(vision.emergencyStop({ deviceId: req.session.deviceId })));
  r.get('/vision/monitors', A('remote'), async (_req, res) => res.json({ monitors: await vision.monitors() }));
  r.get('/vision/windows', A('remote'), async (_req, res) => {
    const wins = await vision.windows();
    res.json({ windows: wins.filter((w) => !(settings.get('vision').maskSensitive && vision.isSensitiveTitle(w.title))) });
  });
  const targetSchema = { type: 'object', properties: { monitor: { type: 'integer', minimum: 0, maximum: 8 }, hwnd: { type: 'number' }, question: str(500), goal: str(500), minutes: { type: 'integer', minimum: 1, maximum: 120 }, intervalSec: { type: 'integer', minimum: 10, maximum: 600 } }, additionalProperties: false };
  r.post('/vision/capture', A('remote'), body(targetSchema), async (req, res) => {
    vision.requireEnabled();
    res.json(frameOut(await vision.capture({ monitor: req.valid.monitor || 0, hwnd: req.valid.hwnd || null })));
  });
  r.post('/vision/analyze', A('remote'), body(targetSchema), async (req, res) => {
    vision.requireEnabled();
    const { signal, done } = vision.newAbort();
    try {
      const frame = await vision.capture({ monitor: req.valid.monitor || 0, hwnd: req.valid.hwnd || null });
      const d = await vision.analyze(frame, { question: req.valid.question, signal });
      const id = vision.record({ kind: 'analyze', goal: req.valid.question || null, summary: d.summary, detail: d, provider: d.provider, model: d.model, width: d.width, height: d.height, origin: 'user' });
      res.json({ id, analysis: d, frame: frameOut(frame) });
    } finally { done(); }
  });
  r.post('/vision/do', A('remote'), body({ ...targetSchema, required: ['goal'] }), (req, res) => {
    vision.requireEnabled();
    if (vision.status().busy) throw vErr('Une action visuelle est déjà en cours', 409);
    visionAgent.run({ goal: req.valid.goal, monitor: req.valid.monitor || 0, hwnd: req.valid.hwnd || null, origin: 'user', deviceId: req.session.deviceId })
      .then((result) => vision.emitEvent('done', result))
      .catch((e) => vision.emitEvent('done', { ok: false, finished: false, reason: e.name === 'AbortError' ? 'Interrompu' : e.message, steps: [] }));
    res.json({ ok: true, started: true });
  });
  r.post('/vision/watch', A('remote'), body(targetSchema), (req, res) => res.json(vision.startWatch({ ...req.valid, deviceId: req.session.deviceId })));
  r.delete('/vision/watch', A('remote'), (_req, res) => { vision.stopWatch(); vision.emitEvent('state', vision.status()); res.json(vision.status()); });
  r.get('/vision/history', A('remote'), (_req, res) => res.json({ history: vision.history(60) }));
  r.delete('/vision/history', A('remote'), (req, res) => {
    vision.clearHistory();
    audit.log({ action: 'vision.history_clear', origin: 'user', deviceId: req.session.deviceId });
    res.json({ ok: true });
  });

  // ---------------- MCP (gestion depuis le PC ; appels d'outils via le registre) ----------------
  const mcpSchema = {
    type: 'object',
    properties: {
      name: str(31), transport: { type: 'string', enum: ['stdio', 'http'] }, command: str(300), args: { type: 'array', maxItems: 30, items: str(500) }, url: str(500),
      env: { type: 'object', additionalProperties: str(2000, { allowControl: true }) }, headers: { type: 'object', additionalProperties: str(2000) },
      enabled: { type: 'boolean' }, trust: { type: 'string', enum: ['ask', 'readonly', 'all'] }, confirmed: { type: 'boolean' },
    },
    additionalProperties: false,
  };
  r.get('/mcp', A('mcp'), (_req, res) => res.json({ servers: mcp.list() }));
  r.post('/mcp', A('mcp'), pcOnly, body({ ...mcpSchema, required: ['name', 'transport'] }), async (req, res) => {
    // Un serveur MCP lance un programme sur le PC : confirmation explicite, réservée à la console du PC
    if (req.valid.confirmed !== true) throw vErr('Confirmation requise', 428);
    const { confirmed: _c, ...cfg } = req.valid;
    const s = mcp.add(cfg, { deviceId: req.session.deviceId });
    res.json(cfg.enabled === false ? s : await mcp.connect(s.id));
  });
  r.put('/mcp/:id', A('mcp'), pcOnly, body(mcpSchema), (req, res) => {
    const { confirmed, ...patch } = req.valid;
    if (patch.trust === 'all' && confirmed !== true) throw vErr('Confirmation requise pour autoriser tous les appels sans demande', 428);
    res.json(mcp.update(Number(req.params.id), patch, { deviceId: req.session.deviceId }));
  });
  r.delete('/mcp/:id', A('mcp'), pcOnly, async (req, res) => { await mcp.remove(Number(req.params.id), { deviceId: req.session.deviceId }); res.json({ ok: true }); });
  r.post('/mcp/:id/connect', A('mcp'), async (req, res) => res.json(await mcp.connect(Number(req.params.id))));
  r.post('/mcp/:id/disconnect', A('mcp'), async (req, res) => { await mcp.disconnect(Number(req.params.id)); res.json({ ok: true }); });

  // ---------------- Historique du jour (voix + texte) ----------------
  r.get('/history/today', A('chat'), (_req, res) => res.json({ messages: jarvis.today(), date: new Date().toISOString() }));

  r.use((_req, res) => res.status(404).json({ error: 'Route inconnue' }));
  return r;
}

/** Gestionnaire d'erreurs JSON. */
export function errorHandler(err, req, res, _next) {
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  if (status >= 500 && process.env.NODE_ENV !== 'test') console.error('[api]', req.method, req.path, err);
  const code = err.code === 'ENOENT' ? 404 : err.code === 'EACCES' || err.code === 'EPERM' ? 403 : status;
  const msg = err.code === 'ENOENT' ? 'Fichier ou dossier introuvable' : err.code === 'EACCES' || err.code === 'EPERM' ? 'Accès refusé par Windows' : err.message;
  res.status(code).json({ error: msg, status: code });
}

export { isLoopback };
