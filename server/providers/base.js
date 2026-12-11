// Outils communs aux fournisseurs IA : lecture SSE, erreurs HTTP lisibles.

export class ProviderError extends Error {
  constructor(message, { status = 500, provider, retryable = true } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.provider = provider;
    this.retryable = retryable;
  }
}

/** Itère les événements "data:" d'une réponse Server-Sent Events. */
export async function* readSSE(response, signal) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (signal?.aborted) throw Object.assign(new Error('Interrompu'), { name: 'AbortError' });
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let m;
      while ((m = /\r?\n\r?\n/.exec(buffer))) {
        const raw = buffer.slice(0, m.index);
        buffer = buffer.slice(m.index + m[0].length);
        const data = raw.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
        if (data) yield data;
      }
    }
    const rest = buffer.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trimStart()).join('\n');
    if (rest) yield rest;
  } finally {
    reader.releaseLock?.();
  }
}

export async function httpError(res, provider) {
  let detail = '';
  try {
    const text = await res.text();
    try {
      const j = JSON.parse(text);
      detail = j.error?.message || j.message || j.detail || text;
    } catch { detail = text; }
  } catch { /* ignore */ }
  const hints = { 401: 'clé API invalide', 403: 'accès refusé', 404: 'modèle ou endpoint introuvable', 429: 'quota ou limite de débit atteint' };
  return new ProviderError(`${provider} : HTTP ${res.status}${hints[res.status] ? ` (${hints[res.status]})` : ''} — ${String(detail).slice(0, 400)}`, {
    status: res.status, provider, retryable: res.status === 429 || res.status >= 500 || res.status === 404 || res.status === 401 || res.status === 400,
  });
}

/** Fusionne un signal d'abandon utilisateur et un délai max. */
export function timeoutSignal(signal, ms) {
  const t = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, t]) : t;
}
