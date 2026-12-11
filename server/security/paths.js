// Restrictions d'accès aux fichiers : tout chemin doit se trouver dans une racine autorisée
// et hors des zones système. Les liens symboliques / jonctions sont résolus avant contrôle.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { IS_WINDOWS } from '../config.js';

export class AccessError extends Error {
  constructor(message) { super(message); this.name = 'AccessError'; this.status = 403; }
}

export function defaultRoots() {
  const home = os.homedir();
  const names = ['Desktop', 'Documents', 'Downloads', 'Pictures', 'Music', 'Videos'];
  const roots = names.map((n) => path.join(home, n));
  // OneDrive redirige souvent Bureau/Documents
  if (process.env.OneDrive) {
    for (const n of ['Desktop', 'Documents', 'Pictures']) roots.push(path.join(process.env.OneDrive, n));
  }
  return roots.filter((r) => fs.existsSync(r));
}

function deniedPrefixes(extra = []) {
  const list = [...extra];
  if (IS_WINDOWS) {
    const env = process.env;
    for (const v of [env.SystemRoot, env.windir, env.ProgramFiles, env['ProgramFiles(x86)'], env.ProgramData, env.ProgramW6432]) {
      if (v) list.push(v);
    }
    if (env.APPDATA) list.push(path.join(env.APPDATA, 'Microsoft'));
    if (env.LOCALAPPDATA) list.push(path.join(env.LOCALAPPDATA, 'Microsoft'));
  } else {
    list.push('/etc', '/proc', '/sys', '/dev', '/boot', '/usr', '/bin', '/sbin');
  }
  return list;
}

const norm = (p) => (IS_WINDOWS ? path.resolve(p).toLowerCase() : path.resolve(p));

export function isInside(child, parent) {
  const c = norm(child);
  const p = norm(parent);
  if (c === p) return true;
  const rel = path.relative(p, c);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** Résout le chemin réel en tenant compte d'une cible qui n'existe pas encore. */
function realResolve(p) {
  let current = path.resolve(p);
  const tail = [];
  while (!fs.existsSync(current)) {
    const parent = path.dirname(current);
    if (parent === current) break;
    tail.unshift(path.basename(current));
    current = parent;
  }
  let real = current;
  try { real = fs.realpathSync.native(current); } catch { /* garde current */ }
  return path.join(real, ...tail);
}

export class PathGuard {
  /** @param {() => string[]} getRoots  @param {string[]} protectedDirs */
  constructor(getRoots, protectedDirs = []) {
    this.getRoots = getRoots;
    this.protectedDirs = protectedDirs;
  }

  roots() {
    return [...new Set(this.getRoots().map((r) => path.resolve(r)))];
  }

  /** Valide et renvoie un chemin absolu autorisé. */
  resolve(input) {
    if (typeof input !== 'string' || !input.trim()) throw new AccessError('Chemin manquant');
    if (input.includes('\0')) throw new AccessError('Chemin invalide');
    let p = input.trim();
    if (p.startsWith('~')) p = path.join(os.homedir(), p.slice(1));
    if (!path.isAbsolute(p)) {
      // chemin relatif : interprété depuis la première racine
      const first = this.roots()[0];
      if (!first) throw new AccessError('Aucun dossier autorisé n\'est configuré');
      p = path.join(first, p);
    }
    if (IS_WINDOWS && /^\\\\/.test(p)) throw new AccessError('Les chemins réseau (UNC) ne sont pas autorisés');
    const real = realResolve(p);
    for (const d of deniedPrefixes(this.protectedDirs)) {
      if (isInside(real, d)) throw new AccessError(`Accès refusé : ${real} est une zone protégée`);
    }
    const ok = this.roots().some((r) => isInside(real, realResolve(r)));
    if (!ok) throw new AccessError(`Accès refusé : ${real} est hors des dossiers autorisés`);
    return real;
  }

  /** Un dossier de projet peut être hors des racines, mais jamais une zone système ni la racine d'un disque. */
  assertProjectPathAllowed(p) {
    const real = realResolve(p);
    if (path.parse(real).root === real || norm(real) === norm(os.homedir())) throw new AccessError('Choisissez un dossier de projet précis, pas un disque entier ni le dossier utilisateur');
    for (const d of deniedPrefixes(this.protectedDirs)) {
      if (isInside(real, d)) throw new AccessError(`Accès refusé : ${real} est une zone protégée`);
    }
    return real;
  }

  resolveProject(p) {
    return this.assertProjectPathAllowed(p);
  }

  isRoot(p) {
    return this.roots().some((r) => norm(r) === norm(p));
  }
}
