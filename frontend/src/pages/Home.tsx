import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Cpu, MemoryStick, HardDrive, BatteryCharging, Battery, Thermometer, MessageSquare, Activity, AppWindow, Workflow, Brain, FolderOpen, MonitorSmartphone, QrCode, Wifi, Smartphone, Eye } from 'lucide-react';
import { Card, Modal, Badge } from '../components/ui';
import { Reactor } from '../components/Reactor';
import { PairingPanel } from '../components/PairingPanel';
import { useApp } from '../hooks/useApp';
import { usePhoneBattery, useStats } from '../hooks/useStats';
import { api, formatBytes, timeAgo } from '../services/api';
import { getSocket } from '../services/socket';

function Ring({ value, label, sub, icon }: { value: number | null; label: string; sub?: string; icon: React.ReactNode }) {
  const v = value == null ? 0 : Math.min(100, Math.max(0, value));
  const r = 34;
  const c = 2 * Math.PI * r;
  const color = v > 85 ? '#ff4d6d' : v > 65 ? '#ffb547' : '#00e5ff';
  return (
    <div className="panel flex items-center gap-4 p-4">
      <svg viewBox="0 0 80 80" className="size-[74px] shrink-0 -rotate-90">
        <circle cx="40" cy="40" r={r} stroke="#13243b" strokeWidth="7" fill="none" />
        <circle cx="40" cy="40" r={r} stroke={color} strokeWidth="7" fill="none" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} style={{ transition: 'stroke-dashoffset .6s ease, stroke .3s', filter: `drop-shadow(0 0 6px ${color}88)` }} />
      </svg>
      <div className="min-w-0">
        <div className="label flex items-center gap-1.5">{icon}{label}</div>
        <div className="font-display text-2xl text-white">{value == null ? '—' : `${Math.round(v)}%`}</div>
        {sub && <div className="truncate text-xs text-mute">{sub}</div>}
      </div>
    </div>
  );
}

