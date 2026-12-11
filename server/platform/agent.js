// Pilote un processus PowerShell persistant (desktop/windows/agent.ps1) : évite de relancer
// PowerShell à chaque clic ou image, ce qui rend le contrôle distant fluide même sur un petit PC.
import { spawn } from 'node:child_process';
import readline from 'node:readline';
import fs from 'node:fs';
import path from 'node:path';
import { IS_WINDOWS, resourcePath } from '../config.js';
import { PlatformError } from './powershell.js';

export class WindowsAgent {
  constructor(mode) {
    this.mode = mode; // 'capture' | 'input'
    this.child = null;
    this.ready = null;
    this.seq = 0;
    this.pending = new Map();
    this.idleTimer = null;
  }

  start() {
    if (!IS_WINDOWS) throw new PlatformError('Le contrôle distant nécessite Windows');
    if (this.ready) return this.ready;
    const script = resourcePath('desktop', 'windows', 'agent.ps1');
    if (!fs.existsSync(script)) throw new Error(`Agent introuvable : ${script}`);
    const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    this.child = spawn(exe, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, '-Mode', this.mode], { windowsHide: true });
    const rl = readline.createInterface({ input: this.child.stdout, crlfDelay: Infinity });
    this.ready = new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('L\'agent Windows ne répond pas')), 20_000);
      rl.on('line', (line) => {
        let msg;
        try { msg = JSON.parse(line); } catch { return; }
        if (msg.ready) { clearTimeout(t); resolve(true); return; }
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.ok) p.resolve(msg.data ?? null); else p.reject(new Error(msg.error || 'Erreur agent'));
      });
    });
    let stderr = '';
    this.child.stderr.on('data', (b) => { stderr = (stderr + b.toString()).slice(-2000); });
    this.child.on('exit', () => {
      for (const p of this.pending.values()) { clearTimeout(p.timer); p.reject(new Error(`Agent arrêté ${stderr ? `: ${stderr.trim().slice(0, 300)}` : ''}`)); }
      this.pending.clear();
      this.child = null;
      this.ready = null;
    });
    return this.ready;
  }

  async send(cmd, payload = {}, timeoutMs = 10_000) {
    await this.start();
    this.touch();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('Délai de l\'agent dépassé')); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(`${JSON.stringify({ id, cmd, ...payload })}\n`);
    });
  }

  /** Arrête l'agent après 3 min d'inactivité pour libérer la mémoire. */
  touch() {
    clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.stop(), 3 * 60 * 1000);
    this.idleTimer.unref?.();
  }

  stop() {
    clearTimeout(this.idleTimer);
    if (this.child) { try { this.child.stdin.end(); this.child.kill(); } catch { /* ignore */ } }
  }
}

// Codes de touches virtuelles Windows
export const VK = {
  backspace: 0x08, tab: 0x09, enter: 0x0d, shift: 0x10, ctrl: 0x11, alt: 0x12, pause: 0x13, capslock: 0x14,
  escape: 0x1b, space: 0x20, pageup: 0x21, pagedown: 0x22, end: 0x23, home: 0x24,
  left: 0x25, up: 0x26, right: 0x27, down: 0x28, printscreen: 0x2c, insert: 0x2d, delete: 0x2e,
  win: 0x5b, apps: 0x5d,
  f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75, f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7a, f12: 0x7b,
  volumemute: 0xad, volumedown: 0xae, volumeup: 0xaf, medianext: 0xb0, mediaprev: 0xb1, mediastop: 0xb2, mediaplaypause: 0xb3,
};
for (let i = 0; i < 26; i++) VK[String.fromCharCode(97 + i)] = 0x41 + i;
for (let i = 0; i < 10; i++) VK[String(i)] = 0x30 + i;

const ALIASES = { control: 'ctrl', esc: 'escape', return: 'enter', del: 'delete', windows: 'win', meta: 'win', super: 'win', option: 'alt', arrowleft: 'left', arrowright: 'right', arrowup: 'up', arrowdown: 'down', pgup: 'pageup', pgdn: 'pagedown' };

/** "ctrl+shift+esc" -> [0x11, 0x10, 0x1b] */
export function parseCombo(combo) {
  const keys = String(combo).toLowerCase().split('+').map((k) => k.trim()).filter(Boolean).map((k) => ALIASES[k] || k);
  if (!keys.length || keys.length > 5) throw new Error('Combinaison de touches invalide');
  return keys.map((k) => {
    if (VK[k] === undefined) throw new Error(`Touche inconnue : ${k}`);
    return VK[k];
  });
}

// Combinaisons bloquées à distance (déconnexion de session, etc.)
const BLOCKED = new Set(['ctrl+alt+delete']);
export function isBlockedCombo(combo) {
  return BLOCKED.has(String(combo).toLowerCase().replace(/\s/g, ''));
}

let agents = null;
export function getAgents() {
  if (!agents) agents = { capture: new WindowsAgent('capture'), input: new WindowsAgent('input') };
  return agents;
}
export function stopAgents() {
  if (agents) { agents.capture.stop(); agents.input.stop(); }
}
