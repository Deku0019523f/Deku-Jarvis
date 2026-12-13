// Client REST : jeton de session, erreurs lisibles, confirmation des actions sensibles.
import { getSessionToken, clearSession } from './auth';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

type Opts = { method?: string; body?: unknown; raw?: BodyInit; contentType?: string; signal?: AbortSignal };

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getSessionToken();
  if (token) headers.authorization = `Bearer ${token}`;
  let body: BodyInit | undefined;
  if (opts.raw !== undefined) {
    body = opts.raw;
    headers['content-type'] = opts.contentType || 'application/octet-stream';
  } else if (opts.body !== undefined) {
    body = JSON.stringify(opts.body);
    headers['content-type'] = 'application/json';
  }
  let res: Response;
  try {
    res = await fetch(`./api${path}`, { method: opts.method || (body ? 'POST' : 'GET'), headers, body, signal: opts.signal });
  } catch {
    throw new ApiError('PC injoignable. Vérifiez que DEKU JARVIS tourne et que vous êtes sur le même Wi-Fi.', 0);
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    if (res.status === 401) { clearSession(); window.dispatchEvent(new Event('jarvis:unauthorized')); }
    throw new ApiError(data?.error || `Erreur ${res.status}`, res.status);
  }
  return data as T;
}

/** Exécute un outil serveur (mêmes contrôles que pour l'IA). */
export function runTool<T = any>(name: string, args: Record<string, unknown> = {}, confirmed = false) {
  return api<T>(`/tools/${name}`, { body: { args, confirmed } });
}

export function fileUrl(path: string, download = false) {
  const t = getSessionToken() || '';
  return `./api/files/raw?path=${encodeURIComponent(path)}&access_token=${encodeURIComponent(t)}${download ? '&download=1' : ''}`;
}

export function formatBytes(n?: number | null) {
  if (n == null) return '—';
  const u = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(v >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}

export function timeAgo(ts?: number | null) {
  if (!ts) return '—';
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'à l\'instant';
  if (s < 3600) return `il y a ${Math.round(s / 60)} min`;
  if (s < 86400) return `il y a ${Math.round(s / 3600)} h`;
  return new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}
