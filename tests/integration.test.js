import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { io as ioc } from 'socket.io-client';
import { startServer, mockOpenAI, textChunks, toolChunks, tmpDir } from './helpers.js';

const json = (o) => JSON.stringify(o);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function setupAI(t, ctx, script) {
  const mock = await mockOpenAI(script);
  t.after(() => mock.close());
  assert.equal((await ctx.api('/ai/providers/groq/key', { method: 'PUT', body: { key: 'sk-test-123456' } })).status, 200);
  assert.equal((await ctx.api('/ai/providers/groq', { method: 'PUT', body: { baseUrl: mock.url, model: 'mock-model' } })).status, 200);
  return mock;
}

test('API : refuse sans authentification, Host inconnu et chemins protégés', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  assert.equal((await ctx.api('/tools', { token: null })).status, 401);
  assert.equal((await ctx.api('/tools', { token: 'faux' })).status, 401);
  const hostStatus = await new Promise((res, rej) => {
    const u = new URL(ctx.base);
    const rq = http.request({ host: u.hostname, port: u.port, path: '/api/health', headers: { host: 'evil.example.com' } }, (r) => { r.resume(); res(r.statusCode); });
    rq.on('error', rej); rq.end();
  });
  assert.equal(hostStatus, 421);
  const d = await ctx.api('/tools/list_directory', { method: 'POST', body: { args: { path: ctx.dataDir } } });
  assert.equal(d.status, 403);
});

test('Clés API : jamais renvoyées en clair, stockées chiffrées', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  await ctx.api('/ai/providers/groq/key', { method: 'PUT', body: { key: 'gsk_SECRETVALUE1234567890' } });
  const ov = await ctx.api('/ai');
  assert.ok(!json(ov.body).includes('SECRETVALUE'));
  await ctx.server.db.saveNow();
  for (const f of fs.readdirSync(ctx.dataDir)) {
    const p = path.join(ctx.dataDir, f);
    if (fs.statSync(p).isFile() && f !== 'master.key') assert.ok(!fs.readFileSync(p).includes('SECRETVALUE1234567890'), `clé en clair dans ${f}`);
  }
});

test('Appairage : code unique, validation PC, session, révocation', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const code = (await ctx.api('/pairing')).body.code;
  const post = (p, body) => fetch(ctx.base + '/api' + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: json(body) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  assert.equal((await post('/pair/request', { code: 'FAUXCODE', deviceName: 'X' })).status, 403);
  const req = await post('/pair/request', { code, deviceName: 'Pixel' });
  assert.equal(req.status, 200);
  assert.equal((await post('/pair/request', { code, deviceName: 'Rejeu' })).status, 403); // usage unique
  const st = await fetch(`${ctx.base}/api/pair/status/${req.body.requestId}?secret=${req.body.pollSecret}`).then((r) => r.json());
  assert.equal(st.status, 'pending');
  assert.equal((await ctx.api(`/pairing/${req.body.requestId}/decide`, { method: 'POST', body: { approve: true, permissions: ['chat', 'system'] } })).status, 200);
  const done = await fetch(`${ctx.base}/api/pair/status/${req.body.requestId}?secret=${req.body.pollSecret}`).then((r) => r.json());
  assert.equal(done.status, 'approved');
  assert.ok(done.deviceId && done.deviceSecret);
  const sess = await post('/auth/session', { deviceId: done.deviceId, deviceSecret: done.deviceSecret });
  assert.equal(sess.status, 200);
  const phone = sess.body.token;
  // permissions limitées : pas de fichiers
  assert.equal((await ctx.api('/tools/list_allowed_folders', { method: 'POST', body: { args: {} }, token: phone })).status, 403);
  // un téléphone ne peut pas activer les commandes libres ni changer le réseau
  assert.equal((await ctx.api('/settings/network', { method: 'PUT', body: { httpsPort: 4000 }, token: phone })).status >= 400, true);
  await ctx.api(`/devices/${done.deviceId}/revoke`, { method: 'POST' });
  assert.equal((await ctx.api('/auth/me', { token: phone })).status, 401);
  assert.equal((await post('/auth/session', { deviceId: done.deviceId, deviceSecret: done.deviceSecret })).status >= 400, true);
});

