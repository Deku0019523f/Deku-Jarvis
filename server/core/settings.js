// Paramètres persistants (SQLite) avec valeurs par défaut fusionnées section par section.
export const DEFAULT_SETTINGS = {
  user: { name: 'Deku', city: '' },
  assistant: {
    name: 'Jarvis',
    style: 'Concis, professionnel, légèrement complice, comme JARVIS dans Iron Man.',
    historyLimit: 30,
  },
  ai: {
    primary: 'groq',
    secondary: 'google',
    fallback: true,
    temperature: 0.4,
    maxToolRounds: 8,
    providers: {
      groq: { enabled: true, model: 'llama-3.3-70b-versatile', baseUrl: 'https://api.groq.com/openai/v1' },
      google: { enabled: true, model: 'gemini-2.5-flash', baseUrl: 'https://generativelanguage.googleapis.com/v1beta' },
      freemodel: { enabled: true, model: '', baseUrl: 'https://freemodel.in/v1' },
    },
  },
  network: {
    bindAddress: 'auto',
    httpPort: 3000,
    httpsPort: 3443,
    https: true,
    bootstrapPort: 3080,
    bootstrapEnabled: true,
  },
  security: {
    confirmationLevel: 'standard', // 'standard' = actions sensibles ; 'strict' = toute modification
    confirmationTimeoutSec: 120,
    allowRawCommands: false,
    allowedRoots: null, // null = dossiers utilisateur par défaut
    sessionHours: 12,
  },
  voice: {
    lang: 'fr-FR',
    voiceName: '',
    rate: 1,
    pitch: 1,
    autoSpeak: true,
    sttEngine: 'browser', // 'browser' (Web Speech) ou 'groq' (Whisper)
    wakeWordEnabled: false,
    wakeWord: 'hey jarvis',
  },
  remote: { quality: 55, maxWidth: 1280, fps: 8, monitor: 0 },
  desktop: { autoStart: false, startHidden: true, notifications: true },
};

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function deepMerge(base, over) {
  if (!isObj(base) || !isObj(over)) return over === undefined ? base : over;
  const out = { ...base };
  for (const [k, v] of Object.entries(over)) out[k] = isObj(base[k]) && isObj(v) ? deepMerge(base[k], v) : v;
  return out;
}

export class Settings {
  constructor(db) {
    this.db = db;
    this.cache = new Map();
    this.listeners = new Set();
  }

  onChange(fn) { this.listeners.add(fn); }

  get(section) {
    if (!(section in DEFAULT_SETTINGS)) throw new Error(`Section inconnue : ${section}`);
    if (this.cache.has(section)) return this.cache.get(section);
    const row = this.db.get('SELECT value FROM settings WHERE key = ?', [`section:${section}`]);
    const merged = deepMerge(DEFAULT_SETTINGS[section], row ? JSON.parse(row.value) : {});
    this.cache.set(section, merged);
    return merged;
  }

  all() {
    return Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((s) => [s, this.get(s)]));
  }

  update(section, patch) {
    const next = deepMerge(this.get(section), patch);
    this.db.run('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)', [`section:${section}`, JSON.stringify(next), Date.now()]);
    this.cache.set(section, next);
    for (const fn of this.listeners) fn(section, next);
    return next;
  }
}
