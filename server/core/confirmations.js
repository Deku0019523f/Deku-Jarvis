// Courtier de confirmations : une action sensible demandée par l'IA est suspendue
// jusqu'à validation explicite depuis le téléphone ou le PC (ou refus / délai dépassé).
import crypto from 'node:crypto';

export class ConfirmationBroker {
  constructor({ settings, audit }) {
    this.settings = settings;
    this.audit = audit;
    this.pending = new Map();
    this.listeners = new Set();
  }

  on(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  emit(evt, data) { for (const fn of this.listeners) fn(evt, data); }

  list() { return [...this.pending.values()].map((p) => p.public); }

  /** @returns {Promise<boolean>} */
  request({ tool, title, summary, args, risk, origin, deviceId, permission }) {
    const id = `cf_${crypto.randomBytes(8).toString('hex')}`;
    const timeoutSec = this.settings.get('security').confirmationTimeoutSec || 120;
    const pub = { id, tool, title, summary, args, risk, origin, deviceId, permission, createdAt: Date.now(), expiresAt: Date.now() + timeoutSec * 1000 };
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.resolve(id, false, null, 'timeout'), timeoutSec * 1000);
      this.pending.set(id, { public: pub, resolve, timer });
      this.emit('request', pub);
    });
  }

  resolve(id, approved, byDeviceId, reason = null) {
    const p = this.pending.get(id);
    if (!p) return false;
    clearTimeout(p.timer);
    this.pending.delete(id);
    this.audit.log({
      action: `confirm.${approved ? 'approved' : 'rejected'}`, origin: reason || 'user', deviceId: byDeviceId,
      details: { tool: p.public.tool, summary: p.public.summary }, status: approved ? 'ok' : 'denied',
    });
    this.emit('resolved', { id, approved, by: byDeviceId, reason });
    p.resolve(approved);
    return true;
  }

  /** Annule toutes les demandes liées à un signal d'abandon. */
  cancelAll(reason = 'cancelled') {
    for (const id of [...this.pending.keys()]) this.resolve(id, false, null, reason);
  }
}
