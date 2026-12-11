// Autorité de certification locale + certificat serveur (SAN = IP locales) pour HTTPS sur le LAN.
// Le CA peut être installé sur Android pour supprimer l'avertissement du navigateur,
// ce qui débloque microphone, PWA et service worker (contexte sécurisé).
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import forge from 'node-forge';

const pki = forge.pki;

function serial() {
  return `01${forge.util.bytesToHex(forge.random.getBytesSync(15))}`;
}

function createCA() {
  const keys = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 24 * 3600 * 1000);
  const attrs = [{ name: 'commonName', value: `DEKU JARVIS Local CA (${os.hostname()})` }, { name: 'organizationName', value: 'DEKU JARVIS' }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.setExtensions([
    { name: 'basicConstraints', cA: true, critical: true },
    { name: 'keyUsage', keyCertSign: true, cRLSign: true, critical: true },
    { name: 'subjectKeyIdentifier' },
  ]);
  cert.sign(keys.privateKey, forge.md.sha256.create());
  return { cert: pki.certificateToPem(cert), key: pki.privateKeyToPem(keys.privateKey) };
}

function createLeaf(ca, ips) {
  const caCert = pki.certificateFromPem(ca.cert);
  const caKey = pki.privateKeyFromPem(ca.key);
  const keys = pki.rsa.generateKeyPair(2048);
  const cert = pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = serial();
  cert.validity.notBefore = new Date(Date.now() - 24 * 3600 * 1000);
  // Android/Chrome refuse les certificats feuille de plus de 825 jours
  cert.validity.notAfter = new Date(Date.now() + 800 * 24 * 3600 * 1000);
  cert.setSubject([{ name: 'commonName', value: ips[0] || 'localhost' }]);
  cert.setIssuer(caCert.subject.attributes);
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, keyEncipherment: true, critical: true },
    { name: 'extKeyUsage', serverAuth: true },
    {
      name: 'subjectAltName',
      altNames: [
        { type: 2, value: 'localhost' },
        { type: 2, value: os.hostname() },
        { type: 7, ip: '127.0.0.1' },
        ...ips.map((ip) => ({ type: 7, ip })),
      ],
    },
  ]);
  cert.sign(caKey, forge.md.sha256.create());
  return { cert: pki.certificateToPem(cert), key: pki.privateKeyToPem(keys.privateKey), ips };
}

export class CertManager {
  constructor(dataDir) {
    this.dir = path.join(dataDir, 'certs');
    fs.mkdirSync(this.dir, { recursive: true });
  }

  file(name) { return path.join(this.dir, name); }

  ensureCA() {
    if (!fs.existsSync(this.file('ca.crt'))) {
      const ca = createCA();
      fs.writeFileSync(this.file('ca.crt'), ca.cert);
      fs.writeFileSync(this.file('ca.key'), ca.key, { mode: 0o600 });
    }
    return { cert: fs.readFileSync(this.file('ca.crt'), 'utf8'), key: fs.readFileSync(this.file('ca.key'), 'utf8') };
  }

  /** Renvoie {key, cert} pour https.createServer ; régénère si les IP ont changé. */
  ensureServerCert(ips, { force = false } = {}) {
    const ca = this.ensureCA();
    const metaFile = this.file('server.json');
    let meta = null;
    try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch { /* absent */ }
    const same = meta && JSON.stringify([...meta.ips].sort()) === JSON.stringify([...ips].sort());
    if (force || !same || !fs.existsSync(this.file('server.crt'))) {
      const leaf = createLeaf(ca, ips);
      fs.writeFileSync(this.file('server.crt'), leaf.cert + ca.cert);
      fs.writeFileSync(this.file('server.key'), leaf.key, { mode: 0o600 });
      fs.writeFileSync(metaFile, JSON.stringify({ ips, createdAt: Date.now() }));
    }
    return { cert: fs.readFileSync(this.file('server.crt')), key: fs.readFileSync(this.file('server.key')) };
  }

  caDer() {
    const ca = this.ensureCA();
    return Buffer.from(forge.asn1.toDer(pki.certificateToAsn1(pki.certificateFromPem(ca.cert))).getBytes(), 'binary');
  }

  caFingerprint() {
    const der = this.caDer();
    return forge.md.sha256.create().update(der.toString('binary')).digest().toHex().toUpperCase().match(/.{2}/g).join(':');
  }
}
