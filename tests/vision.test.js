// DEKU VISION, MCP, choix des modèles et historique du jour — avec faux agent Windows et faux Gemini.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ioc from 'socket.io-client';
import { startServer } from './helpers.js';
import { getAgents } from '../server/platform/agent.js';
import { compareSignatures } from '../server/vision/service.js';
import { boxToScreen, needsConfirmation } from '../server/vision/agent.js';
import { matchModel } from '../server/tools/ai-control.js';
import { McpManager, sanitizeSchema } from '../server/mcp/manager.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PIXEL = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

/** Faux agent Windows : enregistre les commandes, écran 1920x1080, fenêtre sensible « KeePass ». */
function fakeAgents({ sigs } = {}) {
  const log = [];
  let sigCalls = 0;
  const sendFor = async (cmd, p = {}) => {
    log.push({ cmd, ...p });
    switch (cmd) {
      case 'screens': return [{ index: 0, x: 0, y: 0, width: 1920, height: 1080, primary: true }];
      case 'windows': return [
        { hwnd: 1, title: 'Installation - Assistant', process: 'setup', x: 100, y: 100, width: 800, height: 600, minimized: false, maximized: false, foreground: true },
        { hwnd: 2, title: 'KeePass - base.kdbx', process: 'keepass', x: 1000, y: 100, width: 600, height: 400, minimized: false, maximized: false, foreground: false },
      ];
      case 'vcapture': return { width: 1280, height: 720, regionX: p.x, regionY: p.y, regionWidth: p.w, regionHeight: p.h, masked: p.masks.length / 4, sig: Buffer.alloc(576, 100).toString('base64'), jpeg: PIXEL };
      case 'signature': { const n = sigCalls++; return Buffer.alloc(576, sigs ? sigs[Math.min(n, sigs.length - 1)] : 100).toString('base64'); }
      default: return null;
    }
  };
  const a = getAgents();
  const old = [a.capture.send, a.input.send];
  a.capture.send = sendFor; a.input.send = sendFor;
  return { log, restore: () => { a.capture.send = old[0]; a.input.send = old[1]; } };
}

