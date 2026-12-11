// Terminal contrôlé : seuls les scripts PowerShell de la bibliothèque (créés/validés par
// l'utilisateur) sont exécutables. Les commandes libres sont désactivées par défaut et,
// si activées, exigent toujours une confirmation. Tout est historisé.
import { runPSFile, cleanError } from '../platform/powershell.js';

const PARAM_TYPES = ['string', 'number', 'boolean', 'path'];

export const DEFAULT_SCRIPTS = [
  {
    name: 'adresse-ip', description: 'Afficher les adresses IP du PC', auto_approve: 1, params: [],
    body: "Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -ne '127.0.0.1' } | Select-Object InterfaceAlias, IPAddress | Format-Table -AutoSize | Out-String -Width 200",
  },
  {
    name: 'processus-gourmands', description: 'Top 10 des processus par mémoire utilisée', auto_approve: 1, params: [],
    body: "Get-Process | Sort-Object WorkingSet64 -Descending | Select-Object -First 10 Name, Id, @{n='RAM (Mo)';e={[math]::Round($_.WorkingSet64/1MB)}}, CPU | Format-Table -AutoSize | Out-String -Width 200",
  },
  {
    name: 'verifier-port', description: 'Vérifier si un port local est ouvert (ex. serveur de développement)', auto_approve: 1,
    params: [{ name: 'port', type: 'number', required: true, description: 'Numéro de port' }],
    body: "$c = New-Object Net.Sockets.TcpClient\ntry { $c.Connect('127.0.0.1', [int]$Params.port); \"Port $($Params.port) : OUVERT\" } catch { \"Port $($Params.port) : FERMÉ\" } finally { $c.Dispose() }",
  },
  {
    name: 'wifi-info', description: 'Informations sur la connexion Wi-Fi', auto_approve: 1, params: [],
    body: 'netsh wlan show interfaces | Out-String',
  },
  {
    name: 'taille-telechargements', description: 'Taille du dossier Téléchargements', auto_approve: 1, params: [],
    body: "$p = Join-Path $env:USERPROFILE 'Downloads'\n$s = (Get-ChildItem $p -Recurse -File -ErrorAction SilentlyContinue | Measure-Object Length -Sum).Sum\n\"Téléchargements : {0:N1} Go\" -f ($s / 1GB)",
  },
  {
    name: 'nettoyer-temp', description: 'Supprimer les fichiers temporaires de l\'utilisateur (plus de 2 jours)', auto_approve: 0, params: [],
    body: "$n = 0\nGet-ChildItem $env:TEMP -Recurse -File -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-2) } | ForEach-Object { try { Remove-Item $_.FullName -Force -ErrorAction Stop; $n++ } catch {} }\n\"$n fichiers temporaires supprimés\"",
  },
  {
    name: 'vider-corbeille', description: 'Vider la Corbeille', auto_approve: 0, params: [],
    body: "Clear-RecycleBin -Force -ErrorAction SilentlyContinue\n'Corbeille vidée'",
  },
];

export class ScriptLibrary {
  constructor(db) { this.db = db; }

  seed() {
    const count = this.db.get('SELECT COUNT(*) AS n FROM scripts').n;
    if (count > 0) return;
    for (const s of DEFAULT_SCRIPTS) this.create(s);
  }

  list() {
    return this.db.all('SELECT * FROM scripts ORDER BY name').map((s) => ({ ...s, params: JSON.parse(s.params), auto_approve: Boolean(s.auto_approve) }));
  }

  get(idOrName) {
    const row = typeof idOrName === 'number'
      ? this.db.get('SELECT * FROM scripts WHERE id = ?', [idOrName])
      : this.db.get('SELECT * FROM scripts WHERE name = ?', [idOrName]);
    return row ? { ...row, params: JSON.parse(row.params), auto_approve: Boolean(row.auto_approve) } : null;
  }

  static checkDef({ name, params = [] }) {
    if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(name)) throw new Error('Nom de script : minuscules, chiffres et tirets uniquement');
    for (const p of params) {
      if (!/^[A-Za-z][A-Za-z0-9_]{0,30}$/.test(p.name)) throw new Error(`Nom de paramètre invalide : ${p.name}`);
      if (!PARAM_TYPES.includes(p.type)) throw new Error(`Type de paramètre invalide : ${p.type}`);
    }
  }

  create({ name, description = '', body, params = [], auto_approve = 0 }) {
    ScriptLibrary.checkDef({ name, params });
    const now = Date.now();
    const r = this.db.run('INSERT INTO scripts (name, description, body, params, auto_approve, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [name, description, body, JSON.stringify(params), auto_approve ? 1 : 0, now, now]);
    return this.get(Number(r.lastInsertRowid));
  }

  update(id, { name, description, body, params, auto_approve }) {
    const cur = this.get(id);
    if (!cur) throw new Error('Script introuvable');
    const next = { name: name ?? cur.name, description: description ?? cur.description, body: body ?? cur.body, params: params ?? cur.params, auto_approve: auto_approve ?? cur.auto_approve };
    ScriptLibrary.checkDef(next);
    this.db.run('UPDATE scripts SET name = ?, description = ?, body = ?, params = ?, auto_approve = ?, updated_at = ? WHERE id = ?',
      [next.name, next.description, next.body, JSON.stringify(next.params), next.auto_approve ? 1 : 0, Date.now(), id]);
    return this.get(id);
  }

  delete(id) { this.db.run('DELETE FROM scripts WHERE id = ?', [id]); }

  /** Valide les paramètres fournis selon la définition du script. */
  coerceParams(script, given = {}, paths) {
    const out = {};
    for (const p of script.params) {
      let v = given[p.name];
      if (v === undefined || v === null || v === '') {
        if (p.required) throw new Error(`Paramètre requis : ${p.name}`);
        continue;
      }
      if (p.type === 'number') { v = Number(v); if (Number.isNaN(v)) throw new Error(`${p.name} doit être un nombre`); }
      else if (p.type === 'boolean') v = v === true || v === 'true';
      else {
        v = String(v);
        if (v.length > 1000 || /[\u0000-\u001f]/.test(v)) throw new Error(`${p.name} invalide`);
        if (p.type === 'path') v = paths.resolve(v);
      }
      out[p.name] = v;
    }
    for (const k of Object.keys(given)) if (!script.params.some((p) => p.name === k)) throw new Error(`Paramètre inconnu : ${k}`);
    return out;
  }
}

