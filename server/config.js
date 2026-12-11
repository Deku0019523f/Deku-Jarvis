// Chemins et constantes d'exécution de DEKU JARVIS.
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const constants = require('../shared/constants.json');

const here = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(here, '..');
export const IS_WINDOWS = process.platform === 'win32';

/** Dossier de données : %APPDATA%\DekuJarvis sous Windows, ~/.deku-jarvis ailleurs. */
export function defaultDataDir() {
  if (process.env.JARVIS_DATA_DIR) return process.env.JARVIS_DATA_DIR;
  if (IS_WINDOWS && process.env.APPDATA) return path.join(process.env.APPDATA, 'DekuJarvis');
  return path.join(os.homedir(), '.deku-jarvis');
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Résout un fichier de ressource, y compris dans une app Electron empaquetée (app.asar.unpacked). */
export function resourcePath(...parts) {
  const p = path.join(ROOT_DIR, ...parts);
  const unpacked = p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  if (unpacked !== p && fs.existsSync(unpacked)) return unpacked;
  return p;
}

export const FRONTEND_DIST = path.join(ROOT_DIR, 'frontend', 'dist');