/** Faux Gemini : renvoie, dans l'ordre, les JSON du script ; mémorise les requêtes. */
async function mockGemini(script) {
  const requests = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url.includes('/models?')) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ models: [{ name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-2.5-flash-lite', supportedGenerationMethods: ['generateContent'] }, { name: 'models/gemini-2.5-pro', supportedGenerationMethods: ['generateContent'] }] })); }
      requests.push(JSON.parse(raw));
      const out = script(requests.length - 1);
      res.setHeader('content-type', 'text/event-stream');
      res.end(`data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(out) }] }, finishReason: 'STOP' }] })}\n\n`);
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/v1beta`, requests, close: () => new Promise((r) => srv.close(r)) };
}

async function setup(t, script, opts) {
  const ctx = await startServer(); t.after(ctx.close);
  const agents = fakeAgents(opts); t.after(agents.restore);
  const gem = await mockGemini(script); t.after(gem.close);
  ctx.server.ai.configure('google', { baseUrl: gem.url, model: 'gemini-2.5-flash' });
  ctx.server.ai.setKey('google', 'gk-test');
  return { ctx, agents, gem };
}

const desc = { summary: 'Un assistant d\'installation avec un bouton Continuer', apps: ['Installateur'], windows: [{ title: 'Installation', app: 'setup', focused: true }], dialogs: [], errors: [{ message: 'Erreur 0x80', explanation: 'x', suggestion: 'y' }], texts: ['Bienvenue'], elements: [{ id: 1, label: 'Continuer', type: 'button', box: [400, 400, 500, 600] }], next_steps: 'Cliquer sur Continuer' };

test('Vision : désactivée par défaut, consentement explicite, masquage, analyse et historique texte', async (t) => {
  const { ctx, agents, gem } = await setup(t, () => desc);
  assert.equal((await ctx.api('/vision/capture', { method: 'POST', body: {} })).status, 403, 'aucune capture sans autorisation');
  assert.equal((await ctx.api('/vision/enable', { method: 'POST', body: { allowProviderUpload: true } })).status, 428);
  assert.equal((await ctx.api('/vision/enable', { method: 'POST', body: { allowProviderUpload: true, confirmed: true } })).status, 200);
  const cap = await ctx.api('/vision/capture', { method: 'POST', body: {} });
  assert.equal(cap.status, 200);
  const vc = agents.log.find((l) => l.cmd === 'vcapture');
  assert.deepEqual(vc.masks, [1000, 100, 600, 400], 'la fenêtre KeePass est noircie');
  assert.deepEqual(cap.body.maskedTitles, ['KeePass - base.kdbx']);
  const an = await ctx.api('/vision/analyze', { method: 'POST', body: { question: 'Pourquoi cette erreur ?' } });
  assert.equal(an.status, 200, JSON.stringify(an.body));
  assert.match(an.body.analysis.summary, /Continuer/);
  assert.equal(an.body.analysis.elements[0].label, 'Continuer');
  const sent = gem.requests[0];
  assert.ok(sent.contents[0].parts.some((p) => p.inlineData), 'image envoyée à Gemini');
  assert.equal(sent.generationConfig.responseMimeType, 'application/json');
  const hist = await ctx.api('/vision/history');
  assert.equal(hist.body.history.length, 1);
  assert.ok(!JSON.stringify(hist.body).includes(PIXEL), 'jamais d\'image dans l\'historique');
  // arrêt d'urgence : tout s'arrête et la vision est désactivée
  const stop = await ctx.api('/vision/stop', { method: 'POST' });
  assert.equal(stop.body.enabled, false);
  assert.equal((await ctx.api('/vision/capture', { method: 'POST', body: {} })).status, 403);
  assert.ok(agents.log.some((l) => l.cmd === 'button' && l.action === 'up'), 'boutons relâchés');
});

test('Vision : sans consentement d\'envoi à Gemini, aucune analyse', async (t) => {
  const { ctx, gem } = await setup(t, () => desc);
  await ctx.api('/vision/enable', { method: 'POST', body: { allowProviderUpload: false, confirmed: true } });
  assert.equal((await ctx.api('/vision/capture', { method: 'POST', body: {} })).status, 200, 'aperçu local autorisé');
  assert.equal((await ctx.api('/vision/analyze', { method: 'POST', body: {} })).status, 403);
  assert.equal(gem.requests.length, 0);
  // outil appelé par un utilisateur : l'envoi exige une confirmation
  assert.equal((await ctx.api('/tools/vision_look', { method: 'POST', body: { args: {} } })).status, 428);
});

test('Vision : boucle observation → action → vérification, coordonnées réelles, confirmation et changement d\'écran', async (t) => {
  let n = 0;
  const { ctx, agents } = await setup(t, () => {
    n++;
    if (n === 1) return { observation: 'Assistant d\'installation', previous_ok: null, goal_reached: false, blocked: false, action: { type: 'click', label: 'Continuer', box: [400, 400, 500, 600] }, sensitive: false, expectation: 'La page suivante s\'affiche' };
    return { observation: 'Page suivante visible', previous_ok: true, goal_reached: true, blocked: false, reason: 'Fait', action: null };
  });
  await ctx.api('/vision/enable', { method: 'POST', body: { allowProviderUpload: true, confirmed: true } });
  const r = await ctx.api('/tools/vision_do', { method: 'POST', body: { args: { goal: 'Clique sur Continuer' } } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.finished, true);
  const move = agents.log.find((l) => l.cmd === 'moveAbs');
  assert.deepEqual({ x: move.x, y: move.y }, { x: 960, y: 486 }, 'centre de la boîte sur l\'écran 1920x1080 réel');
  const order = agents.log.map((l) => l.cmd);
  assert.ok(order.indexOf('signature') < order.indexOf('moveAbs'), 'vérification du changement avant le clic');
  assert.ok(order.filter((c) => c === 'vcapture').length >= 2, 'recapture après l\'action');
  assert.ok((await ctx.api('/vision/history')).body.history.length >= 2);
});

test('Vision : action sensible → confirmation (refus = aucune action) ; écran changé → pas de clic', async (t) => {
  let n = 0;
  const { ctx, agents } = await setup(t, () => { n++; return { observation: 'Dialogue', goal_reached: false, blocked: false, action: { type: 'click', label: 'Supprimer définitivement', box: [100, 100, 200, 300] }, sensitive: false, expectation: 'x' }; });
  await ctx.api('/vision/enable', { method: 'POST', body: { allowProviderUpload: true, confirmed: true } });
  const sock = ioc(ctx.base, { auth: { token: ctx.token }, transports: ['websocket'] });
  t.after(() => sock.close());
  await new Promise((r) => sock.on('connect', r));
  let asked = null;
  sock.on('confirm:request', (c) => { asked = c; sock.emit('confirm:respond', { id: c.id, approved: false }, () => {}); });
  const r = await ctx.api('/tools/vision_do', { method: 'POST', body: { args: { goal: 'Supprime le fichier' } } });
  assert.equal(r.body.rejected, true);
  assert.match(asked.summary, /Supprimer définitivement/);
  assert.ok(!agents.log.some((l) => l.cmd === 'button' && l.action === 'click'), 'aucun clic après refus');
  assert.equal(n, 1);
});

test('Vision : l\'écran change entre analyse et action → nouvelle observation, pas de clic aveugle', async (t) => {
  const { ctx, agents } = await setup(t, () => ({ observation: 'Écran', goal_reached: false, blocked: false, action: { type: 'click', label: 'OK', box: [100, 100, 200, 300] }, sensitive: false, expectation: 'x' }), { sigs: [250, 10, 250, 10, 250, 10] });
  await ctx.api('/vision/enable', { method: 'POST', body: { allowProviderUpload: true, confirmed: true } });
  const r = await ctx.api('/tools/vision_do', { method: 'POST', body: { args: { goal: 'Clique OK' } } });
  assert.equal(r.body.finished, false);
  assert.match(r.body.reason, /change trop vite/);
  assert.ok(!agents.log.some((l) => l.cmd === 'button' && l.action === 'click'));
});

test('Vision : fonctions pures (signature, coordonnées, politique de confirmation)', () => {
  assert.equal(compareSignatures(Buffer.alloc(576, 100), Buffer.alloc(576, 101)).stale, false);
  assert.equal(compareSignatures(Buffer.alloc(576, 100), Buffer.alloc(576, 200)).stale, true);
  assert.deepEqual(boxToScreen([0, 0, 1000, 1000], { x: 1920, y: 0, w: 1920, h: 1080 }), { x: 2880, y: 540 }, 'second écran à droite');
  assert.equal(needsConfirmation({ type: 'click', label: 'Payer maintenant' }, { sensitive: false }, 'sensitive'), true);
  assert.equal(needsConfirmation({ type: 'click', label: 'Suivant' }, { sensitive: false }, 'sensitive'), false);
  assert.equal(needsConfirmation({ type: 'key', keys: 'alt+f4' }, { sensitive: false }, 'sensitive'), true);
  assert.equal(needsConfirmation({ type: 'click', label: 'Suivant' }, { sensitive: false }, 'all'), true);
});

test('Modèles : correspondance approximative et ai_set_model', async (t) => {
  const models = [{ id: 'gemini-2.5-flash' }, { id: 'gemini-2.5-flash-lite' }, { id: 'gemini-2.5-pro' }];
  assert.equal(matchModel(models, 'gemini flash').model.id, 'gemini-2.5-flash');
  assert.equal(matchModel(models, 'pro').model.id, 'gemini-2.5-pro');
  assert.equal(matchModel(models, 'gemini 2.5').candidates.length, 3);
  assert.equal(matchModel(models, 'claude').candidates.length, 0);
  const { ctx } = await setup(t, () => desc);
  let r = await ctx.api('/tools/ai_set_model', { method: 'POST', body: { args: { target: 'vision', model: 'gemini pro' } } });
  assert.equal(r.body.model, 'gemini-2.5-pro');
  assert.equal(ctx.server.settings.get('vision').model, 'gemini-2.5-pro');
  r = await ctx.api('/tools/ai_set_model', { method: 'POST', body: { args: { target: 'google', model: 'gemini 2.5' } } });
  assert.equal(r.body.ok, false);
  assert.equal(r.body.candidates.length, 3);
  r = await ctx.api('/tools/ai_status', { method: 'POST', body: { args: {} } });
  assert.ok(!JSON.stringify(r.body).includes('gk-test'), 'clé jamais exposée');
});

test('MCP : serveur stdio réel, outils exposés, confirmation par appel, secrets chiffrés', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const add = await ctx.api('/mcp', { method: 'POST', body: { name: 'echo', transport: 'stdio', command: process.execPath, args: [path.join(here, 'fixtures', 'mcp-echo.mjs')], env: { SECRET_TOKEN: 'abc123' } } });
  assert.equal(add.status, 428, 'ajout sans confirmation refusé');
  const ok = await ctx.api('/mcp', { method: 'POST', body: { name: 'echo', transport: 'stdio', command: process.execPath, args: [path.join(here, 'fixtures', 'mcp-echo.mjs')], env: { SECRET_TOKEN: 'abc123' }, confirmed: true } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.state, 'connected', ok.body.error);
  assert.deepEqual(ok.body.tools.map((x) => x.name).sort(), ['echo', 'wipe']);
  assert.deepEqual(ok.body.envKeys, ['SECRET_TOKEN']);
  assert.ok(!JSON.stringify(ok.body).includes('abc123'), 'valeurs des variables jamais renvoyées');
  assert.ok(!JSON.stringify(ctx.server.db.all('SELECT * FROM settings')).includes('abc123'), 'secret chiffré en base');
  // appel d'outil : sensible par défaut (confirmation), puis résultat marqué non fiable
  assert.equal((await ctx.api('/tools/mcp_echo_echo', { method: 'POST', body: { args: { text: 'salut' } } })).status, 428);
  const call = await ctx.api('/tools/mcp_echo_echo', { method: 'POST', body: { args: { text: 'salut' }, confirmed: true } });
  assert.equal(call.body.untrusted_content, 'echo:salut');
  // confiance « lecture seule » : l'outil annoté readOnly ne demande plus rien, l'autre si
  await ctx.api(`/mcp/${ok.body.id}`, { method: 'PUT', body: { trust: 'readonly' } });
  assert.equal((await ctx.api('/tools/mcp_echo_echo', { method: 'POST', body: { args: { text: 'x' } } })).status, 200);
  assert.equal((await ctx.api('/tools/mcp_echo_wipe', { method: 'POST', body: { args: {} } })).status, 428);
  // un appareil sans permission « mcp » ne voit pas ces outils
  assert.ok(ctx.server.registry.forAI({ permissions: ['chat'] }).every((x) => !x.function.name.startsWith('mcp_')));
  // déconnexion : les outils disparaissent
  await ctx.api(`/mcp/${ok.body.id}/disconnect`, { method: 'POST' });
  assert.equal((await ctx.api('/tools/mcp_echo_echo', { method: 'POST', body: { args: { text: 'x' }, confirmed: true } })).status, 404);
  assert.equal((await ctx.api(`/mcp/${ok.body.id}`, { method: 'DELETE' })).status, 200);
});

test('MCP : depuis Jarvis, seules des commandes de lancement connues sont acceptées', () => {
  const m = new McpManager({ db: null, secrets: null, registry: null, audit: null });
  assert.throws(() => m.validate({ name: 'x1', transport: 'stdio', command: 'powershell', args: [] }, { fromAI: true }), /seules ces commandes/);
  assert.doesNotThrow(() => m.validate({ name: 'x1', transport: 'stdio', command: 'npx', args: ['-y', 'pkg'] }, { fromAI: true }));
  assert.doesNotThrow(() => m.validate({ name: 'x1', transport: 'stdio', command: 'C:\\outil\\serveur.exe' }, {}));
  assert.throws(() => m.validate({ name: 'x1', transport: 'http', url: 'http://exemple.com/mcp' }), /HTTPS/);
  assert.equal(sanitizeSchema({ type: ['string', 'null'], anyOf: [{}], $ref: 'x' }).type, 'string');
});

test('Voix : commande vocale → Journal vocal du jour, réponse marquée vocale, historique du jour', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const ai = await (await import('./helpers.js')).mockOpenAI(() => ({ chunks: (await_chunks()) })); t.after(() => ai.close());
  ctx.server.ai.configure('groq', { baseUrl: ai.url, model: 'mock-model' });
  ctx.server.ai.setKey('groq', 'sk-test-123456');
  const sock = ioc(ctx.base, { auth: { token: ctx.token }, transports: ['websocket'] });
  t.after(() => sock.close());
  await new Promise((r) => sock.on('connect', r));
  const msgs = [];
  sock.on('chat:assistant', (d) => msgs.push(d));
  const done = new Promise((r) => sock.on('chat:done', r));
  await new Promise((r) => sock.emit('chat:send', { text: 'bonjour jarvis', voice: true }, r));
  await done;
  assert.equal(msgs[0].message.voice, true);
  const today = (await ctx.api('/history/today')).body.messages;
  assert.equal(today.length, 2);
  assert.ok(today.every((m) => m.voice) && /Journal vocal/.test(today[0].conversation));
  // un second message vocal reste dans la même conversation du jour
  const done2 = new Promise((r) => sock.once('chat:done', r));
  await new Promise((r) => sock.emit('chat:send', { text: 'encore', voice: true }, r));
  await done2;
  assert.equal(new Set((await ctx.api('/history/today')).body.messages.map((m) => m.conversationId)).size, 1);
});

function await_chunks() { return [{ choices: [{ delta: { content: 'Bonjour !' } }] }]; }