function recordHistory(db, { kind, command, origin, deviceId, result }) {
  db.run('INSERT INTO command_history (kind, command, origin, device_id, exit_code, output, duration_ms, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
    kind, command.slice(0, 2000), origin, deviceId, result.code ?? null,
    `${result.stdout || ''}${result.stderr ? `\n[stderr] ${result.stderr}` : ''}`.slice(0, 20_000), result.durationMs ?? null, Date.now(),
  ]);
}

export function register(registry, { db, scripts, paths, settings }) {
  registry.register({
    name: 'list_scripts',
    title: 'Scripts autorisés',
    description: 'Lister les scripts PowerShell autorisés de la bibliothèque (nom, description, paramètres).',
    permission: 'terminal',
    handler: async () => ({ scripts: scripts.list().map(({ body, ...s }) => s) }),
  });

  registry.register({
    name: 'run_script',
    title: 'Exécuter un script autorisé',
    description: 'Exécuter un script PowerShell de la bibliothèque autorisée, par son nom, avec ses paramètres. Utiliser list_scripts pour connaître les scripts disponibles.',
    permission: 'terminal',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', maxLength: 50 },
        params: { type: 'object', description: 'Paramètres du script', additionalProperties: true },
      },
      required: ['name'],
      additionalProperties: false,
    },
    risk: (a) => (scripts.get(a.name)?.auto_approve ? 'read' : 'sensitive'),
    summary: (a) => {
      const s = scripts.get(a.name);
      return `Exécuter le script « ${a.name} »${s?.description ? ` — ${s.description}` : ''}${a.params && Object.keys(a.params).length ? ` avec ${JSON.stringify(a.params)}` : ''}`;
    },
    check: (a) => {
      const s = scripts.get(a.name);
      if (!s) throw new Error(`Script inconnu : ${a.name}. Utilisez list_scripts.`);
      scripts.coerceParams(s, a.params || {}, paths);
    },
    timeoutMs: 130_000,
    handler: async ({ name, params = {} }, ctx) => {
      const s = scripts.get(name);
      const coerced = scripts.coerceParams(s, params, paths);
      const result = await runPSFile(s.body, { params: coerced }, { timeoutMs: 120_000 });
      recordHistory(db, { kind: 'script', command: `${name} ${JSON.stringify(coerced)}`, origin: ctx.origin, deviceId: ctx.session?.deviceId, result });
      return { exitCode: result.code, output: result.stdout.slice(0, 12_000), error: result.code ? cleanError(result.stderr) : undefined, durationMs: result.durationMs };
    },
  });

  registry.register({
    name: 'run_powershell',
    title: 'Commande PowerShell libre',
    description: 'Exécuter une commande PowerShell libre. Désactivé par défaut ; exige toujours la confirmation explicite de l\'utilisateur. Préférer run_script.',
    permission: 'terminal',
    available: () => settings.get('security').allowRawCommands === true,
    parameters: { type: 'object', properties: { command: { type: 'string', maxLength: 4000, allowControl: true } }, required: ['command'], additionalProperties: false },
    risk: 'sensitive',
    summary: (a) => `PowerShell : ${a.command}`,
    timeoutMs: 130_000,
    handler: async ({ command }, ctx) => {
      const result = await runPSFile(command, null, { timeoutMs: 120_000 });
      recordHistory(db, { kind: 'raw', command, origin: ctx.origin, deviceId: ctx.session?.deviceId, result });
      return { exitCode: result.code, output: result.stdout.slice(0, 12_000), error: result.code ? cleanError(result.stderr) : undefined, durationMs: result.durationMs };
    },
  });

  registry.register({
    name: 'command_history',
    title: 'Historique des commandes',
    description: 'Consulter les dernières commandes et scripts exécutés avec leur résultat.',
    permission: 'terminal',
    parameters: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 100, default: 20 } }, additionalProperties: false },
    handler: async ({ limit }) => ({
      history: db.all('SELECT h.*, d.name AS device_name FROM command_history h LEFT JOIN devices d ON d.id = h.device_id ORDER BY h.id DESC LIMIT ?', [limit]),
    }),
  });
}
