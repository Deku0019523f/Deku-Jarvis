// Gestion des applications : liste des applis installées (menu Démarrer), ouverture,
// fermeture, état, lancement avec arguments contrôlés.
import { runPSJson, quoteWinArg } from '../platform/powershell.js';
import { IS_WINDOWS } from '../config.js';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

// Noms courants -> nom affiché dans le menu Démarrer, ou commande système
export const APP_ALIASES = {
  'vs code': 'Visual Studio Code', vscode: 'Visual Studio Code', code: 'Visual Studio Code',
  chrome: 'Google Chrome', 'google chrome': 'Google Chrome', edge: 'Microsoft Edge', firefox: 'Firefox',
  word: 'Word', excel: 'Excel', powerpoint: 'PowerPoint', outlook: 'Outlook',
  whatsapp: 'WhatsApp', telegram: 'Telegram', spotify: 'Spotify', discord: 'Discord', vlc: 'VLC media player',
  'bloc notes': { exe: 'notepad.exe' }, notepad: { exe: 'notepad.exe' },
  calculatrice: { exe: 'calc.exe' }, calculator: { exe: 'calc.exe' },
  explorateur: { exe: 'explorer.exe' }, 'explorateur de fichiers': { exe: 'explorer.exe' }, explorer: { exe: 'explorer.exe' },
  parametres: { uri: 'ms-settings:' }, settings: { uri: 'ms-settings:' },
  'gestionnaire des taches': { exe: 'taskmgr.exe' }, 'task manager': { exe: 'taskmgr.exe' },
  paint: { exe: 'mspaint.exe' }, 'capture d ecran': { uri: 'ms-screenclip:' },
};

// Programmes qui ne peuvent pas recevoir d'arguments (exécution de code arbitraire)
const INTERPRETERS = new Set(['cmd', 'powershell', 'pwsh', 'wscript', 'cscript', 'mshta', 'rundll32', 'regsvr32', 'reg', 'bash', 'wsl', 'python', 'pythonw', 'node', 'msiexec', 'schtasks', 'sc', 'net', 'certutil', 'bitsadmin', 'wmic', 'msbuild', 'installutil', 'regasm', 'regsvcs', 'forfiles', 'conhost', 'cmstp', 'odbcconf', 'mavinject', 'pcalua', 'hh', 'msdt', 'control', 'runonce', 'presentationhost', 'scriptrunner', 'wt', 'windowsterminal', 'ftp', 'curl', 'tar', 'java', 'javaw', 'ruby', 'perl', 'php', 'deno', 'bun', 'npx', 'npm', 'git']);

// Processus qui ne doivent jamais être fermés
const PROTECTED = new Set(['system', 'idle', 'csrss', 'wininit', 'winlogon', 'lsass', 'services', 'smss', 'svchost', 'dwm', 'explorer', 'fontdrvhost', 'sihost', 'registry', 'memory compression', 'securityhealthservice', 'msmpeng', 'deku jarvis', 'deku-jarvis']);

let appsCache = null;

export async function listInstalledApps({ refresh = false } = {}) {
  if (!IS_WINDOWS) throw new Error('Disponible uniquement sous Windows');
  if (appsCache && !refresh && appsCache.expires > Date.now()) return appsCache.apps;
  const apps = await runPSJson(`
    $apps = Get-StartApps | Where-Object { $_.Name -and $_.Name -notmatch 'uninstall|désinstaller|readme|help|aide' } |
      Sort-Object Name -Unique | ForEach-Object { [pscustomobject]@{ name = $_.Name; appId = $_.AppID } }
    @($apps) | ConvertTo-Json -Compress
  `, null, { timeoutMs: 30_000 });
  const list = Array.isArray(apps) ? apps : apps ? [apps] : [];
  appsCache = { apps: list, expires: Date.now() + 5 * 60_000 };
  return list;
}

/** Trouve la meilleure correspondance d'application par nom. */
export function matchApp(apps, query) {
  const q = norm(query);
  if (!q) return null;
  let best = null;
  let bestScore = 0;
  for (const a of apps) {
    const n = norm(a.name);
    let score = 0;
    if (n === q) score = 100;
    else if (n.startsWith(q)) score = 80 - (n.length - q.length) * 0.1;
    else if (n.includes(q)) score = 60 - (n.length - q.length) * 0.1;
    else {
      const words = q.split(' ');
      const hit = words.filter((w) => n.includes(w)).length;
      if (hit) score = (hit / words.length) * 40;
    }
    if (score > bestScore) { bestScore = score; best = a; }
  }
  return bestScore >= 20 ? best : null;
}