function Sparkline({ data }: { data: number[] }) {
  if (data.length < 2) return <div className="h-12" />;
  const pts = data.map((v, i) => `${(i / (data.length - 1)) * 200},${48 - (v / 100) * 44}`).join(' ');
  return (
    <svg viewBox="0 0 200 50" className="h-12 w-full" preserveAspectRatio="none">
      <polyline points={`0,50 ${pts} 200,50`} fill="rgba(29,107,255,.15)" stroke="none" />
      <polyline points={pts} fill="none" stroke="#1d6bff" strokeWidth="1.5" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

type Entry = { id: number; ts: number; action: string; details: string | null; status: string; device_name?: string; deviceId?: string };

const ACTION_LABEL: Record<string, string> = {
  'auth.session': 'Connexion', 'pairing.request': 'Demande d\'appairage', 'pairing.approved': 'Appareil autorisé', 'pairing.denied': 'Appairage refusé',
  'confirm.approved': 'Action autorisée', 'confirm.rejected': 'Action refusée', 'automation.run': 'Automatisation', 'remote.screen_start': 'Écran distant ouvert',
};
function labelOf(a: string) {
  if (ACTION_LABEL[a]) return ACTION_LABEL[a];
  if (a.startsWith('tool.')) return a.slice(5).replace(/_/g, ' ');
  return a.replace(/[._]/g, ' ');
}

export function Home() {
  const { device, connected, can } = useApp();
  const nav = useNavigate();
  const { stats, history } = useStats(can('system'));
  const phoneBat = usePhoneBattery();
  const [sys, setSys] = useState<any>(null);
  const [activity, setActivity] = useState<Entry[]>([]);
  const [pairOpen, setPairOpen] = useState(false);
  const [ai, setAi] = useState<any>(null);

  useEffect(() => {
    if (can('system')) api('/system/overview').then(setSys).catch(() => {});
    if (can('chat')) api('/ai').then(setAi).catch(() => {});
    api<{ entries: Entry[] }>('/audit?limit=12').then((r) => setActivity(r.entries)).catch(() => {});
    const s = getSocket();
    const on = (e: Entry) => setActivity((a) => [e, ...a].slice(0, 12));
    s.on('activity', on);
    return () => { s.off('activity', on); };
  }, [can]);

  const disk = stats?.disks?.[0];
  const diskPct = disk ? ((disk.total - disk.free) / disk.total) * 100 : null;
  const primary = ai?.providers?.find((p: any) => p.id === ai.primary);
  const aiReady = ai?.providers?.some((p: any) => p.hasKey && p.enabled);
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Bonjour' : hour < 18 ? 'Bon après-midi' : 'Bonsoir';

  return (
    <div className="mx-auto max-w-6xl space-y-5">
      <motion.section initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} className="panel panel-glow relative overflow-hidden p-5 sm:p-6">
        <div className="flex flex-col items-center gap-5 sm:flex-row">
          <Reactor size={112} state={connected ? 'idle' : 'offline'} />
          <div className="flex-1 text-center sm:text-left">
            <div className="label">{greet}</div>
            <h1 className="mt-1 font-display text-2xl text-white sm:text-3xl">Jarvis est {connected ? <span className="text-cyan glow-text">en ligne</span> : <span className="text-danger">hors ligne</span>}</h1>
            <div className="mt-2 flex flex-wrap justify-center gap-2 sm:justify-start">
              <Badge tone={connected ? 'ok' : 'danger'}><Wifi className="size-3" />{connected ? `Connecté à ${sys?.system?.hostname || 'PC'}` : 'PC injoignable'}</Badge>
              {ai && <Badge tone={aiReady ? 'volt' : 'warn'}>{aiReady ? `IA : ${primary?.label} · ${primary?.model || '—'}` : 'IA non configurée'}</Badge>}
              <Badge tone="mute"><Smartphone className="size-3" />{device.name}</Badge>
            </div>
          </div>
          <div className="flex w-full flex-col gap-2 sm:w-auto">
            {can('chat') && <button onClick={() => nav('/assistant')} className="flex items-center justify-center gap-2 rounded-2xl bg-volt px-6 py-4 font-display text-base text-white shadow-[0_0_30px_-6px_rgba(29,107,255,.9)] hover:bg-volt-2"><MessageSquare className="size-5" />Parler à Jarvis</button>}
            {device.kind === 'pc' && <button onClick={() => setPairOpen(true)} className="flex items-center justify-center gap-2 rounded-2xl border border-line-2 px-6 py-3 text-sm text-ink hover:border-volt"><QrCode className="size-4" />Appairer un téléphone</button>}
          </div>
        </div>
        {ai && !aiReady && <Link to="/settings" className="mt-4 block rounded-xl border border-warn/40 bg-warn/10 px-4 py-2.5 text-sm text-warn">Ajoutez une clé API (Groq, Gemini ou FreeModel) dans Paramètres → IA pour activer l'assistant →</Link>}
      </motion.section>

      {can('system') && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
          <Ring value={stats?.cpu ?? null} label="Processeur" icon={<Cpu className="size-3" />} sub={sys?.system?.cpuName || sys?.system?.cpuModel} />
          <Ring value={stats?.memory.percent ?? null} label="Mémoire RAM" icon={<MemoryStick className="size-3" />} sub={stats ? `${formatBytes(stats.memory.used)} / ${formatBytes(stats.memory.total)}` : undefined} />
          <Ring value={diskPct} label={`Stockage ${disk?.drive || ''}`} icon={<HardDrive className="size-3" />} sub={disk ? `${formatBytes(disk.free)} libres` : undefined} />
          <Ring value={stats?.battery?.percent ?? null} label="Batterie PC" icon={stats?.battery?.charging ? <BatteryCharging className="size-3" /> : <Battery className="size-3" />}
            sub={stats?.battery ? (stats.battery.charging ? 'En charge' : 'Sur batterie') : 'Secteur (pas de batterie)'} />
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr]">
        <div className="space-y-5">
          {can('system') && (
            <Card title="Activité processeur" action={<span className="flex items-center gap-3 text-xs text-mute">
              {stats?.temperature != null && <span className="flex items-center gap-1"><Thermometer className="size-3.5" />{stats.temperature} °C</span>}
              {phoneBat && <span className="flex items-center gap-1"><Smartphone className="size-3.5" />{phoneBat.level}%</span>}
              {stats && <span>Allumé depuis {Math.floor(stats.uptime / 3600)} h</span>}
            </span>}>
              <Sparkline data={history} />
              {sys?.system && <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-mute sm:grid-cols-3">
                <div><span className="text-dim">Windows</span><br /><span className="text-ink">{sys.system.osName || sys.system.release}</span></div>
                <div><span className="text-dim">Machine</span><br /><span className="text-ink">{sys.system.model || sys.system.hostname}</span></div>
                <div><span className="text-dim">Réseau</span><br /><span className="text-ink">{sys.network?.wifi?.ssid || sys.network?.interfaces?.[0]?.name || '—'}{sys.network?.internet ? ' · Internet OK' : ' · sans Internet'}</span></div>
              </div>}
            </Card>
          )}
          <div className="grid grid-cols-4 gap-3 sm:grid-cols-7">
            {[
              { to: '/remote', icon: MonitorSmartphone, label: 'Écran', perm: 'remote' }, { to: '/vision', icon: Eye, label: 'Vision', perm: 'remote' }, { to: '/apps', icon: AppWindow, label: 'Applis', perm: 'apps' },
              { to: '/files', icon: FolderOpen, label: 'Fichiers', perm: 'files' }, { to: '/automation', icon: Workflow, label: 'Tâches', perm: 'automation' },
              { to: '/memory', icon: Brain, label: 'Mémoire', perm: 'chat' }, { to: '/assistant', icon: MessageSquare, label: 'Chat', perm: 'chat' },
            ].filter((q) => can(q.perm)).map(({ to, icon: Icon, label }) => (
              <Link key={to} to={to} className="panel flex flex-col items-center gap-2 py-4 text-xs text-mute transition-colors hover:border-volt hover:text-white">
                <Icon className="size-5 text-cyan" />{label}
              </Link>
            ))}
          </div>
        </div>
        <Card title={<span className="flex items-center gap-2"><Activity className="size-3.5" />Activité récente</span>}>
          {activity.length === 0 && <p className="py-6 text-center text-sm text-mute">Aucune activité.</p>}
          <ul className="space-y-2.5">
            {activity.map((e) => (
              <li key={e.id} className="flex items-start gap-3 text-sm">
                <span className={`mt-1.5 size-2 shrink-0 rounded-full ${e.status === 'ok' ? 'bg-cyan' : e.status === 'error' ? 'bg-danger' : 'bg-warn'}`} />
                <div className="min-w-0 flex-1">
                  <div className="truncate capitalize text-ink">{labelOf(e.action)}</div>
                  {e.details && <div className="truncate text-xs text-mute">{e.details.replace(/^"|"$/g, '')}</div>}
                </div>
                <span className="shrink-0 text-[11px] text-dim">{timeAgo(e.ts)}</span>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      <Modal open={pairOpen} onClose={() => setPairOpen(false)} title="Appairer un téléphone" wide>
        <PairingPanel />
      </Modal>
    </div>
  );
}
