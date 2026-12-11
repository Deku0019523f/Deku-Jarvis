// Outils mémoire et projets exposés à Jarvis.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { runPSJson } from '../platform/powershell.js';
import { MEMORY_CATEGORIES } from '../core/memory.js';

function waitForPort(port, timeoutMs = 45_000) {
  const end = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const attempt = () => {
      const s = net.connect({ port, host: '127.0.0.1' });
      s.once('connect', () => { s.destroy(); resolve(true); });
      s.once('error', () => {
        s.destroy();
        if (Date.now() > end) resolve(false); else setTimeout(attempt, 1500);
      });
    };
    attempt();
  });
}

function checkPort(port) {
  return new Promise((resolve) => {
    const s = net.connect({ port, host: '127.0.0.1' });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => { s.destroy(); resolve(false); });
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
}

const EDITORS = {
  vscode: { program: 'code', fallback: ['%LOCALAPPDATA%\\Programs\\Microsoft VS Code\\Code.exe', '%ProgramFiles%\\Microsoft VS Code\\Code.exe'] },
  cursor: { program: 'cursor', fallback: ['%LOCALAPPDATA%\\Programs\\cursor\\Cursor.exe'] },
  explorer: { program: 'explorer.exe', fallback: [] },
};

export async function openProject(project, { run = true, paths }) {
  const dir = paths.resolveProject(project.path);
  if (!fs.existsSync(dir)) throw new Error(`Dossier du projet introuvable : ${dir}`);
  const editor = EDITORS[project.editor] || EDITORS.vscode;
  const steps = [];
  await runPSJson(`
    $exe = $null
    $c = Get-Command $A.program -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($c) { $exe = $c.Source }
    if (-not $exe) { foreach ($f in $A.fallback) { $p = [Environment]::ExpandEnvironmentVariables($f); if (Test-Path $p) { $exe = $p; break } } }
    if (-not $exe) { throw "Éditeur introuvable : $($A.program)" }
    Start-Process -FilePath $exe -ArgumentList ('"' + $A.dir + '"') -WindowStyle Hidden
    'true'
  `, { program: editor.program, fallback: editor.fallback, dir });
  steps.push(`Dossier ouvert dans ${project.editor === 'explorer' ? 'l\'Explorateur' : project.editor}`);

  let server = null;
  if (run && project.start_command) {
    if (project.port && await checkPort(project.port)) {
      steps.push(`Le serveur tourne déjà sur le port ${project.port}`);
      server = { running: true, alreadyRunning: true, port: project.port };
    } else {
      // Commande configurée par l'utilisateur, exécutée dans une fenêtre PowerShell visible
      await runPSJson(`
        Start-Process -FilePath 'powershell.exe' -WorkingDirectory $A.dir -ArgumentList @('-NoExit', '-NoProfile', '-Command', $A.cmd)
        'true'
      `, { dir, cmd: `$host.UI.RawUI.WindowTitle = 'JARVIS - ${project.name.replace(/'/g, '')}'; ${project.start_command}` });
      steps.push(`Commande lancée : ${project.start_command}`);
      if (project.port) {
        const up = await waitForPort(project.port);
        server = { running: up, port: project.port, url: project.url || `http://localhost:${project.port}` };
        steps.push(up ? `Serveur opérationnel sur le port ${project.port}` : `Le port ${project.port} ne répond pas encore après 45 s`);
      }
    }
  }
  return { ok: true, project: project.name, path: dir, steps, server };
}

export function register(registry, { memory, paths }) {
  registry.register({
    name: 'remember',
    title: 'Mémoriser',
    description: `Mémoriser durablement une information utile sur l'utilisateur (préférence, application favorite, habitude, note, contact, élément de conversation). Catégories : ${MEMORY_CATEGORIES.join(', ')}. Une même clé est mise à jour.`,
    permission: 'chat',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: MEMORY_CATEGORIES },
        key: { type: 'string', maxLength: 120, description: 'Intitulé court, ex. "navigateur préféré"' },
        value: { type: 'string', maxLength: 4000 },
      },
      required: ['category', 'key', 'value'],
      additionalProperties: false,
    },
    risk: 'write',
    summary: (a) => `Mémoriser ${a.category} « ${a.key} » = ${a.value.slice(0, 100)}`,
    handler: async (a, ctx) => ({ ok: true, memory: memory.remember({ ...a, source: ctx.origin === 'ai' ? 'jarvis' : 'user' }) }),
  });

  registry.register({
    name: 'recall',
    title: 'Rechercher en mémoire',
    description: 'Rechercher dans la mémoire de Jarvis (préférences, notes, habitudes…).',
    permission: 'chat',
    parameters: { type: 'object', properties: { query: { type: 'string', maxLength: 200 } }, additionalProperties: false },
    handler: async ({ query }) => ({ results: memory.search(query || '') }),
  });

  registry.register({
    name: 'forget',
    title: 'Oublier',
    description: 'Supprimer un souvenir par son identifiant (obtenu via recall).',
    permission: 'chat',
    parameters: { type: 'object', properties: { id: { type: 'integer', minimum: 1 } }, required: ['id'], additionalProperties: false },
    risk: 'sensitive',
    summary: (a) => {
      const m = memory.get(a.id);
      return m ? `Oublier « ${m.key} » (${m.category})` : `Oublier le souvenir #${a.id}`;
    },
    handler: async ({ id }) => ({ ok: memory.forget(id) }),
  });

  registry.register({
    name: 'list_projects',
    title: 'Projets',
    description: 'Lister les projets connus (nom, dossier, commande de démarrage, port).',
    permission: 'apps',
    handler: async () => ({ projects: memory.listProjects() }),
  });

  registry.register({
    name: 'save_project',
    title: 'Enregistrer un projet',
    description: 'Enregistrer ou mettre à jour un projet : nom, dossier, éditeur (vscode, cursor, explorer), commande de démarrage (ex. "npm run dev"), port du serveur.',
    permission: 'apps',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', maxLength: 80 },
        path: { type: 'string', maxLength: 1000 },
        editor: { type: 'string', enum: Object.keys(EDITORS), default: 'vscode' },
        start_command: { type: 'string', maxLength: 500 },
        port: { type: 'integer', minimum: 1, maximum: 65535 },
        url: { type: 'string', maxLength: 500 },
        notes: { type: 'string', maxLength: 2000 },
      },
      required: ['name', 'path'],
      additionalProperties: false,
    },
    // Une commande de démarrage sera exécutée plus tard : confirmation obligatoire
    risk: (a) => (a.start_command ? 'sensitive' : 'write'),
    summary: (a) => `Enregistrer le projet ${a.name} (${a.path})${a.start_command ? ` — commande : ${a.start_command}` : ''}`,
    check: (a) => {
      const p = path.resolve(a.path);
      if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error(`Dossier introuvable : ${p}`);
      paths.assertProjectPathAllowed(p);
    },
    handler: async (a) => ({ ok: true, project: memory.saveProject({ ...a, path: path.resolve(a.path) }) }),
  });

  registry.register({
    name: 'open_project',
    title: 'Ouvrir un projet',
    description: 'Ouvrir un projet connu dans son éditeur (VS Code…), lancer sa commande de démarrage et vérifier que le serveur répond. Ex. « ouvre VS Code et lance mon projet Premium225 ».',
    permission: 'apps',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', maxLength: 80 }, run: { type: 'boolean', default: true, description: 'Lancer la commande de démarrage' } },
      required: ['name'],
      additionalProperties: false,
    },
    risk: 'write',
    timeoutMs: 90_000,
    summary: (a) => `Ouvrir le projet ${a.name}${a.run === false ? '' : ' et le démarrer'}`,
    check: (a) => {
      if (!memory.findProject(a.name)) throw new Error(`Projet « ${a.name} » inconnu. Projets : ${memory.listProjects().map((p) => p.name).join(', ') || 'aucun'}. Utilisez search_files puis save_project pour l'enregistrer.`);
    },
    handler: async ({ name, run }) => openProject(memory.findProject(name), { run, paths }),
  });
}
