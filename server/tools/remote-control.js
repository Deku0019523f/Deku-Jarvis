// Contrôle distant : diffusion de l'écran (JPEG adaptatif avec accusé de réception)
// et injection souris/clavier. Utilisé par Socket.IO (dashboard) et par l'IA (clavier).
import crypto from 'node:crypto';
import { getAgents, parseCombo, isBlockedCombo } from '../platform/agent.js';

/**
 * Flux d'écran pour un client. Contrôle de débit : une image n'est envoyée que lorsque
 * le client a confirmé la précédente (pas d'engorgement du Wi-Fi), avec un plafond d'images/s.
 * Les images identiques sont ignorées.
 */
export class ScreenStream {
  constructor(socket, opts) {
    this.socket = socket;
    this.opts = { quality: 55, maxWidth: 1280, fps: 8, monitor: 0, ...opts };
    this.running = false;
    this.awaitingAck = false;
    this.lastHash = null;
    this.lastSentAt = 0;
    this.timer = null;
    this.frames = 0;
    this.bytes = 0;
  }

  update(opts) { Object.assign(this.opts, opts); }

  start() {
    if (this.running) return;
    this.running = true;
    this.loop();
  }

  stop() {
    this.running = false;
    clearTimeout(this.timer);
  }

  ack() {
    this.awaitingAck = false;
  }

  async loop() {
    if (!this.running) return;
    const interval = 1000 / Math.max(1, Math.min(20, this.opts.fps));
    try {
      // Si le client n'a pas confirmé depuis 3 s, on considère l'image perdue
      if (this.awaitingAck && Date.now() - this.lastSentAt < 3000) {
        this.timer = setTimeout(() => this.loop(), 30);
        return;
      }
      const t0 = Date.now();
      const frame = await getAgents().capture.send('capture', {
        monitor: this.opts.monitor, maxWidth: this.opts.maxWidth, quality: this.opts.quality,
      }, 10_000);
      const buf = Buffer.from(frame.jpeg, 'base64');
      const hash = crypto.createHash('md5').update(buf).digest('hex');
      const changed = hash !== this.lastHash;
      // On renvoie quand même une image toutes les 2 s (keepalive visuel)
      if (changed || Date.now() - this.lastSentAt > 2000) {
        this.lastHash = hash;
        this.awaitingAck = true;
        this.lastSentAt = Date.now();
        this.frames += 1;
        this.bytes += buf.length;
        this.socket.emit('screen:frame', {
          image: buf, width: frame.width, height: frame.height,
          screenWidth: frame.screenWidth, screenHeight: frame.screenHeight, captureMs: Date.now() - t0, ts: Date.now(),
        });
      }
      const wait = Math.max(0, interval - (Date.now() - t0));
      this.timer = setTimeout(() => this.loop(), changed ? wait : Math.max(wait, 150));
    } catch (e) {
      this.socket.emit('screen:error', { message: e.message });
      this.timer = setTimeout(() => this.loop(), 2000);
    }
  }
}

const num = (v, min, max) => {
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error('Valeur numérique invalide');
  return Math.max(min, Math.min(max, n));
};

/** Valide et exécute un événement d'entrée venant du dashboard. */
export async function handleInput(evt) {
  const input = getAgents().input;
  const monitor = Number.isInteger(evt.monitor) ? evt.monitor : 0;
  switch (evt.type) {
    case 'move': return input.send('move', { x: num(evt.x, 0, 1), y: num(evt.y, 0, 1), monitor });
    case 'moveRel': return input.send('moveRel', { dx: Math.round(num(evt.dx, -2000, 2000)), dy: Math.round(num(evt.dy, -2000, 2000)) });
    case 'click': {
      if (evt.x !== undefined) await input.send('move', { x: num(evt.x, 0, 1), y: num(evt.y, 0, 1), monitor });
      const button = ['left', 'right', 'middle'].includes(evt.button) ? evt.button : 'left';
      await input.send('button', { button, action: 'click' });
      if (evt.double) await input.send('button', { button, action: 'click' });
      return null;
    }
    case 'button': {
      const button = ['left', 'right', 'middle'].includes(evt.button) ? evt.button : 'left';
      if (!['down', 'up'].includes(evt.action)) throw new Error('Action de bouton invalide');
      return input.send('button', { button, action: evt.action });
    }
    case 'scroll': return input.send('scroll', { dy: Math.round(num(evt.dy || 0, -2400, 2400)), dx: Math.round(num(evt.dx || 0, -2400, 2400)) });
    case 'type': {
      const text = String(evt.text || '');
      if (text.length > 2000) throw new Error('Texte trop long');
      return input.send('type', { text }, 30_000);
    }
    case 'key': {
      if (isBlockedCombo(evt.combo)) throw new Error('Combinaison bloquée à distance');
      return input.send('combo', { keys: parseCombo(evt.combo) });
    }
    default: throw new Error(`Événement inconnu : ${evt.type}`);
  }
}

export function register(registry) {
  registry.register({
    name: 'type_text',
    title: 'Saisir du texte',
    description: 'Taper du texte au clavier dans la fenêtre active du PC (comme si l\'utilisateur tapait).',
    permission: 'remote',
    parameters: { type: 'object', properties: { text: { type: 'string', maxLength: 2000, allowControl: true } }, required: ['text'], additionalProperties: false },
    risk: 'write',
    summary: (a) => `Taper : « ${a.text.slice(0, 80)}${a.text.length > 80 ? '…' : ''} »`,
    handler: async ({ text }) => { await handleInput({ type: 'type', text }); return { ok: true }; },
  });

  registry.register({
    name: 'press_keys',
    title: 'Raccourci clavier',
    description: 'Appuyer sur une touche ou une combinaison dans la fenêtre active, ex. "enter", "ctrl+s", "alt+tab", "win+d", "ctrl+shift+esc", "f5".',
    permission: 'remote',
    parameters: { type: 'object', properties: { combo: { type: 'string', maxLength: 40 } }, required: ['combo'], additionalProperties: false },
    risk: (a) => (/alt\+f4|ctrl\+w$|ctrl\+shift\+w/i.test(a.combo) ? 'sensitive' : 'write'),
    summary: (a) => `Raccourci ${a.combo}`,
    check: (a) => { if (isBlockedCombo(a.combo)) throw new Error('Combinaison bloquée'); parseCombo(a.combo); },
    handler: async ({ combo }) => { await handleInput({ type: 'key', combo }); return { ok: true }; },
  });
}
