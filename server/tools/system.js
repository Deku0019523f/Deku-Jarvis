// Outils système : CPU, RAM, disques, batterie, température, réseau, infos Windows, alimentation.
import os from 'node:os';
import dns from 'node:dns/promises';
import { execFile } from 'node:child_process';
import { IS_WINDOWS } from '../config.js';
import { runPS, runPSJson } from '../platform/powershell.js';
import { getAgents, VK } from '../platform/agent.js';

// ---------- CPU (échantillonnage Node, sans processus externe) ----------
let lastCpu = os.cpus();
let cpuPercent = 0;
function sampleCpu() {
  const now = os.cpus();
  let idle = 0;
  let total = 0;
  now.forEach((c, i) => {
    const p = lastCpu[i]?.times || c.times;
    const t = c.times;
    const dTotal = (t.user - p.user) + (t.nice - p.nice) + (t.sys - p.sys) + (t.irq - p.irq) + (t.idle - p.idle);
    idle += t.idle - p.idle;
    total += dTotal;
  });
  lastCpu = now;
  if (total > 0) cpuPercent = Math.round((1 - idle / total) * 1000) / 10;
  return cpuPercent;
}

// ---------- Informations WMI mises en cache ----------
const cache = new Map();
async function cached(key, ttlMs, fn) {
  const c = cache.get(key);
  if (c && c.expires > Date.now()) return c.value;
  if (c?.pending) return c.pending;
  const pending = fn().then((value) => {
    cache.set(key, { value, expires: Date.now() + ttlMs });
    return value;
  }).catch((e) => {
    cache.delete(key);
    throw e;
  });
  cache.set(key, { ...(c || {}), pending, expires: 0 });
  return pending;
}

const STATIC_PS = `
$os = Get-CimInstance Win32_OperatingSystem
$cpu = Get-CimInstance Win32_Processor | Select-Object -First 1
$gpu = Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name
$cs = Get-CimInstance Win32_ComputerSystem
[pscustomobject]@{
  osName = $os.Caption; osVersion = $os.Version; osBuild = $os.BuildNumber; arch = $os.OSArchitecture
  installDate = $os.InstallDate.ToString('o'); lastBoot = $os.LastBootUpTime.ToString('o')
  cpuName = $cpu.Name.Trim(); cpuCores = $cpu.NumberOfCores; cpuThreads = $cpu.NumberOfLogicalProcessors
  gpu = @($gpu); manufacturer = $cs.Manufacturer; model = $cs.Model; user = $env:USERNAME
} | ConvertTo-Json -Compress -Depth 3
`;

const DYNAMIC_PS = `
$disks = Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
  [pscustomobject]@{ drive = $_.DeviceID; label = $_.VolumeName; total = [int64]$_.Size; free = [int64]$_.FreeSpace; fs = $_.FileSystem }
}
$bat = Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue | Select-Object -First 1
$battery = $null
if ($bat) { $battery = [pscustomobject]@{ percent = [int]$bat.EstimatedChargeRemaining; charging = ($bat.BatteryStatus -in 2,6,7,8,9); status = [int]$bat.BatteryStatus; minutesLeft = $bat.EstimatedRunTime } }
$temp = $null
try {
  $z = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop | Select-Object -First 1
  if ($z) { $temp = [math]::Round(($z.CurrentTemperature / 10) - 273.15, 1) }
} catch { }
[pscustomobject]@{ disks = @($disks); battery = $battery; temperature = $temp } | ConvertTo-Json -Compress -Depth 4
`;

export async function staticInfo() {
  const base = {
    hostname: os.hostname(), platform: process.platform, release: os.release(), version: os.version?.() || '',
    cpuModel: os.cpus()[0]?.model?.trim(), cpuThreads: os.cpus().length, totalMem: os.totalmem(),
  };
  if (!IS_WINDOWS) return base;
  try { return { ...base, ...(await cached('static', 10 * 60_000, () => runPSJson(STATIC_PS, null, { timeoutMs: 30_000 }))) }; } catch (e) {
    return { ...base, error: e.message };
  }
}

export async function dynamicInfo() {
  if (!IS_WINDOWS) {
    const fs = await import('node:fs');
    try {
      const s = fs.statfsSync('/');
      return { disks: [{ drive: '/', label: 'root', total: s.blocks * s.bsize, free: s.bavail * s.bsize }], battery: null, temperature: null };
    } catch { return { disks: [], battery: null, temperature: null }; }
  }
  return cached('dynamic', 30_000, () => runPSJson(DYNAMIC_PS, null, { timeoutMs: 30_000 }));
}

/** Statistiques légères poussées en temps réel au dashboard. */
export async function liveStats() {
  const total = os.totalmem();
  const free = os.freemem();
  let dyn = { disks: [], battery: null, temperature: null };
  try { dyn = await dynamicInfo(); } catch { /* indisponible */ }
  return {
    ts: Date.now(),
    cpu: sampleCpu(),
    memory: { total, used: total - free, percent: Math.round(((total - free) / total) * 1000) / 10 },
    disks: dyn.disks || [],
    battery: dyn.battery,
    temperature: dyn.temperature,
    uptime: os.uptime(),
  };
}

function execText(cmd, args, timeout = 8000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, timeout }, (err, stdout) => resolve(err ? '' : stdout.toString()));
  });
}