async function resolveTarget(name) {
  const alias = APP_ALIASES[norm(name)];
  if (alias && typeof alias === 'object') return { label: name, ...alias };
  const apps = await listInstalledApps();
  const app = matchApp(apps, typeof alias === 'string' ? alias : name);
  if (!app) return null;
  return { label: app.name, appId: app.appId };
}

export async function openApp(name) {
  const target = await resolveTarget(name);
  if (!target) {
    const e = new Error(`Application « ${name} » introuvable dans le menu Démarrer`);
    e.status = 404;
    throw e;
  }
  await runPSJson(`
    if ($A.exe) { Start-Process -FilePath $A.exe }
    elseif ($A.uri) { Start-Process -FilePath $A.uri }
    else { Start-Process -FilePath 'explorer.exe' -ArgumentList ('shell:AppsFolder\\' + $A.appId) }
    'true'
  `, target);
  return { ok: true, opened: target.label };
}

export async function runningApps() {
  if (!IS_WINDOWS) throw new Error('Disponible uniquement sous Windows');
  const list = await runPSJson(`
    $p = Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } | ForEach-Object {
      [pscustomobject]@{ pid = $_.Id; name = $_.ProcessName; title = $_.MainWindowTitle; description = $_.Description; memoryMB = [math]::Round($_.WorkingSet64 / 1MB, 1); cpu = [math]::Round($_.CPU, 1) }
    }
    @($p) | ConvertTo-Json -Compress
  `);
  return Array.isArray(list) ? list : list ? [list] : [];
}

export async function findProcesses(name) {
  const q = norm(name);
  const aliasTarget = APP_ALIASES[q];
  const terms = [q];
  if (typeof aliasTarget === 'string') terms.push(norm(aliasTarget));
  if (aliasTarget?.exe) terms.push(norm(aliasTarget.exe.replace(/\.exe$/, '')));
  if (q === 'vs code' || q === 'vscode') terms.push('code');
  const list = await runningApps();
  return list.filter((p) => terms.some((t) => norm(p.name) === t || norm(p.description).includes(t) || norm(p.title).includes(t)));
}

