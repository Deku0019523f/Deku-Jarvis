// Navigateur : ouvrir une URL ou une recherche dans le navigateur par défaut du PC,
// et lire le texte d'une page web publique (protection SSRF : pas d'adresses privées).
import dns from 'node:dns/promises';
import net from 'node:net';
import { runPSJson } from '../platform/powershell.js';

function isPrivateIp(ip) {
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return isPrivateIp(l.slice(7));
    return l === '::1' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l === '::';
  }
  const [a, b] = ip.split('.').map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

export async function assertPublicUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { throw new Error('URL invalide'); }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Seules les URL http(s) sont autorisées');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  const addrs = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((a) => a.address);
  if (addrs.some(isPrivateIp)) throw new Error('Adresse réseau privée refusée');
  return u;
}

export function htmlToText(html) {
  return html
    .replace(/<(script|style|noscript|svg|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n\n')
    .trim();
}

const SEARCH = {
  google: 'https://www.google.com/search?q=',
  youtube: 'https://www.youtube.com/results?search_query=',
  bing: 'https://www.bing.com/search?q=',
  duckduckgo: 'https://duckduckgo.com/?q=',
};

export function register(registry) {
  registry.register({
    name: 'open_url',
    title: 'Ouvrir une page web',
    description: 'Ouvrir une adresse web (http/https) dans le navigateur par défaut du PC.',
    permission: 'apps',
    parameters: { type: 'object', properties: { url: { type: 'string', maxLength: 2000 } }, required: ['url'], additionalProperties: false },
    risk: 'write',
    summary: (a) => `Ouvrir ${a.url}`,
    check: (a) => {
      const u = new URL(a.url.includes('://') ? a.url : `https://${a.url}`);
      if (!['http:', 'https:'].includes(u.protocol)) throw new Error('Seules les URL http(s) sont autorisées');
    },
    handler: async ({ url }) => {
      const u = new URL(url.includes('://') ? url : `https://${url}`);
      await runPSJson('Start-Process -FilePath $A.url; \'true\'', { url: u.href });
      return { ok: true, opened: u.href };
    },
  });

  registry.register({
    name: 'web_search',
    title: 'Recherche web',
    description: 'Lancer une recherche (Google, YouTube, Bing ou DuckDuckGo) dans le navigateur du PC.',
    permission: 'apps',
    parameters: {
      type: 'object',
      properties: { query: { type: 'string', maxLength: 300 }, engine: { type: 'string', enum: Object.keys(SEARCH), default: 'google' } },
      required: ['query'],
      additionalProperties: false,
    },
    risk: 'write',
    summary: (a) => `Rechercher « ${a.query} » sur ${a.engine || 'google'}`,
    handler: async ({ query, engine }) => {
      const url = SEARCH[engine] + encodeURIComponent(query);
      await runPSJson('Start-Process -FilePath $A.url; \'true\'', { url });
      return { ok: true, opened: url };
    },
  });

  registry.register({
    name: 'read_web_page',
    title: 'Lire une page web',
    description: 'Télécharger une page web publique et en extraire le texte (pour résumer un article, vérifier une info). Max ~10 000 caractères.',
    permission: 'apps',
    parameters: { type: 'object', properties: { url: { type: 'string', maxLength: 2000 } }, required: ['url'], additionalProperties: false },
    timeoutMs: 25_000,
    handler: async ({ url }) => {
      let u = await assertPublicUrl(url);
      let res;
      for (let i = 0; i < 4; i++) {
        res = await fetch(u, { redirect: 'manual', signal: AbortSignal.timeout(15_000), headers: { 'user-agent': 'Mozilla/5.0 DEKU-JARVIS', accept: 'text/html,text/plain' } });
        if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
          u = await assertPublicUrl(new URL(res.headers.get('location'), u).href);
          continue;
        }
        break;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const type = res.headers.get('content-type') || '';
      if (!/text|html|json|xml/.test(type)) throw new Error(`Contenu non textuel (${type})`);
      const raw = (await res.text()).slice(0, 2_000_000);
      const title = raw.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1]?.trim();
      const text = type.includes('html') ? htmlToText(raw) : raw;
      return { url: u.href, title, truncated: text.length > 10_000, text: text.slice(0, 10_000) };
    },
  });
}