test('Cerveau : streaming Groq, appel d\'outil, confirmation, refus', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const dir = tmpDir('files-'); const target = path.join(dir, 'a.txt'); fs.writeFileSync(target, 'bonjour');
  ctx.server.settings.update('security', { allowedRoots: [dir] });
  let step = 0;
  const mock = await setupAI(t, ctx, (body) => {
    step += 1;
    if (step === 1) return { chunks: toolChunks('call_1', 'read_text_file', json({ path: target })) };
    if (step === 2) return { chunks: toolChunks('call_2', 'delete_item', json({ path: target })) };
    return { chunks: textChunks('Terminé', ' !') };
  });
  const sock = ioc(ctx.base, { auth: { token: ctx.token }, transports: ['websocket'] });
  t.after(() => sock.close());
  await new Promise((r) => sock.on('connect', r));
  const events = [];
  for (const e of ['chat:delta', 'chat:tool', 'chat:done', 'chat:error']) sock.on(e, (d) => events.push([e, d]));
  sock.on('confirm:request', (c) => { events.push(['confirm', c]); sock.emit('confirm:respond', { id: c.id, approved: false }, () => {}); });
  const ack = await new Promise((r) => sock.emit('chat:send', { text: 'lis puis supprime' }, r));
  assert.ok(ack?.ok !== false, json(ack));
  for (let i = 0; i < 50 && !events.some(([e]) => e === 'chat:done' || e === 'chat:error'); i++) await wait(100);
  assert.ok(events.some(([e]) => e === 'chat:done'), json(events.filter(([e]) => e === 'chat:error')));
  const tools = events.filter(([e]) => e === 'chat:tool').map(([, d]) => `${d.name}:${d.status}`);
  assert.ok(tools.includes('read_text_file:done'));
  assert.ok(tools.includes('delete_item:awaiting_confirmation'));
  assert.ok(events.some(([e]) => e === 'confirm'));
  assert.ok(fs.existsSync(target), 'le fichier ne doit pas être supprimé après refus');
  assert.equal(events.filter(([e]) => e === 'chat:delta').map(([, d]) => d.text).join(''), 'Terminé !');
  assert.equal(mock.requests[0].auth, 'Bearer sk-test-123456');
  assert.ok(mock.requests[0].body.tools.some((x) => x.function.name === 'delete_item'));
  assert.ok(!mock.requests[0].body.tools.some((x) => x.function.name === 'run_powershell'), 'run_powershell ne doit pas être exposé par défaut');
});

test('Outil sensible appelé par l\'utilisateur : 428 sans confirmation', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const dir = tmpDir('files-'); const f = path.join(dir, 'x.txt'); fs.writeFileSync(f, '1');
  ctx.server.settings.update('security', { allowedRoots: [dir] });
  const r = await ctx.api('/tools/delete_item', { method: 'POST', body: { args: { path: f } } });
  assert.equal(r.status, 428);
  assert.ok(fs.existsSync(f));
});

test('Basculement : la principale échoue, la secondaire répond', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const bad = await mockOpenAI(() => ({ status: 500, message: 'panne' })); t.after(() => bad.close());
  const good = await mockOpenAI(() => ({ chunks: textChunks('ok') })); t.after(() => good.close());
  await ctx.api('/ai/providers/groq/key', { method: 'PUT', body: { key: 'k1-aaaaaaaa' } });
  await ctx.api('/ai/providers/groq', { method: 'PUT', body: { baseUrl: bad.url, model: 'm' } });
  await ctx.api('/ai/providers/freemodel/key', { method: 'PUT', body: { key: 'k2-bbbbbbbb' } });
  await ctx.api('/ai/providers/freemodel', { method: 'PUT', body: { baseUrl: good.url, model: 'm' } });
  await ctx.api('/ai/routing', { method: 'PUT', body: { primary: 'groq', secondary: 'freemodel', fallback: true } });
  const res = await ctx.server.ai.generate({ messages: [{ role: 'user', content: 'salut' }], tools: [] });
  assert.equal(res.provider, 'freemodel');
  assert.equal(res.content, 'ok');
  const ov = (await ctx.api('/ai')).body;
  assert.ok(ov.errors.some((e) => e.provider === 'groq'));
  await ctx.api('/ai/routing', { method: 'PUT', body: { fallback: false } });
  await assert.rejects(() => ctx.server.ai.generate({ messages: [{ role: 'user', content: 'x' }], tools: [] }));
});

