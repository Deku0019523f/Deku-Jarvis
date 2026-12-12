// Assemblage du serveur DEKU JARVIS (utilisé par Electron et en ligne de commande).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import { Server as SocketServer } from 'socket.io';
import { createRequire } from 'node:module';

import { ensureDir, defaultDataDir, FRONTEND_DIST } from './config.js';
import { Database } from './database/db.js';
import { Settings } from './core/settings.js';
import { SecretStore, createAesCipher } from './security/secrets.js';
import { AuditLog } from './security/audit.js';
import { AuthService } from './security/auth.js';
import { PairingService } from './security/pairing.js';
import { PathGuard, defaultRoots } from './security/paths.js';
import { CertManager } from './security/certs.js';
import { ConfirmationBroker } from './core/confirmations.js';
import { ToolRegistry } from './core/tool-registry.js';
import { AIManager } from './core/ai-manager.js';
import { Memory } from './core/memory.js';
import { Jarvis } from './core/jarvis.js';
import { TaskManager } from './core/task-manager.js';
import { ScriptLibrary } from './tools/terminal.js';
import { createRouter, errorHandler } from './routes/index.js';
import { setupSockets } from './sockets/index.js';
import { resolveBindAddress, listLanAddresses } from './services/network.js';
import { stopAgents } from './platform/agent.js';
import { screenshotDir } from './tools/screenshot.js';
import { VisionService } from './vision/service.js';
import { VisionAgent } from './vision/agent.js';
import { McpManager } from './mcp/manager.js';

import * as systemTools from './tools/system.js';
import * as appTools from './tools/applications.js';
import * as fileTools from './tools/files.js';
import * as terminalTools from './tools/terminal.js';
import * as browserTools from './tools/browser.js';
import * as screenshotTools from './tools/screenshot.js';
import * as remoteTools from './tools/remote-control.js';
import * as memoryTools from './tools/memory-tools.js';
import * as automationTools from './tools/automation.js';
import * as personalTools from './tools/personal-tools.js';
import * as visionTools from './tools/vision.js';
import * as aiControlTools from './tools/ai-control.js';
import * as mcpTools from './tools/mcp-tools.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(self), microphone=(self), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self' ws: wss:; style-src 'self' 'unsafe-inline'; script-src 'self'; font-src 'self' data:; worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
};

/**
 * @param {{dataDir?:string, ciphers?:Array, adminToken?:string, desktop?:object, frontendDir?:string, log?:Function}} opts
 */
