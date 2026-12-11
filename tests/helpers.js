import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createJarvisServer } from '../server/app.js';

export const tmpDir = (p = 'jv-') => fs.mkdtempSync(path.join(os.tmpdir(), p));

export function freePort() {
  return new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
}

/** Serveur Jarvis complet sur un port libre, sans HTTPS. */
export async function startServer(extra = {}) {
  const dataDir = tmpDir();
  const server = await createJarvisServer({ dataDir, adminToken: 'testadmin', log: () => {}, ...extra });
  const port = await freePort();
  server.settings.update('network', { httpPort: port, https: false, bootstrapEnabled: false });
  await server.start();
  const base = `http://127.0.0.1:${port}`;
  const login = await fetch(`${base}/api/auth/admin`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ adminToken: 'testadmin' }) }).then((r) => r.json());
  const api = async (p, { method = 'GET', body, token = login.token } = {}) => {
    const r = await fetch(`${base}/api${p}`, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const j = await r.json().catch(() => ({}));
    return { status: r.status, body: j };
  };
  return { server, base, api, token: login.token, dataDir, close: () => server.stop() };
}

/** Faux serveur compatible OpenAI : `script` renvoie, pour chaque requête, une liste d'évènements. */
export async function mockOpenAI(script) {
  const requests = [];
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.url.endsWith('/models')) { res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ data: [{ id: 'mock-model' }] })); }
      const body = JSON.parse(raw || '{}');
      requests.push({ url: req.url, auth: req.headers.authorization, body });
      const out = script(body, requests.length);
      if (out.status) { res.statusCode = out.status; res.setHeader('content-type', 'application/json'); return res.end(JSON.stringify({ error: { message: out.message || 'erreur' } })); }
      res.setHeader('content-type', 'text/event-stream');
      for (const chunk of out.chunks) res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${srv.address().port}/v1`, requests, close: () => new Promise((r) => srv.close(r)) };
}

export const textChunks = (...parts) => parts.map((t) => ({ choices: [{ delta: { content: t } }] }));
export const toolChunks = (id, name, args) => [
  { choices: [{ delta: { tool_calls: [{ index: 0, id, type: 'function', function: { name, arguments: args.slice(0, 5) } }] } }] },
  { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(5) } }] } }] },
];
