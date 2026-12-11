// Choix de l'interface réseau locale (Wi-Fi/Ethernet privé) sur laquelle écouter.
import os from 'node:os';

const VIRTUAL = /vethernet|virtualbox|vmware|hyper-v|wsl|docker|vbox|loopback|bluetooth|tailscale|zerotier|hamachi|npcap|tap-|tun/i;

export function isPrivateIPv4(ip) {
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function listLanAddresses() {
  const out = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      out.push({ name, address: a.address, private: isPrivateIPv4(a.address), virtual: VIRTUAL.test(name) });
    }
  }
  const score = (i) => (i.private ? 4 : 0) + (i.virtual ? 0 : 2) + (/wi-?fi|wlan|wireless/i.test(i.name) ? 1 : 0) + (i.address.startsWith('192.168.') ? 0.5 : 0);
  return out.sort((x, y) => score(y) - score(x));
}

/** Adresse d'écoute LAN : réglage explicite, sinon meilleure interface privée. */
export function resolveBindAddress(setting) {
  const list = listLanAddresses();
  if (setting && setting !== 'auto') {
    if (setting === '0.0.0.0' || list.some((i) => i.address === setting)) return setting;
  }
  return list.find((i) => i.private && !i.virtual)?.address || list.find((i) => i.private)?.address || null;
}
