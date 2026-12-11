// Appairage d'un smartphone :
// 1. Le PC affiche un QR code contenant une URL + un code à usage unique (rotation 5 min).
// 2. Le téléphone envoie une demande avec ce code et le nom de l'appareil.
// 3. Le PC voit la demande (avec un code de vérification à 4 chiffres affiché des deux côtés)
//    et l'approuve en choisissant les permissions.
// 4. Le téléphone récupère une seule fois son secret d'appareil, puis ouvre une session.
import crypto from 'node:crypto';
import { randomToken, sha256, ALL_PERMISSIONS } from './auth.js';

const CODE_TTL = 5 * 60 * 1000;
const REQUEST_TTL = 3 * 60 * 1000;
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function newCode(len = 8) {
  const bytes = crypto.randomBytes(len);
  return Array.from(bytes, (b) => ALPHABET[b % ALPHABET.length]).join('');
}

export class PairingService {
  constructor({ auth, audit }) {
    this.auth = auth;
    this.audit = audit;
    this.code = null;
    this.codeExpires = 0;
    this.requests = new Map();
    this.listeners = new Set();
    this.rotate();
  }

  on(fn) { this.listeners.add(fn); }
  emit(evt, data) { for (const fn of this.listeners) fn(evt, data); }

  rotate() {
    this.code = newCode();
    this.codeExpires = Date.now() + CODE_TTL;
    this.emit('code', this.current());
  }

  current() {
    if (Date.now() > this.codeExpires) {
      this.code = newCode();
      this.codeExpires = Date.now() + CODE_TTL;
    }
    return { code: this.code, expiresAt: this.codeExpires };
  }

  cleanup() {
    const now = Date.now();
    for (const [id, r] of this.requests) {
      if (r.status === 'pending' && r.expiresAt < now) { r.status = 'expired'; this.emit('update', this.publicRequest(r)); }
      if (r.expiresAt + 10 * 60 * 1000 < now) this.requests.delete(id);
    }
  }

  publicRequest(r) {
    return { id: r.id, deviceName: r.deviceName, ip: r.ip, userAgent: r.userAgent, verification: r.verification, status: r.status, createdAt: r.createdAt, expiresAt: r.expiresAt };
  }

  pending() {
    this.cleanup();
    return [...this.requests.values()].filter((r) => r.status === 'pending').map((r) => this.publicRequest(r));
  }

  request({ code, deviceName, ip, userAgent }) {
    this.cleanup();
    const cur = this.current();
    if (!code || code.toUpperCase() !== cur.code) {
      this.audit.log({ action: 'pairing.bad_code', origin: 'network', details: { ip }, status: 'denied' });
      const e = new Error('Code d\'appairage invalide ou expiré. Scannez à nouveau le QR code.');
      e.status = 403;
      throw e;
    }
    if (this.pending().length >= 3) {
      const e = new Error('Trop de demandes en attente sur le PC');
      e.status = 429;
      throw e;
    }
    // Le code est à usage unique
    this.rotate();
    const pollSecret = randomToken(24);
    const r = {
      id: `pr_${randomToken(8)}`,
      deviceName: String(deviceName || 'Téléphone').slice(0, 60),
      ip, userAgent: String(userAgent || '').slice(0, 200),
      verification: String(crypto.randomInt(1000, 10000)),
      status: 'pending',
      pollHash: sha256(pollSecret),
      createdAt: Date.now(),
      expiresAt: Date.now() + REQUEST_TTL,
      result: null,
    };
    this.requests.set(r.id, r);
    this.audit.log({ action: 'pairing.request', origin: 'network', details: { device: r.deviceName, ip } });
    this.emit('request', this.publicRequest(r));
    return { requestId: r.id, pollSecret, verification: r.verification, expiresAt: r.expiresAt };
  }

  decide(id, { approve, permissions = ALL_PERMISSIONS, name }) {
    this.cleanup();
    const r = this.requests.get(id);
    if (!r || r.status !== 'pending') {
      const e = new Error('Demande introuvable ou déjà traitée');
      e.status = 404;
      throw e;
    }
    if (approve) {
      const dev = this.auth.createDevice({ name: name || r.deviceName, permissions, userAgent: r.userAgent });
      r.status = 'approved';
      r.result = { deviceId: dev.id, deviceSecret: dev.secret };
      this.audit.log({ action: 'pairing.approved', origin: 'pc', deviceId: dev.id, details: { device: r.deviceName, permissions } });
    } else {
      r.status = 'denied';
      this.audit.log({ action: 'pairing.denied', origin: 'pc', details: { device: r.deviceName }, status: 'denied' });
    }
    this.emit('update', this.publicRequest(r));
    return this.publicRequest(r);
  }

  /** Le téléphone interroge l'état de sa demande ; le secret n'est livré qu'une fois. */
  status(id, pollSecret) {
    this.cleanup();
    const r = this.requests.get(id);
    if (!r || r.pollHash !== sha256(pollSecret || '')) {
      const e = new Error('Demande inconnue');
      e.status = 404;
      throw e;
    }
    if (r.status === 'approved' && r.result) {
      const res = { status: 'approved', ...r.result };
      r.result = null;
      r.status = 'delivered';
      return res;
    }
    return { status: r.status, verification: r.verification };
  }
}
