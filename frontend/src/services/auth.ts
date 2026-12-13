// Identifiants : le secret d'appareil (appairage) est conservé sur le téléphone ;
// il est échangé contre un jeton de session court auprès du PC.
const KEY_DEVICE = 'jarvis.device';
const KEY_SESSION = 'jarvis.session';

export type Device = { id: string; name: string; kind: 'pc' | 'mobile'; permissions: string[] };
type Stored = { deviceId: string; deviceSecret: string };

let memSession: { token: string; expiresAt: number; device: Device } | null = null;

function read<T>(k: string): T | null {
  try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch { return null; }
}
function write(k: string, v: unknown) {
  try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch { /* stockage indisponible */ }
}

export function getStoredDevice(): Stored | null { return read<Stored>(KEY_DEVICE); }
export function storeDevice(d: Stored) { write(KEY_DEVICE, d); }
export function forgetDevice() { write(KEY_DEVICE, null); clearSession(); }

export function getSession() {
  if (memSession && memSession.expiresAt > Date.now()) return memSession;
  const s = read<typeof memSession>(KEY_SESSION);
  if (s && s.expiresAt > Date.now()) { memSession = s; return s; }
  return null;
}
export function getSessionToken() { return getSession()?.token ?? null; }
export function setSession(s: { token: string; expiresAt: number; device: Device }) { memSession = s; write(KEY_SESSION, s); }
export function clearSession() { memSession = null; write(KEY_SESSION, null); }

async function post(path: string, body: unknown) {
  const res = await fetch(`./api${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Erreur ${res.status}`), { status: res.status });
  return data;
}

/** Console PC : jeton administrateur fourni par Electron (preload) ou par l'URL de démarrage. */
export async function loginAdmin(adminToken: string) {
  const s = await post('/auth/admin', { adminToken });
  setSession(s);
  return s;
}

/** Téléphone appairé : ouvre une session à partir du secret d'appareil. */
export async function loginDevice() {
  const d = getStoredDevice();
  if (!d) throw new Error('Appareil non appairé');
  const s = await post('/auth/session', d);
  setSession(s);
  return s;
}

declare global {
  interface Window {
    jarvisDesktop?: {
      adminToken: string;
      platform: string;
      version: string;
      openExternal?: (url: string) => void;
      onConfirmFocus?: (cb: (id: string) => void) => void;
    };
  }
}

let refreshing: Promise<boolean> | null = null;

/** Renouvelle silencieusement la session (secret d'appareil ou jeton Electron). Ne déconnecte jamais l'appareil sur une simple coupure réseau. */
export function refreshSession(): Promise<boolean> {
  if (getSession()) return Promise.resolve(true);
  if (refreshing) return refreshing;
  refreshing = (async () => {
    try {
      if (window.jarvisDesktop?.adminToken) { await loginAdmin(window.jarvisDesktop.adminToken); return true; }
      if (getStoredDevice()) { await loginDevice(); return true; }
    } catch (e: any) {
      if (e?.status === 401) forgetDevice(); // appareil réellement révoqué
    }
    return false;
  })().finally(() => { refreshing = null; });
  return refreshing;
}
