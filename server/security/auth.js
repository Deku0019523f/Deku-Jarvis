// Authentification : appareils appairés (secret d'appareil haché) -> jetons de session.
// La console PC (Electron) s'authentifie avec un jeton administrateur local, accepté
// uniquement depuis l'interface de bouclage (127.0.0.1).
import crypto from 'node:crypto';
import { constants } from '../config.js';

export const ALL_PERMISSIONS = constants.permissions;

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');

function safeEqual(a, b) {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

export function isLoopback(ip = '') {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

export class AuthError extends Error {
  constructor(message, status = 401) { super(message); this.name = 'AuthError'; this.status = status; }
}

export class AuthService {
  constructor({ db, settings, audit, adminToken }) {
    this.db = db;
    this.settings = settings;
    this.audit = audit;
    this.adminToken = adminToken || randomToken(24);
    this.sessions = new Map(); // token -> session
    this.revokeListeners = new Set();
  }

  onRevoke(fn) { this.revokeListeners.add(fn); }

  sessionTtlMs() {
    return (this.settings.get('security').sessionHours || 12) * 3600 * 1000;
  }

  createDevice({ name, kind = 'mobile', permissions = ALL_PERMISSIONS, userAgent = null }) {
    const id = `dev_${randomToken(9)}`;
    const secret = randomToken(32);
    const perms = permissions.filter((p) => ALL_PERMISSIONS.includes(p));
    this.db.run(
      'INSERT INTO devices (id, name, kind, secret_hash, permissions, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, name.slice(0, 60), kind, sha256(secret), JSON.stringify(perms), userAgent, Date.now()],
    );
    return { id, secret };
  }

  listDevices() {
    return this.db.all('SELECT id, name, kind, permissions, user_agent, created_at, last_seen_at, last_ip, revoked_at FROM devices ORDER BY created_at DESC')
      .map((d) => ({ ...d, permissions: JSON.parse(d.permissions), online: this.isOnline(d.id) }));
  }

  isOnline(deviceId) {
    for (const s of this.sessions.values()) if (s.deviceId === deviceId && s.sockets > 0) return true;
    return false;
  }

  updateDevice(id, { name, permissions }) {
    const dev = this.db.get('SELECT * FROM devices WHERE id = ?', [id]);
    if (!dev) throw new AuthError('Appareil introuvable', 404);
    if (name) this.db.run('UPDATE devices SET name = ? WHERE id = ?', [name.slice(0, 60), id]);
    if (permissions) {
      const perms = permissions.filter((p) => ALL_PERMISSIONS.includes(p));
      this.db.run('UPDATE devices SET permissions = ? WHERE id = ?', [JSON.stringify(perms), id]);
      for (const s of this.sessions.values()) if (s.deviceId === id) s.permissions = perms;
    }
  }

  revokeDevice(id) {
    this.db.run('UPDATE devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL', [Date.now(), id]);
    for (const [tok, s] of this.sessions) if (s.deviceId === id) this.sessions.delete(tok);
    for (const fn of this.revokeListeners) fn(id);
  }

  deleteDevice(id) {
    this.revokeDevice(id);
    this.db.run('DELETE FROM devices WHERE id = ?', [id]);
  }

  /** Échange le secret d'appareil contre un jeton de session. */
  createSession({ deviceId, deviceSecret, ip }) {
    const dev = this.db.get('SELECT * FROM devices WHERE id = ?', [deviceId]);
    if (!dev || dev.revoked_at || !safeEqual(dev.secret_hash, sha256(deviceSecret || ''))) {
      this.audit.log({ action: 'auth.failed', origin: 'network', details: { deviceId, ip }, status: 'denied' });
      throw new AuthError('Appareil non autorisé ou révoqué');
    }
    const token = randomToken(32);
    const session = {
      token, deviceId: dev.id, deviceName: dev.name, kind: dev.kind,
      permissions: JSON.parse(dev.permissions), expiresAt: Date.now() + this.sessionTtlMs(), sockets: 0,
    };
    this.sessions.set(token, session);
    this.db.run('UPDATE devices SET last_seen_at = ?, last_ip = ? WHERE id = ?', [Date.now(), ip || null, dev.id]);
    this.audit.log({ action: 'auth.session', origin: 'network', deviceId: dev.id, details: { ip } });
    return { token, expiresAt: session.expiresAt, device: { id: dev.id, name: dev.name, kind: dev.kind, permissions: session.permissions } };
  }

  /** Session administrateur locale pour la console PC. */
  createAdminSession({ adminToken, ip }) {
    if (!isLoopback(ip)) throw new AuthError('La console administrateur n\'est accessible que depuis ce PC', 403);
    if (!adminToken || !safeEqual(sha256(adminToken), sha256(this.adminToken))) throw new AuthError('Jeton administrateur invalide');
    const token = randomToken(32);
    const session = {
      token, deviceId: 'pc-console', deviceName: 'Console PC', kind: 'pc',
      permissions: [...ALL_PERMISSIONS], expiresAt: Date.now() + 7 * 24 * 3600 * 1000, sockets: 0, loopbackOnly: true,
    };
    this.sessions.set(token, session);
    return { token, expiresAt: session.expiresAt, device: { id: 'pc-console', name: 'Console PC', kind: 'pc', permissions: session.permissions } };
  }

  /** Vérifie un jeton (renouvellement glissant). */
  verify(token, ip) {
    if (!token) throw new AuthError('Authentification requise');
    const s = this.sessions.get(token);
    if (!s) throw new AuthError('Session invalide ou expirée');
    if (s.expiresAt < Date.now()) { this.sessions.delete(token); throw new AuthError('Session expirée'); }
    if (s.loopbackOnly && !isLoopback(ip)) throw new AuthError('Session réservée au PC', 403);
    if (s.kind !== 'pc') s.expiresAt = Math.max(s.expiresAt, Date.now() + this.sessionTtlMs() / 2);
    return s;
  }

  logout(token) { this.sessions.delete(token); }

  static bearer(req) {
    const h = req.headers.authorization || '';
    return h.startsWith('Bearer ') ? h.slice(7) : null;
  }

  /** Middleware Express. */
  middleware(permission = null) {
    return (req, _res, next) => {
      try {
        const s = this.verify(AuthService.bearer(req), req.socket.remoteAddress);
        if (permission && !s.permissions.includes(permission)) throw new AuthError(`Permission « ${permission} » refusée pour cet appareil`, 403);
        req.session = s;
        next();
      } catch (e) { next(e); }
    };
  }

  requirePc() {
    return (req, _res, next) => {
      if (req.session?.kind !== 'pc') return next(new AuthError('Action réservée à la console du PC', 403));
      next();
    };
  }
}

/** Limiteur de débit en mémoire (fenêtre fixe). */
export function rateLimit({ windowMs, max, key = (req) => req.socket.remoteAddress }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
  }, windowMs).unref();
  return (req, _res, next) => {
    const k = key(req);
    const now = Date.now();
    let h = hits.get(k);
    if (!h || h.reset < now) { h = { count: 0, reset: now + windowMs }; hits.set(k, h); }
    h.count += 1;
    if (h.count > max) {
      const err = new Error('Trop de tentatives, réessayez plus tard');
      err.status = 429;
      return next(err);
    }
    next();
  };
}