export async function networkInfo() {
  const ifaces = [];
  for (const [name, addrs] of Object.entries(os.networkInterfaces())) {
    for (const a of addrs || []) {
      if (a.family === 'IPv4' && !a.internal) ifaces.push({ name, address: a.address, mac: a.mac, netmask: a.netmask });
    }
  }
  let internet = false;
  let latencyMs = null;
  const t = Date.now();
  try {
    await Promise.race([dns.resolve('www.google.com'), new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 3000))]);
    internet = true;
    latencyMs = Date.now() - t;
  } catch { /* hors ligne */ }
  let wifi = null;
  if (IS_WINDOWS) {
    const out = await execText('netsh', ['wlan', 'show', 'interfaces']);
    const ssid = out.match(/^\s*SSID\s*:\s*(.+)$/m);
    const signal = out.match(/^\s*Signal\s*:\s*(\d+)\s*%/m);
    if (ssid) wifi = { ssid: ssid[1].trim(), signal: signal ? Number(signal[1]) : null };
  }
  return { interfaces: ifaces, internet, dnsLatencyMs: latencyMs, wifi };
}

const POWER = {
  shutdown: ['shutdown.exe', ['/s', '/t', '15', '/c', 'Arrêt demandé par DEKU JARVIS']],
  restart: ['shutdown.exe', ['/r', '/t', '15', '/c', 'Redémarrage demandé par DEKU JARVIS']],
  cancel: ['shutdown.exe', ['/a']],
  logoff: ['shutdown.exe', ['/l']],
};

export function register(registry) {
  registry.register({
    name: 'get_system_status',
    title: 'État du système',
    description: 'Obtenir l\'état du PC : processeur (modèle et utilisation), mémoire RAM, espace disque, batterie, température si disponible, version de Windows et durée de fonctionnement.',
    permission: 'system',
    risk: 'read',
    handler: async () => {
      const [s, live] = await Promise.all([staticInfo(), liveStats()]);
      return { system: s, live };
    },
  });

  registry.register({
    name: 'get_network_status',
    title: 'État du réseau',
    description: 'Vérifier la connexion réseau : interfaces et adresses IP locales, accès Internet, réseau Wi-Fi et signal.',
    permission: 'system',
    risk: 'read',
    handler: () => networkInfo(),
  });

  registry.register({
    name: 'power_action',
    title: 'Alimentation du PC',
    description: 'Éteindre, redémarrer, mettre en veille, fermer la session du PC, ou annuler un arrêt programmé. Nécessite toujours une confirmation de l\'utilisateur.',
    permission: 'system',
    parameters: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['shutdown', 'restart', 'sleep', 'logoff', 'cancel'], description: 'Action à effectuer' } },
      required: ['action'],
      additionalProperties: false,
    },
    risk: (a) => (a.action === 'cancel' ? 'write' : 'sensitive'),
    summary: (a) => ({ shutdown: 'Éteindre le PC (dans 15 s)', restart: 'Redémarrer le PC (dans 15 s)', sleep: 'Mettre le PC en veille', logoff: 'Fermer la session Windows', cancel: 'Annuler l\'arrêt programmé' })[a.action],
    handler: async ({ action }) => {
      if (!IS_WINDOWS) throw new Error('Disponible uniquement sous Windows');
      if (action === 'sleep') {
        await runPS('Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState("Suspend", $false, $false) | Out-Null');
        return { ok: true, message: 'Mise en veille demandée' };
      }
      const [cmd, args] = POWER[action];
      await new Promise((res, rej) => execFile(cmd, args, { windowsHide: true }, (e) => (e && action !== 'cancel' ? rej(e) : res())));
      return { ok: true, message: action === 'cancel' ? 'Arrêt annulé' : `${action} programmé dans 15 secondes (annulable)` };
    },
  });

  registry.register({
    name: 'lock_pc',
    title: 'Verrouiller le PC',
    description: 'Verrouiller la session Windows (écran de connexion).',
    permission: 'system',
    risk: 'write',
    summary: () => 'Verrouiller la session Windows',
    handler: async () => {
      await getAgents().input.send('lock');
      return { ok: true };
    },
  });

  registry.register({
    name: 'media_control',
    title: 'Volume et média',
    description: 'Contrôler le son et la lecture multimédia : volume +, volume -, muet, lecture/pause, piste suivante/précédente. "steps" répète l\'action (ex. 5 pour monter le volume de 10 %).',
    permission: 'system',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['volume_up', 'volume_down', 'mute', 'play_pause', 'next', 'previous', 'stop'] },
        steps: { type: 'integer', minimum: 1, maximum: 50, default: 1 },
      },
      required: ['action'],
      additionalProperties: false,
    },
    risk: 'write',
    summary: (a) => `Média : ${a.action} ×${a.steps || 1}`,
    handler: async ({ action, steps = 1 }) => {
      const key = { volume_up: VK.volumeup, volume_down: VK.volumedown, mute: VK.volumemute, play_pause: VK.mediaplaypause, next: VK.medianext, previous: VK.mediaprev, stop: VK.mediastop }[action];
      const n = action.startsWith('volume_') ? steps : 1;
      for (let i = 0; i < n; i++) await getAgents().input.send('combo', { keys: [key] });
      return { ok: true };
    },
  });
}