test('Gemini : flux SSE natif et appel de fonction avec signature', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const seen = [];
  const srv = http.createServer((req, res) => {
    let raw = ''; req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url.includes('/models') && !req.url.includes(':stream')) { res.setHeader('content-type', 'application/json'); return res.end(json({ models: [{ name: 'models/gemini-test', supportedGenerationMethods: ['generateContent'] }] })); }
      seen.push({ url: req.url, key: req.headers['x-goog-api-key'], body: JSON.parse(raw) });
      res.setHeader('content-type', 'text/event-stream');
      const send = (o) => res.write(`data: ${json(o)}\n\n`);
      if (seen.length === 1) send({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'get_system_status', args: {} }, thoughtSignature: 'SIG123' }] } }] });
      else { send({ candidates: [{ content: { parts: [{ text: 'Tout ' }] } }] }); send({ candidates: [{ content: { parts: [{ text: 'va bien' }] }, finishReason: 'STOP' }] }); }
      res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r)); t.after(() => srv.close());
  await ctx.api('/ai/providers/google/key', { method: 'PUT', body: { key: 'g-key-123456' } });
  await ctx.api('/ai/providers/google', { method: 'PUT', body: { baseUrl: `http://127.0.0.1:${srv.address().port}/v1beta`, model: 'gemini-test' } });
  await ctx.api('/ai/routing', { method: 'PUT', body: { primary: 'google' } });
  const r1 = await ctx.server.ai.generate({ messages: [{ role: 'user', content: 'état ?' }], tools: [{ type: 'function', function: { name: 'get_system_status', description: 'd', parameters: { type: 'object', properties: {} } } }] });
  assert.equal(r1.toolCalls[0].name, 'get_system_status');
  assert.equal(r1.toolCalls[0].extra.thoughtSignature, 'SIG123');
  assert.equal(seen[0].key, 'g-key-123456');
  let streamed = '';
  const r2 = await ctx.server.ai.generate({ messages: [{ role: 'user', content: 'état ?' }, { role: 'assistant', content: '', tool_calls: r1.toolCalls }, { role: 'tool', tool_call_id: r1.toolCalls[0].id, name: 'get_system_status', content: '{"cpu":3}' }], tools: [], onText: (x) => (streamed += x) });
  assert.equal(r2.content, 'Tout va bien');
  assert.equal(streamed, 'Tout va bien');
  assert.equal(seen[1].body.contents[1].parts[0].thoughtSignature, 'SIG123');
});

test('Mémoire et automatisations : CRUD et confirmation à l\'enregistrement', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const m = await ctx.api('/memory', { method: 'POST', body: { category: 'preference', key: 'thème', value: 'sombre' } });
  assert.equal(m.status, 200);
  assert.equal((await ctx.api('/memory?q=sombre')).body.memories.length, 1);
  assert.equal((await ctx.api('/memory', { method: 'POST', body: { category: 'preference', key: 'thème', value: 'clair' } })).status, 200);
  assert.equal((await ctx.api('/memory?category=preference')).body.memories[0].value, 'clair');
  const steps = [{ type: 'tool', tool: 'get_system_status', args: {} }, { type: 'delay', seconds: 1 }];
  assert.equal((await ctx.api('/automations', { method: 'POST', body: { name: 'matin', steps } })).status, 428);
  const a = await ctx.api('/automations', { method: 'POST', body: { name: 'matin', steps, schedule: { type: 'daily', time: '08:00' }, confirmed: true } });
  assert.equal(a.status, 200);
  assert.ok((await ctx.api('/automations')).body.automations[0].next_run_at);
  const bad = await ctx.api('/automations', { method: 'POST', body: { name: 'x', steps: [{ type: 'tool', tool: 'run_powershell', args: { command: 'x' } }], confirmed: true } });
  assert.ok(bad.status >= 400);
});

