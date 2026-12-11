// Stockage chiffré des clés API.
// - Dans Electron : chiffrement natif du système (DPAPI sous Windows) via safeStorage.
// - Sinon : AES-256-GCM avec une clé maître locale (fichier master.key, accès restreint).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function createAesCipher(dataDir) {
  const keyFile = path.join(dataDir, 'master.key');
  let key;
  if (fs.existsSync(keyFile)) {
    key = Buffer.from(fs.readFileSync(keyFile, 'utf8').trim(), 'base64');
  } else {
    key = crypto.randomBytes(32);
    fs.writeFileSync(keyFile, key.toString('base64'), { mode: 0o600 });
  }
  return {
    kind: 'aes-256-gcm',
    encrypt(plain) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv('aes-256-gcm', key, iv);
      const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
      return `aes:${Buffer.concat([iv, c.getAuthTag(), enc]).toString('base64')}`;
    },
    decrypt(blob) {
      const raw = Buffer.from(blob.slice(4), 'base64');
      const d = crypto.createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
      d.setAuthTag(raw.subarray(12, 28));
      return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
    },
    canDecrypt: (blob) => blob.startsWith('aes:'),
  };
}

/** Adapte electron.safeStorage au même contrat. */
export function createSafeStorageCipher(safeStorage) {
  return {
    kind: 'os-safe-storage',
    encrypt: (plain) => `oss:${safeStorage.encryptString(plain).toString('base64')}`,
    decrypt: (blob) => safeStorage.decryptString(Buffer.from(blob.slice(4), 'base64')),
    canDecrypt: (blob) => blob.startsWith('oss:'),
  };
}

export class SecretStore {
  constructor(db, ciphers) {
    this.db = db;
    this.ciphers = ciphers; // le premier sert à chiffrer
  }

  set(name, value) {
    if (!value) return this.delete(name);
    const enc = this.ciphers[0].encrypt(value);
    this.db.run('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)', [`secret:${name}`, enc, Date.now()]);
  }

  get(name) {
    const row = this.db.get('SELECT value FROM settings WHERE key = ?', [`secret:${name}`]);
    if (!row) return null;
    const cipher = this.ciphers.find((c) => c.canDecrypt(row.value));
    if (!cipher) return null;
    try { return cipher.decrypt(row.value); } catch { return null; }
  }

  has(name) { return Boolean(this.get(name)); }

  delete(name) {
    this.db.run('DELETE FROM settings WHERE key = ?', [`secret:${name}`]);
  }

  /** Version masquée affichable dans l'interface : jamais la clé complète. */
  masked(name) {
    const v = this.get(name);
    if (!v) return null;
    return v.length <= 8 ? '••••' : `${v.slice(0, 4)}••••${v.slice(-4)}`;
  }
}
