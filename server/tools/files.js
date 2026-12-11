// Gestion des fichiers, toujours limitée aux dossiers autorisés (PathGuard).
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { IS_WINDOWS } from '../config.js';
import { runPSJson } from '../platform/powershell.js';

const MAX_READ = 200 * 1024;

const kindOf = (name, isDir) => {
  if (isDir) return 'folder';
  const ext = path.extname(name).toLowerCase();
  if (['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(ext)) return 'image';
  if (['.mp4', '.mkv', '.avi', '.mov', '.webm'].includes(ext)) return 'video';
  if (['.mp3', '.wav', '.ogg', '.m4a', '.flac'].includes(ext)) return 'audio';
  if (['.zip', '.rar', '.7z', '.tar', '.gz'].includes(ext)) return 'archive';
  if (['.pdf', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx', '.odt'].includes(ext)) return 'document';
  if (['.js', '.ts', '.tsx', '.jsx', '.py', '.json', '.html', '.css', '.md', '.txt', '.ps1', '.java', '.kt', '.php', '.sql', '.env', '.yml', '.yaml', '.xml', '.csv', '.log'].includes(ext)) return 'text';
  if (['.exe', '.msi', '.bat', '.cmd'].includes(ext)) return 'executable';
  return 'file';
};

async function entryInfo(full, name) {
  try {
    const st = await fs.stat(full);
    return { name, path: full, kind: kindOf(name, st.isDirectory()), size: st.isDirectory() ? null : st.size, modified: st.mtimeMs };
  } catch {
    return { name, path: full, kind: 'unknown', size: null, modified: null };
  }
}

async function exists(p) {
  try { await fs.access(p); return true; } catch { return false; }
}

export async function listDir(dir, { showHidden = false } = {}) {
  const items = await fs.readdir(dir, { withFileTypes: true });
  const out = [];
  for (const d of items) {
    if (!showHidden && (d.name.startsWith('.') || d.name === 'desktop.ini' || d.name.startsWith('~$') || d.name === 'Thumbs.db')) continue;
    out.push(await entryInfo(path.join(dir, d.name), d.name));
  }
  out.sort((a, b) => {
    const fa = a.kind === 'folder' ? 0 : 1;
    const fb = b.kind === 'folder' ? 0 : 1;
    return fa - fb || a.name.localeCompare(b.name, 'fr');
  });
  return out;
}

export async function searchFiles(roots, query, { maxResults = 50, maxDepth = 6, extensions = null, signal } = {}) {
  const q = query.toLowerCase();
  const results = [];
  const queue = roots.map((r) => ({ dir: r, depth: 0 }));
  let visited = 0;
  const skip = new Set(['node_modules', '.git', '$recycle.bin', 'appdata', '.cache', '__pycache__', 'venv', '.venv', 'dist', 'build']);
  while (queue.length && results.length < maxResults && visited < 20_000) {
    if (signal?.aborted) break;
    const { dir, depth } = queue.shift();
    visited += 1;
    let items;
    try { items = await fs.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of items) {
      const full = path.join(dir, d.name);
      const lower = d.name.toLowerCase();
      if (lower.includes(q) && (!extensions || d.isDirectory() || extensions.includes(path.extname(lower)))) {
        results.push(await entryInfo(full, d.name));
        if (results.length >= maxResults) break;
      }
      if (d.isDirectory() && depth < maxDepth && !skip.has(lower) && !lower.startsWith('.')) queue.push({ dir: full, depth: depth + 1 });
    }
  }
  return results;
}

async function copyRecursive(src, dest) {
  await fs.cp(src, dest, { recursive: true, errorOnExist: true, force: false });
}

/** Envoie à la Corbeille sous Windows (récupérable) ; suppression définitive ailleurs. */
async function moveToTrash(p) {
  if (!IS_WINDOWS) {
    await fs.rm(p, { recursive: true, force: false });
    return 'deleted';
  }
  await runPSJson(`
    Add-Type -AssemblyName Microsoft.VisualBasic
    if (Test-Path -LiteralPath $A.path -PathType Container) {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($A.path, 'OnlyErrorDialogs', 'SendToRecycleBin')
    } else {
      [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($A.path, 'OnlyErrorDialogs', 'SendToRecycleBin')
    }
    'true'
  `, { path: p });
  return 'recycled';
}

const P = (description) => ({ type: 'string', maxLength: 1000, description });

export function register(registry, { paths, settings }) {
  const guard = (p) => paths.resolve(p);

  registry.register({
    name: 'list_allowed_folders',
    title: 'Dossiers autorisés',
    description: 'Lister les dossiers racines auxquels Jarvis a accès (Bureau, Documents, Téléchargements…, projets).',
    permission: 'files',
    handler: async () => ({ roots: paths.roots().filter((r) => fss.existsSync(r)).map((r) => ({ name: path.basename(r), path: r })) }),
  });

  registry.register({
    name: 'list_directory',
    title: 'Parcourir un dossier',
    description: 'Lister le contenu d\'un dossier (fichiers et sous-dossiers, taille, date).',
    permission: 'files',
    parameters: { type: 'object', properties: { path: P('Chemin absolu du dossier'), showHidden: { type: 'boolean' } }, required: ['path'], additionalProperties: false },
    handler: async ({ path: p, showHidden }) => {
      const dir = guard(p);
      const entries = await listDir(dir, { showHidden });
      const parent = paths.isRoot(dir) ? null : path.dirname(dir);
      return { path: dir, parent, count: entries.length, entries: entries.slice(0, 1000) };
    },
  });

  registry.register({
    name: 'search_files',
    title: 'Rechercher des fichiers',
    description: 'Rechercher des fichiers ou dossiers par nom dans les dossiers autorisés (ou dans un dossier précis).',
    permission: 'files',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 2, maxLength: 120 },
        folder: P('Dossier où chercher (optionnel)'),
        extensions: { type: 'array', items: { type: 'string', maxLength: 10 }, maxItems: 10, description: 'ex. [".pdf", ".docx"]' },
        maxResults: { type: 'integer', minimum: 1, maximum: 200, default: 50 },
      },
      required: ['query'],
      additionalProperties: false,
    },
    timeoutMs: 45_000,
    handler: async ({ query, folder, extensions, maxResults }) => {
      const roots = folder ? [guard(folder)] : paths.roots();
      const ext = extensions?.map((e) => (e.startsWith('.') ? e : `.${e}`).toLowerCase());
      const results = await searchFiles(roots, query, { maxResults, extensions: ext });
      return { count: results.length, results };
    },
  });

  registry.register({
    name: 'read_text_file',
    title: 'Lire un fichier texte',
    description: 'Lire le contenu d\'un fichier texte (max 200 Ko).',
    permission: 'files',
    parameters: { type: 'object', properties: { path: P('Chemin du fichier') }, required: ['path'], additionalProperties: false },
    handler: async ({ path: p }) => {
      const file = guard(p);
      const st = await fs.stat(file);
      if (st.isDirectory()) throw new Error('C\'est un dossier');
      const fh = await fs.open(file, 'r');
      try {
        const buf = Buffer.alloc(Math.min(st.size, MAX_READ));
        await fh.read(buf, 0, buf.length, 0);
        if (buf.includes(0)) throw new Error('Fichier binaire : lecture texte impossible');
        return { path: file, size: st.size, truncated: st.size > MAX_READ, content: buf.toString('utf8') };
      } finally { await fh.close(); }
    },
  });

  registry.register({
    name: 'create_folder',
    title: 'Créer un dossier',
    description: 'Créer un dossier (et ses parents si besoin).',
    permission: 'files',
    parameters: { type: 'object', properties: { path: P('Chemin du nouveau dossier') }, required: ['path'], additionalProperties: false },
    risk: 'write',
    summary: (a) => `Créer le dossier ${a.path}`,
    check: (a) => { guard(a.path); },
    handler: async ({ path: p }) => {
      const dir = guard(p);
      await fs.mkdir(dir, { recursive: true });
      return { ok: true, path: dir };
    },
  });

  registry.register({
    name: 'create_file',
    title: 'Créer un fichier',
    description: 'Créer un fichier texte avec un contenu. Refuse d\'écraser un fichier existant sauf si overwrite=true (action sensible).',
    permission: 'files',
    parameters: {
      type: 'object',
      properties: { path: P('Chemin du fichier'), content: { type: 'string', maxLength: 1_000_000, allowControl: true }, overwrite: { type: 'boolean', default: false } },
      required: ['path'],
      additionalProperties: false,
    },
    risk: (a) => (a.overwrite ? 'sensitive' : 'write'),
    summary: (a) => `${a.overwrite ? 'Écraser' : 'Créer'} le fichier ${a.path}`,
    check: (a) => { guard(a.path); },
    handler: async ({ path: p, content = '', overwrite }) => {
      const file = guard(p);
      if (!overwrite && await exists(file)) throw new Error('Le fichier existe déjà');
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, content, 'utf8');
      return { ok: true, path: file, size: Buffer.byteLength(content) };
    },
  });

  registry.register({
    name: 'copy_item',
    title: 'Copier',
    description: 'Copier un fichier ou un dossier vers une destination (dossier ou nouveau chemin). N\'écrase jamais.',
    permission: 'files',
    parameters: { type: 'object', properties: { source: P('Élément à copier'), destination: P('Dossier de destination ou chemin complet') }, required: ['source', 'destination'], additionalProperties: false },
    risk: 'write',
    timeoutMs: 300_000,
    summary: (a) => `Copier ${a.source} → ${a.destination}`,
    check: (a) => { guard(a.source); guard(a.destination); },
    handler: async ({ source, destination }) => {
      const src = guard(source);
      let dest = guard(destination);
      if (fss.existsSync(dest) && fss.statSync(dest).isDirectory()) dest = guard(path.join(dest, path.basename(src)));
      if (await exists(dest)) throw new Error(`La destination existe déjà : ${dest}`);
      await copyRecursive(src, dest);
      return { ok: true, from: src, to: dest };
    },
  });

  registry.register({
    name: 'move_item',
    title: 'Déplacer',
    description: 'Déplacer un fichier ou un dossier vers un autre dossier. N\'écrase jamais.',
    permission: 'files',
    parameters: { type: 'object', properties: { source: P('Élément à déplacer'), destination: P('Dossier de destination ou chemin complet') }, required: ['source', 'destination'], additionalProperties: false },
    risk: 'write',
    timeoutMs: 300_000,
    summary: (a) => `Déplacer ${a.source} → ${a.destination}`,
    check: (a) => {
      const src = guard(a.source);
      guard(a.destination);
      if (paths.isRoot(src)) throw new Error('Impossible de déplacer un dossier racine autorisé');
    },
    handler: async ({ source, destination }) => {
      const src = guard(source);
      let dest = guard(destination);
      if (fss.existsSync(dest) && fss.statSync(dest).isDirectory()) dest = guard(path.join(dest, path.basename(src)));
      if (await exists(dest)) throw new Error(`La destination existe déjà : ${dest}`);
      try {
        await fs.rename(src, dest);
      } catch (e) {
        if (e.code !== 'EXDEV') throw e;
        await copyRecursive(src, dest);
        await fs.rm(src, { recursive: true });
      }
      return { ok: true, from: src, to: dest };
    },
  });

  registry.register({
    name: 'rename_item',
    title: 'Renommer',
    description: 'Renommer un fichier ou dossier (nouveau nom simple, sans chemin).',
    permission: 'files',
    parameters: {
      type: 'object',
      properties: { path: P('Élément à renommer'), newName: { type: 'string', maxLength: 255, pattern: '^[^\\\\/:*?"<>|]+$' } },
      required: ['path', 'newName'],
      additionalProperties: false,
    },
    risk: 'write',
    summary: (a) => `Renommer ${a.path} en ${a.newName}`,
    check: (a) => {
      const src = guard(a.path);
      if (paths.isRoot(src)) throw new Error('Impossible de renommer un dossier racine autorisé');
      if (a.newName === '.' || a.newName === '..') throw new Error('Nom invalide');
    },
    handler: async ({ path: p, newName }) => {
      const src = guard(p);
      const dest = guard(path.join(path.dirname(src), newName));
      if (await exists(dest) && dest.toLowerCase() !== src.toLowerCase()) throw new Error('Un élément porte déjà ce nom');
      await fs.rename(src, dest);
      return { ok: true, from: src, to: dest };
    },
  });

  registry.register({
    name: 'delete_item',
    title: 'Supprimer',
    description: 'Supprimer un fichier ou dossier (envoyé à la Corbeille sous Windows). Demande toujours une confirmation.',
    permission: 'files',
    parameters: { type: 'object', properties: { path: P('Élément à supprimer') }, required: ['path'], additionalProperties: false },
    risk: 'sensitive',
    summary: (a) => `Supprimer ${a.path} (Corbeille)`,
    check: (a) => {
      const p = guard(a.path);
      if (paths.isRoot(p)) throw new Error('Impossible de supprimer un dossier racine autorisé');
      if (!fss.existsSync(p)) throw new Error('Élément introuvable');
    },
    handler: async ({ path: p }) => {
      const target = guard(p);
      const how = await moveToTrash(target);
      return { ok: true, path: target, result: how };
    },
  });

  registry.register({
    name: 'open_file',
    title: 'Ouvrir un fichier',
    description: 'Ouvrir un fichier ou un dossier sur le PC avec son application par défaut (les exécutables et scripts sont refusés).',
    permission: 'files',
    parameters: { type: 'object', properties: { path: P('Fichier ou dossier à ouvrir') }, required: ['path'], additionalProperties: false },
    risk: 'write',
    summary: (a) => `Ouvrir ${a.path} sur le PC`,
    check: (a) => {
      const p = guard(a.path);
      if (/\.(exe|msi|bat|cmd|com|ps1|vbs|vbe|js|jse|wsf|wsh|hta|scr|lnk|reg|cpl|jar|msc|pif)$/i.test(p)) throw new Error('Ouverture de fichiers exécutables refusée');
    },
    handler: async ({ path: p }) => {
      const target = guard(p);
      await runPSJson('Invoke-Item -LiteralPath $A.path; \'true\'', { path: target });
      return { ok: true, opened: target };
    },
  });

  // Exposé à settings pour l'UI
  return { guard, settings };
}