export async function createJarvisServer(opts = {}) {
  const dataDir = ensureDir(opts.dataDir || defaultDataDir());
  const log = opts.log || ((...a) => console.log('[jarvis]', ...a));
  const db = await Database.open(path.join(dataDir, 'jarvis.db'));
  const settings = new Settings(db);
  const ciphers = [...(opts.ciphers || []), createAesCipher(dataDir)];
  const secrets = new SecretStore(db, ciphers);
  const audit = new AuditLog(db);
  const auth = new AuthService({ db, settings, audit, adminToken: opts.adminToken });
  const pairing = new PairingService({ auth, audit });
  const certs = new CertManager(dataDir);

  const memory = new Memory(db);
  const rootsFn = () => {
    const sec = settings.get('security');
    const base = Array.isArray(sec.allowedRoots) && sec.allowedRoots.length ? sec.allowedRoots : defaultRoots();
    const shots = screenshotDir();
    return [...base, ...memory.listProjects().map((p) => p.path), ...(fs.existsSync(shots) ? [shots] : [])];
  };
  // Le dossier de données (base, clés, certificats) n'est jamais accessible aux outils
  const paths = new PathGuard(rootsFn, [dataDir]);

  const confirmations = new ConfirmationBroker({ settings, audit });
  const registry = new ToolRegistry({ settings, audit, confirmations });
  const ai = new AIManager({ settings, secrets, db });
  const jarvis = new Jarvis({ db, settings, memory, ai, registry, audit });
  const scripts = new ScriptLibrary(db);
  scripts.seed();
  const tasks = new TaskManager({ db, registry, audit, getBrain: () => jarvis });

  const vision = new VisionService({ db, settings, audit, confirmations, ai });
  const visionAgent = new VisionAgent({ service: vision, confirmations, audit });
  const mcp = new McpManager({ db, secrets, registry, audit });

  const deps = { db, settings, paths, memory, scripts, tasks, ai, vision, visionAgent, mcp };
  for (const mod of [systemTools, appTools, fileTools, terminalTools, browserTools, screenshotTools, remoteTools, memoryTools, automationTools, personalTools, visionTools, aiControlTools, mcpTools]) {
    mod.register(registry, deps);
  }

  // ---------------- HTTP ----------------
  const state = { servers: [], info: {}, io: null };
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  // Protection DNS rebinding : seuls les noms d'hôte locaux connus sont acceptés
  app.use((req, res, next) => {
    const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    const allowed = new Set(['localhost', '127.0.0.1', '::1', os.hostname().toLowerCase(), `${os.hostname().toLowerCase()}.local`, ...listLanAddresses().map((i) => i.address)]);
    if (!allowed.has(host)) return res.status(421).json({ error: 'Hôte non autorisé' });
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    if (req.secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  app.use(express.json({ limit: '12mb' }));

  const getServerInfo = () => state.info;
  const routerCtx = {
    vision, visionAgent, mcp, auth, pairing, registry, settings, ai, jarvis, memory, scripts, tasks, audit, confirmations, paths, certs, getServerInfo,
    desktop: opts.desktop, version: pkg.version, defaultRoots,
    regenerateCert: () => { const ips = state.info.certIps || []; certs.ensureServerCert(ips, { force: true }); },
    restart: () => opts.desktop?.restart?.(),
  };
  app.use('/api', createRouter(routerCtx));
  app.get('/ca.crt', (_req, res) => {
    res.setHeader('Content-Type', 'application/x-x509-ca-cert');
    res.setHeader('Content-Disposition', 'attachment; filename="deku-jarvis-ca.crt"');
    res.send(certs.caDer());
  });
  app.get('/pair', (req, res) => res.redirect(`/#/pair?code=${encodeURIComponent(String(req.query.code || ''))}`));

  const frontendDir = opts.frontendDir || FRONTEND_DIST;
  if (fs.existsSync(frontendDir)) {
    app.use(express.static(frontendDir, {
      index: 'index.html',
      setHeaders: (res, file) => {
        if (file.endsWith('sw.js') || file.endsWith('index.html') || file.endsWith('manifest.webmanifest')) res.setHeader('Cache-Control', 'no-cache');
        else if (file.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      },
    }));
  } else {
    app.get('/', (_req, res) => res.type('html').send('<h1>DEKU JARVIS</h1><p>Le dashboard n\'est pas compilé : lancez <code>npm run build:frontend</code>.</p>'));
  }
  app.use(errorHandler);

  // ---------------- Serveur d'amorçage (HTTP sur le LAN) ----------------
  // Sert uniquement le certificat et une page d'explication, puis redirige vers HTTPS.
  function bootstrapApp(httpsUrl) {
    const b = express();
    b.disable('x-powered-by');
    b.get('/ca.crt', (_req, res) => {
      res.setHeader('Content-Type', 'application/x-x509-ca-cert');
      res.setHeader('Content-Disposition', 'attachment; filename="deku-jarvis-ca.crt"');
      res.send(certs.caDer());
    });
    b.get(['/', '/pair'], (req, res) => {
      const code = String(req.query.code || '').replace(/[^A-Z0-9]/gi, '');
      const target = `${httpsUrl}/#/pair${code ? `?code=${code}` : ''}`;
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
      res.type('html').send(bootstrapPage({ target, fingerprint: certs.caFingerprint() }));
    });
    b.use((_req, res) => res.redirect(httpsUrl));
    return b;
  }

  async function listen(server, port, host) {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => { server.off('error', reject); resolve(); });
    });
    state.servers.push(server);
    return server;
  }

  async function start() {
    const net = settings.get('network');
    const lanIp = resolveBindAddress(net.bindAddress);
    const io = new SocketServer({ maxHttpBufferSize: 12e6, pingInterval: 20_000, pingTimeout: 25_000, serveClient: false });
    state.io = io;
    setupSockets(io, { ...routerCtx, desktop: opts.desktop });

    const local = http.createServer(app);
    const info = { localUrl: `http://127.0.0.1:${net.httpPort}`, lanIp, https: false, lanUrl: null, pairBaseUrl: null, bootstrapUrl: null, errors: [] };
    const bindAll = lanIp === '0.0.0.0';

    if (!(bindAll && !net.https)) {
      await listen(local, net.httpPort, '127.0.0.1');
      io.attach(local);
    }

    if (lanIp) {
      const shownIp = bindAll ? (listLanAddresses().find((i) => i.private)?.address || '127.0.0.1') : lanIp;
      try {
        if (net.https) {
          const ips = bindAll ? listLanAddresses().map((i) => i.address) : [lanIp];
          info.certIps = ips;
          const cred = certs.ensureServerCert(ips);
          const secure = https.createServer({ key: cred.key, cert: cred.cert }, app);
          await listen(secure, net.httpsPort, lanIp);
          io.attach(secure);
          info.https = true;
          info.lanUrl = `https://${shownIp}:${net.httpsPort}`;
          info.pairBaseUrl = info.lanUrl;
          if (net.bootstrapEnabled) {
            try {
              await listen(http.createServer(bootstrapApp(info.lanUrl)), net.bootstrapPort, lanIp);
              info.bootstrapUrl = `http://${shownIp}:${net.bootstrapPort}`;
              info.pairBaseUrl = info.bootstrapUrl;
            } catch (e) { info.errors.push(`Port d'amorçage ${net.bootstrapPort} : ${e.message}`); }
          }
        } else {
          const plain = bindAll ? local : http.createServer(app);
          await listen(plain, net.httpPort, lanIp);
          io.attach(plain);
          info.lanUrl = `http://${shownIp}:${net.httpPort}`;
          info.pairBaseUrl = info.lanUrl;
        }
      } catch (e) {
        info.errors.push(`Écoute réseau local impossible : ${e.message}`);
      }
    } else {
      info.errors.push('Aucune interface Wi-Fi/Ethernet privée détectée : seul ce PC peut se connecter.');
    }
    state.info = info;
    tasks.start();
    mcp.startAll();
    log(`Console locale : ${info.localUrl}`);
    if (info.lanUrl) log(`Dashboard réseau : ${info.lanUrl}`);
    for (const e of info.errors) log(`⚠ ${e}`);
    return info;
  }

  async function stop() {
    tasks.stop();
    vision.stopActivity('arrêt du serveur');
    await mcp.closeAll();
    stopAgents();
    confirmations.cancelAll('shutdown');
    state.io?.close();
    await Promise.all(state.servers.map((s) => new Promise((r) => { s.closeAllConnections?.(); s.close(() => r()); })));
    state.servers = [];
    db.close();
  }

  return {
    start, stop, app, db, settings, vision, mcp, auth, pairing, registry, ai, jarvis, memory, tasks, audit, confirmations, paths, secrets, certs,
    get info() { return state.info; },
    get io() { return state.io; },
    adminToken: auth.adminToken,
    dataDir,
  };
}

function bootstrapPage({ target, fingerprint }) {
  return `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>DEKU JARVIS — Connexion sécurisée</title>
<style>
body{margin:0;background:#03060c;color:#cfe9ff;font:16px/1.5 system-ui,sans-serif;padding:24px 16px}
.c{max-width:520px;margin:auto}h1{font-size:22px;letter-spacing:.12em;color:#3b82ff;margin:8px 0 4px}
.sub{color:#5fd7ff;font-size:13px;letter-spacing:.2em;text-transform:uppercase}
.card{border:1px solid #12304d;background:#071322;border-radius:14px;padding:16px;margin:16px 0}
a.b{display:block;text-align:center;padding:14px;border-radius:12px;text-decoration:none;font-weight:600;margin:10px 0}
.p{background:#1d6bff;color:#fff}.s{border:1px solid #1d6bff;color:#8cc4ff}
ol{padding-left:20px}small{color:#6d8aa6;word-break:break-all}
</style></head><body><div class="c">
<div class="sub">Assistant personnel</div><h1>DEKU JARVIS</h1>
<div class="card"><b>Étape 1 (recommandée, une seule fois)</b><br>Installez le certificat local pour une connexion chiffrée sans avertissement, nécessaire au micro et à l'installation de l'application.
<a class="b s" href="/ca.crt">Télécharger le certificat</a>
<ol><li>Ouvrez <b>Paramètres → Sécurité → Chiffrement et identifiants → Installer un certificat → Certificat CA</b>.</li><li>Choisissez <b>deku-jarvis-ca.crt</b> dans Téléchargements.</li><li>Revenez ici.</li></ol>
<small>Empreinte SHA-256 : ${fingerprint}</small></div>
<div class="card"><b>Étape 2</b><br>Ouvrez le dashboard sécurisé. Si le certificat n'est pas installé, acceptez l'avertissement du navigateur (Paramètres avancés → Continuer).
<a class="b p" href="${target}">Continuer vers DEKU JARVIS</a></div>
</div></body></html>`;
}