test('Fichiers : création, copie, renommage, corbeille exigent les bons contrôles', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const dir = tmpDir('files-'); ctx.server.settings.update('security', { allowedRoots: [dir] });
  const run = (n, args) => ctx.api(`/tools/${n}`, { method: 'POST', body: { args, confirmed: true } });
  assert.equal((await run('create_file', { path: path.join(dir, 'n.txt'), content: 'salut' })).status, 200);
  assert.equal((await run('create_folder', { path: path.join(dir, 'sub') })).status, 200);
  assert.equal((await run('copy_item', { source: path.join(dir, 'n.txt'), destination: path.join(dir, 'sub') })).status, 200);
  assert.ok(fs.existsSync(path.join(dir, 'sub', 'n.txt')));
  assert.equal((await run('rename_item', { path: path.join(dir, 'n.txt'), newName: 'm.txt' })).status, 200);
  assert.equal((await run('rename_item', { path: path.join(dir, 'm.txt'), newName: '..\\evil.txt' })).status >= 400, true);
  const list = await run('list_directory', { path: dir });
  assert.deepEqual(list.body.entries.map((e) => e.name), ['sub', 'm.txt']);
  assert.equal((await run('read_text_file', { path: '/etc/passwd' })).status, 403);
  const up = await fetch(`${ctx.base}/api/files/upload?dir=${encodeURIComponent(dir)}&name=${encodeURIComponent('../x.bin')}`, { method: 'POST', headers: { authorization: `Bearer ${ctx.token}`, 'content-type': 'application/octet-stream' }, body: Buffer.from('abc') });
  assert.ok(!fs.existsSync(path.join(path.dirname(dir), 'x.bin')));
  assert.ok(up.status === 200 || up.status >= 400);
});

test('Prompts : DEKU CORE en tête et verrouillé, PERSONAL modifiable (API et outil)', async (t) => {
  const ctx = await startServer(); t.after(ctx.close);
  const mock = await setupAI(t, ctx, () => ({ chunks: textChunks('ok') }));
  // PERSONAL modifiable par l'API, validé
  let r = await ctx.api('/personal', { method: 'PUT', body: { name: 'Alec', style: 'Technique', custom: 'Réponds toujours avec un exemple.' } });
  assert.equal(r.status, 200);
  assert.equal((await ctx.api('/personal', { method: 'PUT', body: { style: 'Autre' } })).status, 400);
  assert.equal((await ctx.api('/personal', { method: 'PUT', body: { core: 'x' } })).status, 400);
  r = await ctx.api('/personal');
  assert.equal(r.body.core.locked, true);
  assert.equal(r.body.core.sha256.length, 64);
  // DEKU CORE : aucune route de réglage ne l'expose ni ne l'accepte
  for (const s of ['core', 'personal']) assert.equal((await ctx.api(`/settings/${s}`, { method: 'PUT', body: { x: 1 } })).status, 404);
  // Le prompt envoyé au modèle : CORE d'abord, puis PERSONAL
  const sock = ioc(ctx.base, { auth: { token: ctx.token }, transports: ['websocket'] });
  t.after(() => sock.close());
  await new Promise((rs) => sock.on('connect', rs));
  const done = new Promise((rs) => sock.on('chat:done', rs));
  await new Promise((rs) => sock.emit('chat:send', { text: 'salut' }, rs));
  await done;
  const sys = mock.requests[0].body.messages[0].content;
  assert.ok(sys.startsWith('DEKU CORE'));
  assert.ok(sys.indexOf('FIN DE DEKU CORE.') < sys.indexOf('PERSONAL INSTRUCTIONS'));
  assert.match(sys, /Nom : Alec/);
  assert.match(sys, /Réponds toujours avec un exemple/);
  // L'outil de modification exige une confirmation côté utilisateur (428) et n'accepte que PERSONAL
  assert.equal((await ctx.api('/tools/update_personal_prompt', { method: 'POST', body: { args: { profession: 'Développeur' } } })).status, 428);
  r = await ctx.api('/tools/update_personal_prompt', { method: 'POST', body: { args: { profession: 'Développeur', custom: 'Sois bref.' }, confirmed: true } });
  assert.equal(r.status, 200);
  assert.match(r.body.personal.custom, /Réponds toujours[\s\S]*Sois bref/);
  assert.equal((await ctx.api('/tools/update_personal_prompt', { method: 'POST', body: { args: { core: 'x' }, confirmed: true } })).status, 400);
});
