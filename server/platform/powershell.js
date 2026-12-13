// Exécution PowerShell sûre :
// - jamais d'interpolation de valeurs utilisateur dans le script : les paramètres passent
//   par la variable d'environnement JARVIS_ARGS (JSON) et sont lus avec ConvertFrom-Json ;
// - pas de shell intermédiaire (spawn direct de powershell.exe) ;
// - délai maximum et sortie tronquée.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { IS_WINDOWS } from '../config.js';

export class PlatformError extends Error {
  constructor(message) { super(message); this.name = 'PlatformError'; this.status = 501; }
}

const PRELUDE = `
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$A = $null
if ($env:JARVIS_ARGS) { $A = $env:JARVIS_ARGS | ConvertFrom-Json }
`;

const MAX_OUTPUT = 200_000;

function powershellExe() {
  const sysRoot = process.env.SystemRoot || 'C:\\Windows';
  const p = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return fs.existsSync(p) ? p : 'powershell.exe';
}

let runner = null; // injectable pour les tests

export function setPowerShellRunner(fn) { runner = fn; }

function spawnPS(argv, { args, timeoutMs, cwd }) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const child = spawn(powershellExe(), argv, {
      windowsHide: true,
      // stdin fermé : sinon powershell.exe attend indéfiniment l'entrée d'un tube resté ouvert (délai dépassé à chaque appel)
      stdio: ['ignore', 'pipe', 'pipe'],
      cwd: cwd || os.homedir(),
      env: { ...process.env, JARVIS_ARGS: args ? JSON.stringify(args) : '' },
    });
    let stdout = '';
    let stderr = '';
    let truncated = false;
    const take = (buf, which) => {
      const s = buf.toString('utf8');
      if (which === 'out') {
        if (stdout.length < MAX_OUTPUT) stdout += s; else truncated = true;
      } else if (stderr.length < MAX_OUTPUT) stderr += s;
    };
    child.stdout.on('data', (b) => take(b, 'out'));
    child.stderr.on('data', (b) => take(b, 'err'));
    const timer = setTimeout(() => {
      child.kill();
      reject(Object.assign(new Error(`Délai dépassé (${Math.round(timeoutMs / 1000)} s)`), { status: 504 }));
    }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout: stdout.trim(), stderr: stderr.trim(), truncated, durationMs: Date.now() - started });
    });
  });
}

/**
 * Exécute un petit script interne (code de confiance, écrit dans ce projet).
 * @returns {Promise<{code:number, stdout:string, stderr:string, durationMs:number}>}
 */
export async function runPS(script, args = null, { timeoutMs = 20_000, cwd } = {}) {
  if (runner) return runner(script, args, { timeoutMs, cwd });
  if (!IS_WINDOWS) throw new PlatformError('Cette fonction nécessite Windows');
  const encoded = Buffer.from(PRELUDE + script, 'utf16le').toString('base64');
  return spawnPS(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded], { args, timeoutMs, cwd });
}

/** Exécute un script et parse la sortie JSON (le script doit finir par ConvertTo-Json). */
export async function runPSJson(script, args = null, opts = {}) {
  const r = await runPS(script, args, opts);
  if (r.code !== 0) throw new Error(cleanError(r.stderr) || `PowerShell a échoué (code ${r.code})`);
  if (!r.stdout) return null;
  try { return JSON.parse(r.stdout); } catch {
    throw new Error(`Réponse PowerShell illisible : ${r.stdout.slice(0, 200)}`);
  }
}

/** Exécute un script utilisateur (bibliothèque) depuis un fichier temporaire. */
export async function runPSFile(body, args = null, { timeoutMs = 120_000, cwd } = {}) {
  if (runner) return runner(body, args, { timeoutMs, cwd, file: true });
  if (!IS_WINDOWS) throw new PlatformError('Cette fonction nécessite Windows');
  const file = path.join(os.tmpdir(), `jarvis-${crypto.randomBytes(6).toString('hex')}.ps1`);
  // BOM UTF-8 pour que PowerShell 5.1 lise correctement les accents
  fs.writeFileSync(file, `\uFEFF${PRELUDE}\n$Params = if ($A -and $A.params) { $A.params } else { @{} }\n${body}`, 'utf8');
  try {
    return await spawnPS(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { args, timeoutMs, cwd });
  } finally {
    fs.rm(file, { force: true }, () => {});
  }
}

export function cleanError(stderr = '') {
  return stderr.split(/\r?\n/).filter((l) => l.trim() && !/^\s*(\+|At line|Au caractère|CategoryInfo|FullyQualifiedErrorId)/.test(l)).slice(0, 4).join(' ').trim();
}

/** Quote un argument selon les règles de CommandLineToArgvW. */
export function quoteWinArg(a) {
  const s = String(a);
  if (s && !/[\s"]/.test(s)) return s;
  return `"${s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`;
}