export function register(registry) {
  registry.register({
    name: 'list_installed_apps',
    title: 'Applications installées',
    description: 'Lister les applications installées (menu Démarrer de Windows). Option "filter" pour chercher par nom.',
    permission: 'apps',
    parameters: { type: 'object', properties: { filter: { type: 'string', maxLength: 80 }, refresh: { type: 'boolean' } }, additionalProperties: false },
    handler: async ({ filter, refresh }) => {
      let apps = await listInstalledApps({ refresh });
      if (filter) apps = apps.filter((a) => norm(a.name).includes(norm(filter)));
      return { count: apps.length, apps: apps.slice(0, filter ? 50 : 500) };
    },
  });

  registry.register({
    name: 'list_running_apps',
    title: 'Applications ouvertes',
    description: 'Lister les applications actuellement ouvertes (fenêtres visibles) avec leur mémoire utilisée.',
    permission: 'apps',
    handler: async () => ({ apps: await runningApps() }),
  });

  registry.register({
    name: 'open_app',
    title: 'Ouvrir une application',
    description: 'Ouvrir une application par son nom (ex. "VS Code", "Chrome", "Bloc-notes", "Paramètres").',
    permission: 'apps',
    parameters: { type: 'object', properties: { name: { type: 'string', maxLength: 100 } }, required: ['name'], additionalProperties: false },
    risk: 'write',
    summary: (a) => `Ouvrir ${a.name}`,
    handler: ({ name }) => openApp(name),
  });

  registry.register({
    name: 'is_app_running',
    title: 'Application en cours ?',
    description: 'Vérifier si une application est en cours d\'exécution.',
    permission: 'apps',
    parameters: { type: 'object', properties: { name: { type: 'string', maxLength: 100 } }, required: ['name'], additionalProperties: false },
    handler: async ({ name }) => {
      const procs = await findProcesses(name);
      return { running: procs.length > 0, processes: procs };
    },
  });

  registry.register({
    name: 'close_app',
    title: 'Fermer une application',
    description: 'Fermer une application par son nom ou son PID. Fermeture propre d\'abord ; "force" termine le processus si elle ne répond pas (perte possible de données non enregistrées).',
    permission: 'apps',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string', maxLength: 100 }, pid: { type: 'integer', minimum: 1 }, force: { type: 'boolean', default: false } },
      additionalProperties: false,
    },
    risk: 'sensitive',
    summary: (a) => `Fermer ${a.name || `le processus ${a.pid}`}${a.force ? ' (forcé)' : ''}`,
    check: (a) => { if (!a.name && !a.pid) throw new Error('Indiquez le nom ou le PID de l\'application'); },
    handler: async ({ name, pid, force }) => {
      let targets = pid ? (await runningApps()).filter((p) => p.pid === pid) : await findProcesses(name);
      targets = targets.filter((p) => !PROTECTED.has(norm(p.name)) && p.pid !== process.pid && p.pid !== process.ppid);
      if (!targets.length) return { ok: false, message: `Aucune fenêtre ouverte correspondant à « ${name || pid} »` };
      const res = await runPSJson(`
        $out = foreach ($id in $A.pids) {
          $p = Get-Process -Id $id -ErrorAction SilentlyContinue
          if (-not $p) { continue }
          $null = $p.CloseMainWindow()
          if (-not $p.WaitForExit(4000)) { if ($A.force) { Stop-Process -Id $id -Force; 'killed' } else { 'still-open' } } else { 'closed' }
        }
        @($out) | ConvertTo-Json -Compress
      `, { pids: targets.map((t) => t.pid), force });
      const states = Array.isArray(res) ? res : [res];
      return {
        ok: states.every((s) => s !== 'still-open'),
        closed: targets.map((t, i) => ({ name: t.name, title: t.title, state: states[i] })),
        hint: states.includes('still-open') ? 'L\'application demande peut-être d\'enregistrer. Réessayez avec force=true si nécessaire.' : undefined,
      };
    },
  });

  registry.register({
    name: 'launch_app_with_args',
    title: 'Lancer avec arguments',
    description: 'Lancer un programme (nom d\'exécutable présent dans le PATH ou enregistré dans Windows, ex. "chrome.exe", "code") avec des arguments, par exemple ouvrir un dossier dans VS Code ou une URL dans Chrome. Les interpréteurs de commandes sont interdits.',
    permission: 'apps',
    parameters: {
      type: 'object',
      properties: {
        program: { type: 'string', maxLength: 60, pattern: '^[A-Za-z0-9 ._-]+$' },
        args: { type: 'array', maxItems: 10, items: { type: 'string', maxLength: 500 } },
      },
      required: ['program'],
      additionalProperties: false,
    },
    risk: 'sensitive',
    summary: (a) => `Lancer ${a.program} ${(a.args || []).map(quoteWinArg).join(' ')}`,
    check: (a) => {
      const base = a.program.toLowerCase().replace(/\.(exe|cmd|bat|com)$/, '').trim();
      if (INTERPRETERS.has(base)) throw new Error(`Le programme « ${a.program} » n'est pas autorisé avec des arguments`);
      if (/\.(bat|cmd|vbs|js|ps1|hta)$/i.test(a.program) && base !== 'code') throw new Error('Scripts interdits');
    },
    handler: async ({ program, args = [] }) => {
      const res = await runPSJson(`
        $exe = $null
        $cmd = Get-Command $A.program -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($cmd) { $exe = $cmd.Source }
        if (-not $exe) {
          $n = $A.program; if ($n -notmatch '\\.exe$') { $n = "$n.exe" }
          foreach ($root in 'HKCU:','HKLM:') {
            $k = "$root\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\$n"
            if (Test-Path $k) { $exe = (Get-ItemProperty $k).'(default)'; break }
          }
        }
        if (-not $exe) { throw "Programme introuvable : $($A.program)" }
        $exe = $exe.Trim('"')
        $base = [IO.Path]::GetFileNameWithoutExtension($exe).ToLower()
        if ($A.blocked -contains $base) { throw "Programme interdit : $base" }
        if ($A.argline) { Start-Process -FilePath $exe -ArgumentList $A.argline } else { Start-Process -FilePath $exe }
        [pscustomobject]@{ exe = $exe } | ConvertTo-Json -Compress
      `, { program, argline: args.map(quoteWinArg).join(' '), blocked: [...INTERPRETERS] });
      return { ok: true, launched: res.exe };
    },
  });
}
