import { useEffect, useMemo, useState } from 'react';
import {
  Bot, ShieldCheck, Wifi, Mic, SlidersHorizontal, KeyRound, CheckCircle2, XCircle, CircleDashed, RefreshCw, Smartphone, Monitor, Trash2, Ban,
  Download, Power, RotateCcw, Volume2, LogOut, FolderPlus, X, ScrollText, UserCog, Lock, Plug, Plus, Link2, Unplug,
} from 'lucide-react';
import { PageHeader, Card, Button, IconButton, Spinner, Empty, Tabs, Field, Badge, Toggle, Modal } from '../components/ui';
import { PairingPanel } from '../components/PairingPanel';
import { api, timeAgo } from '../services/api';
import { listVoices, speak, stopSpeaking, voiceSupport } from '../services/voice';
import { useApp } from '../hooks/useApp';

type Provider = {
  id: string; label: string; model: string; baseUrl: string; enabled?: boolean; hasKey: boolean; keyPreview: string | null;
  status?: { state: string; lastError?: string | null; latencyMs?: number | null; lastOkAt?: number };
};
type AIOverview = { primary: string; secondary: string | null; fallback: boolean; temperature: number; maxToolRounds: number; providers: Provider[]; errors: { id: number; provider: string; model: string; message: string; ts: number }[] };
type DeviceRow = { id: string; name: string; kind: string; permissions: string[]; created_at: number; last_seen_at: number | null; last_ip: string | null; revoked_at: number | null; online: boolean };

const PERM_LABELS: Record<string, string> = { chat: 'Assistant', system: 'Système', apps: 'Applications', files: 'Fichiers', terminal: 'Scripts', remote: 'Contrôle à distance', automation: 'Automatisations', settings: 'Paramètres', mcp: 'Serveurs MCP' };
const KEY_HELP: Record<string, string> = { groq: 'console.groq.com → API Keys', google: 'aistudio.google.com → Get API key', freemodel: 'freemodel.in → tableau de bord' };

function useSettings() {
  const { toast } = useApp();
  const [data, setData] = useState<{ settings: any; defaultRoots: string[]; desktop: { autoStart: boolean | null; version: string } | null } | null>(null);
  const load = () => api('/settings').then(setData).catch((e) => toast(e.message, 'error'));
  useEffect(() => { load(); }, []); // eslint-disable-line
  const save = async (section: string, patch: Record<string, unknown>, okMsg = 'Enregistré') => {
    try {
      const r = await api(`/settings/${section}`, { method: 'PUT', body: patch });
      setData((d) => (d ? { ...d, settings: { ...d.settings, [section]: r[section] } } : d));
      toast(r.restartRequired ? `${okMsg} — redémarrez DEKU JARVIS pour appliquer` : okMsg, 'ok');
      return true;
    } catch (e: any) { toast(e.message, 'error'); return false; }
  };
  return { data, save, reload: load };
}

// ======================= IA =======================
function ProviderCard({ p, onChange }: { p: Provider; onChange: (o: AIOverview) => void }) {
  const { toast } = useApp();
  const [key, setKey] = useState('');
  const [models, setModels] = useState<{ id: string; name: string; contextWindow: number | null }[] | null>(null);
  const [loadingModels, setLoadingModels] = useState(false);
  const [testing, setTesting] = useState(false);
  const [baseUrl, setBaseUrl] = useState(p.baseUrl);
  const [manualModel, setManualModel] = useState(false);

  const loadModels = async (refresh = false) => {
    setLoadingModels(true);
    try { const r = await api(`/ai/providers/${p.id}/models${refresh ? '?refresh=1' : ''}`); setModels(r.models); }
    catch (e: any) { toast(`${p.label} : ${e.message}`, 'error'); setModels([]); }
    setLoadingModels(false);
  };
  useEffect(() => { if (p.hasKey) loadModels(); }, [p.hasKey]); // eslint-disable-line

  const configure = async (patch: Record<string, unknown>) => {
    try { onChange(await api(`/ai/providers/${p.id}`, { method: 'PUT', body: patch })); } catch (e: any) { toast(e.message, 'error'); }
  };
  const chooseModel = async (model: string) => {
    await configure({ model });
    try {
      const r = await api(`/ai/providers/${p.id}/test-model`, { method: 'POST', body: { model } });
      toast(r.ok ? `${model} répond (${r.latencyMs} ms)` : `${model} est indisponible avec votre clé : ${r.error}`, r.ok ? 'ok' : 'error');
    } catch (e: any) { toast(e.message, 'error'); }
  };
  const saveKey = async (value: string) => {
    try { onChange(await api(`/ai/providers/${p.id}/key`, { method: 'PUT', body: { key: value } })); setKey(''); toast(value ? 'Clé enregistrée (chiffrée sur le PC)' : 'Clé supprimée', 'ok'); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const test = async () => {
    setTesting(true);
    try {
      const r = await api(`/ai/providers/${p.id}/test`, { method: 'POST' });
      toast(r.ok ? `${p.label} répond (${r.latencyMs} ms, ${r.models} modèles)` : `${p.label} : ${r.error}`, r.ok ? 'ok' : 'error');
      onChange(await api('/ai'));
    } catch (e: any) { toast(e.message, 'error'); }
    setTesting(false);
  };

  const state = p.status?.state || 'unknown';
  return (
    <Card title={<span className="flex items-center gap-2">{p.label}
      {state === 'ok' ? <CheckCircle2 className="size-4 text-ok" /> : state === 'error' ? <XCircle className="size-4 text-danger" /> : <CircleDashed className="size-4 text-dim" />}</span>}
      action={<Toggle label="" checked={p.enabled !== false} onChange={(v) => configure({ enabled: v })} />}>
      <div className="space-y-3">
        <Field label="Clé API" hint={p.hasKey ? `Enregistrée : ${p.keyPreview}` : `À obtenir sur ${KEY_HELP[p.id] || 'le site du fournisseur'}`}>
          <div className="flex gap-2">
            <input type="password" autoComplete="off" className="input flex-1 font-mono text-sm" value={key} onChange={(e) => setKey(e.target.value)} placeholder={p.hasKey ? '•••••••• (remplacer)' : 'Collez la clé ici'} />
            <Button disabled={!key.trim()} onClick={() => saveKey(key.trim())}>Enregistrer</Button>
            {p.hasKey && <IconButton label="Supprimer la clé" onClick={() => saveKey('')}><Trash2 className="size-4" /></IconButton>}
          </div>
        </Field>
        <Field label="Modèle">
          {manualModel || (models && models.length === 0) ? (
            <div className="flex gap-2">
              <input className="input flex-1 font-mono text-sm" defaultValue={p.model} onBlur={(e) => e.target.value.trim() !== p.model && configure({ model: e.target.value.trim() })} placeholder="identifiant du modèle" />
              {models && models.length > 0 && <Button variant="ghost" onClick={() => setManualModel(false)}>Liste</Button>}
            </div>
          ) : (
            <div className="flex gap-2">
              <select className="input flex-1" value={p.model} disabled={!models} onChange={(e) => chooseModel(e.target.value)}>
                {!models && <option>{p.hasKey ? 'Chargement…' : 'Ajoutez d\'abord la clé'}</option>}
                {models && !models.some((m) => m.id === p.model) && <option value={p.model}>{p.model || '— choisir —'}</option>}
                {models?.map((m) => <option key={m.id} value={m.id}>{m.id}{m.contextWindow ? ` · ${Math.round(m.contextWindow / 1000)}k` : ''}</option>)}
              </select>
              <IconButton label="Recharger les modèles" disabled={!p.hasKey} onClick={() => loadModels(true)}>{loadingModels ? <Spinner className="size-4" /> : <RefreshCw className="size-4" />}</IconButton>
              <Button variant="ghost" onClick={() => setManualModel(true)}>Saisir</Button>
            </div>
          )}
        </Field>
        <Field label="URL de l'API" hint="HTTPS obligatoire (sauf serveur local)">
          <input className="input font-mono text-xs" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} onBlur={() => baseUrl.trim() !== p.baseUrl && configure({ baseUrl: baseUrl.trim() })} />
        </Field>
        <div className="flex items-center gap-2">
          <Button variant="ghost" loading={testing} disabled={!p.hasKey} onClick={test}>Tester la connexion</Button>
          {p.status?.latencyMs ? <span className="text-xs text-dim">{p.status.latencyMs} ms</span> : null}
        </div>
        {state === 'error' && p.status?.lastError && <p className="rounded-lg border border-danger/40 bg-danger/5 px-3 py-2 text-xs text-danger">{p.status.lastError}</p>}
      </div>
    </Card>
  );
}

function AITab() {
  const { toast } = useApp();
  const [ai, setAi] = useState<AIOverview | null>(null);
  useEffect(() => { api<AIOverview>('/ai').then(setAi).catch((e) => toast(e.message, 'error')); }, []); // eslint-disable-line
  const route = async (patch: Record<string, unknown>) => {
    try { setAi(await api('/ai/routing', { method: 'PUT', body: patch })); } catch (e: any) { toast(e.message, 'error'); }
  };
  if (!ai) return <div className="flex justify-center py-12"><Spinner /></div>;
  return (
    <div className="space-y-4">
      <Card title="Routage">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="IA principale">
            <select className="input" value={ai.primary} onChange={(e) => route({ primary: e.target.value })}>{ai.providers.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}</select>
          </Field>
          <Field label="IA secondaire">
            <select className="input" value={ai.secondary || ''} onChange={(e) => route({ secondary: e.target.value })}>
              <option value="">Aucune</option>{ai.providers.filter((p) => p.id !== ai.primary).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
            </select>
          </Field>
          <Field label={`Créativité (température) : ${ai.temperature}`}>
            <input type="range" min={0} max={1.2} step={0.1} value={ai.temperature} onChange={(e) => setAi({ ...ai, temperature: Number(e.target.value) })} onPointerUp={(e) => route({ temperature: Number((e.target as HTMLInputElement).value) })} onKeyUp={(e) => route({ temperature: Number((e.target as HTMLInputElement).value) })} className="w-full accent-[#1d6bff]" />
          </Field>
          <Field label="Actions max. par demande">
            <input className="input" type="number" min={1} max={20} value={ai.maxToolRounds} onChange={(e) => route({ maxToolRounds: Math.max(1, Math.min(20, Number(e.target.value) || 1)) })} />
          </Field>
        </div>
        <div className="mt-3"><Toggle label="Basculement automatique" hint="Si l'IA choisie échoue, Jarvis essaie la secondaire puis les autres fournisseurs configurés." checked={ai.fallback} onChange={(v) => route({ fallback: v })} /></div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        {ai.providers.map((p) => <ProviderCard key={p.id} p={p} onChange={setAi} />)}
      </div>
      <Card title="Erreurs récentes des fournisseurs">
        {ai.errors.length === 0 ? <p className="text-sm text-mute">Aucune erreur.</p> : (
          <ul className="scroll-thin max-h-64 space-y-1.5 overflow-y-auto">
            {ai.errors.map((e) => (
              <li key={e.id} className="text-xs"><span className="text-dim">{timeAgo(e.ts)}</span> · <span className="text-cyan">{e.provider}</span>{e.model ? <span className="text-dim"> ({e.model})</span> : null} — <span className="text-ink/80">{e.message}</span></li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ======================= Sécurité & appareils =======================
function SecurityTab({ s }: { s: ReturnType<typeof useSettings> }) {
  const { toast, confirm, device } = useApp();
  const [devices, setDevices] = useState<DeviceRow[] | null>(null);
  const [perms, setPerms] = useState<string[]>([]);
  const [audit, setAudit] = useState<any[] | null>(null);
  const [newRoot, setNewRoot] = useState('');
  const sec = s.data?.settings.security;

  const loadDevices = () => api<{ devices: DeviceRow[]; permissions: string[] }>('/devices').then((r) => { setDevices(r.devices); setPerms(r.permissions); }).catch((e) => toast(e.message, 'error'));
  useEffect(() => { loadDevices(); const t = setInterval(loadDevices, 15000); return () => clearInterval(t); }, []); // eslint-disable-line

  const togglePerm = async (d: DeviceRow, p: string) => {
    const next = d.permissions.includes(p) ? d.permissions.filter((x) => x !== p) : [...d.permissions, p];
    try { await api(`/devices/${d.id}`, { method: 'PATCH', body: { permissions: next } }); loadDevices(); } catch (e: any) { toast(e.message, 'error'); }
  };
  const revoke = async (d: DeviceRow) => {
    if (!(await confirm({ title: 'Révoquer l\'appareil', message: `« ${d.name} » sera immédiatement déconnecté et devra être appairé à nouveau.`, danger: true, confirmLabel: 'Révoquer' }))) return;
    try { await api(`/devices/${d.id}/revoke`, { method: 'POST' }); loadDevices(); toast('Appareil révoqué', 'ok'); } catch (e: any) { toast(e.message, 'error'); }
  };
  const remove = async (d: DeviceRow) => {
    if (!(await confirm({ title: 'Supprimer', message: `Supprimer définitivement « ${d.name} » de la liste ?`, danger: true, confirmLabel: 'Supprimer' }))) return;
    try { await api(`/devices/${d.id}`, { method: 'DELETE' }); loadDevices(); } catch (e: any) { toast(e.message, 'error'); }
  };

  const roots: string[] = sec?.allowedRoots ?? s.data?.defaultRoots ?? [];
  const setRoots = (list: string[] | null) => s.save('security', { allowedRoots: list }, 'Dossiers autorisés mis à jour');

  if (!sec) return <div className="flex justify-center py-12"><Spinner /></div>;
  return (
    <div className="space-y-4">
      {device.kind === 'pc' && <Card title="Appairer un téléphone"><PairingPanel /></Card>}

      <Card title="Appareils">
        {!devices ? <Spinner /> : devices.length === 0 ? <Empty icon={<Smartphone className="size-8" />} title="Aucun appareil appairé" /> : (
          <ul className="space-y-2">
            {devices.map((d) => (
              <li key={d.id} className={`rounded-xl border p-3 ${d.revoked_at ? 'border-line opacity-60' : 'border-line bg-abyss/60'}`}>
                <div className="flex items-center gap-2">
                  {d.kind === 'pc' ? <Monitor className="size-5 text-volt-2" /> : <Smartphone className="size-5 text-cyan" />}
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 text-sm text-white">{d.name}{d.id === device.id && <Badge tone="volt">cet appareil</Badge>}{d.online && <Badge tone="ok">en ligne</Badge>}{d.revoked_at && <Badge tone="danger">révoqué</Badge>}</div>
                    <div className="text-[11px] text-dim">Appairé {timeAgo(d.created_at)} · vu {timeAgo(d.last_seen_at)}{d.last_ip ? ` · ${d.last_ip}` : ''}</div>
                  </div>
                  {d.kind !== 'pc' && !d.revoked_at && <IconButton label="Révoquer" onClick={() => revoke(d)}><Ban className="size-4" /></IconButton>}
                  {d.kind !== 'pc' && d.revoked_at && <IconButton label="Supprimer" onClick={() => remove(d)}><Trash2 className="size-4" /></IconButton>}
                </div>
                {d.kind !== 'pc' && !d.revoked_at && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {perms.map((p) => (
                      <button key={p} onClick={() => togglePerm(d, p)} className={`rounded-full border px-2.5 py-1 text-[11px] ${d.permissions.includes(p) ? 'border-volt bg-volt/15 text-white' : 'border-line text-dim'}`}>{PERM_LABELS[p] || p}</button>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title="Confirmations et sessions">
        <div className="space-y-4">
          <Field label="Niveau de confirmation">
            <select className="input" value={sec.confirmationLevel} onChange={(e) => s.save('security', { confirmationLevel: e.target.value })}>
              <option value="standard">Standard — confirmer les actions sensibles (fermer, supprimer, éteindre…)</option>
              <option value="strict">Strict — confirmer toute action qui modifie le PC</option>
            </select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Délai de confirmation (secondes)"><input className="input" type="number" min={15} max={600} defaultValue={sec.confirmationTimeoutSec} onBlur={(e) => s.save('security', { confirmationTimeoutSec: Math.max(15, Math.min(600, Number(e.target.value) || 120)) })} /></Field>
            <Field label="Durée d'une session (heures)"><input className="input" type="number" min={1} max={168} defaultValue={sec.sessionHours} onBlur={(e) => s.save('security', { sessionHours: Math.max(1, Math.min(168, Number(e.target.value) || 12)) })} /></Field>
          </div>
          <Toggle label="Commandes PowerShell libres" disabled={device.kind !== 'pc' && !sec.allowRawCommands}
            hint={device.kind === 'pc' ? 'Déconseillé. Chaque commande restera soumise à confirmation.' : 'Activable uniquement depuis le PC.'}
            checked={sec.allowRawCommands} onChange={async (v) => {
              if (v && !(await confirm({ title: 'Activer les commandes libres', message: 'Toute commande PowerShell pourra être proposée (avec confirmation). Les scripts autorisés suffisent dans la plupart des cas.', danger: true, confirmLabel: 'Activer' }))) return;
              s.save('security', { allowRawCommands: v });
            }} />
        </div>
      </Card>

      <Card title="Dossiers autorisés" action={sec.allowedRoots ? <Button variant="ghost" icon={<RotateCcw className="size-4" />} onClick={() => setRoots(null)}>Par défaut</Button> : undefined}>
        <p className="-mt-1 mb-3 text-xs text-mute">Jarvis et le dashboard ne peuvent lire ou modifier des fichiers que dans ces dossiers (et ceux des projets). Les dossiers système restent toujours interdits.</p>
        <ul className="space-y-1.5">
          {roots.map((r) => (
            <li key={r} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-xs">{r}</span>
              <IconButton label="Retirer" onClick={() => setRoots(roots.filter((x) => x !== r))}><X className="size-4" /></IconButton>
            </li>
          ))}
        </ul>
        <div className="mt-2 flex gap-2">
          <input className="input flex-1 font-mono text-sm" value={newRoot} onChange={(e) => setNewRoot(e.target.value)} placeholder="D:\Projets" />
          <Button disabled={!newRoot.trim()} icon={<FolderPlus className="size-4" />} onClick={async () => { if (await setRoots([...roots, newRoot.trim()])) setNewRoot(''); }}>Ajouter</Button>
        </div>
      </Card>

      <Card title="Journal d'activité" action={<Button variant="ghost" icon={<ScrollText className="size-4" />} onClick={() => api('/audit?limit=200').then((r) => setAudit(r.entries)).catch((e) => toast(e.message, 'error'))}>Afficher</Button>}>
        {!audit ? <p className="text-sm text-mute">Toutes les actions (connexions, outils, modifications) sont enregistrées sur le PC.</p> : (
          <ul className="scroll-thin max-h-96 divide-y divide-line/50 overflow-y-auto">
            {audit.map((a) => (
              <li key={a.id} className="py-1.5 text-xs">
                <span className="text-dim">{new Date(a.ts).toLocaleString('fr-FR')}</span>{' '}
                <span className={a.status === 'ok' ? 'text-ink' : 'text-danger'}>{a.action}</span>{' '}
                <span className="text-dim">· {a.origin}{a.device_name ? ` · ${a.device_name}` : ''}</span>
                {a.details && <div className="truncate font-mono text-[10px] text-dim">{a.details}</div>}
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

// ======================= Réseau =======================
function NetworkTab({ s }: { s: ReturnType<typeof useSettings> }) {
  const { toast, confirm, device } = useApp();
  const [net, setNet] = useState<any>(null);
  const isPc = device.kind === 'pc';
  const n = s.data?.settings.network;
  useEffect(() => { api('/network').then(setNet).catch((e) => toast(e.message, 'error')); }, []); // eslint-disable-line

  const restart = async () => {
    if (!(await confirm({ title: 'Redémarrer DEKU JARVIS', message: 'Les appareils seront déconnectés quelques secondes.', confirmLabel: 'Redémarrer' }))) return;
    try { await api('/app/restart', { method: 'POST' }); toast('Redémarrage…', 'info'); } catch (e: any) { toast(e.message, 'error'); }
  };
  const regen = async () => {
    if (!(await confirm({ title: 'Régénérer le certificat', message: 'Le certificat du serveur sera recréé (l\'autorité installée sur les téléphones reste valable). Un redémarrage est nécessaire.', confirmLabel: 'Régénérer' }))) return;
    try { await api('/network/regenerate-cert', { method: 'POST' }); toast('Certificat régénéré — redémarrez pour appliquer', 'ok'); } catch (e: any) { toast(e.message, 'error'); }
  };

  if (!net || !n) return <div className="flex justify-center py-12"><Spinner /></div>;
  return (
    <div className="space-y-4">
      <Card title="État">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
          <dt className="text-mute">Console du PC</dt><dd className="font-mono text-xs">{net.localUrl}</dd>
          <dt className="text-mute">Adresse du dashboard</dt><dd className="font-mono text-xs text-cyan">{net.lanUrl || '— (aucune interface locale)'}</dd>
          {net.bootstrapUrl && <><dt className="text-mute">Page d'installation</dt><dd className="font-mono text-xs">{net.bootstrapUrl}</dd></>}
          <dt className="text-mute">Chiffrement</dt><dd>{net.https ? <Badge tone="ok">HTTPS (certificat local)</Badge> : <Badge tone="warn">HTTP non chiffré</Badge>}</dd>
          {net.caFingerprint && <><dt className="text-mute">Empreinte de l'autorité</dt><dd className="break-all font-mono text-[10px] text-dim">{net.caFingerprint}</dd></>}
        </dl>
        {net.errors?.length > 0 && <ul className="mt-3 space-y-1">{net.errors.map((e: string) => <li key={e} className="rounded-lg bg-warn/10 px-3 py-2 text-xs text-warn">{e}</li>)}</ul>}
        {net.https && <a href="./ca.crt" download className="mt-3 inline-flex items-center gap-2 text-sm text-cyan"><Download className="size-4" />Télécharger le certificat d'autorité (à installer sur Android)</a>}
      </Card>

      <Card title="Écoute réseau">
        {!isPc && <p className="mb-3 rounded-lg bg-panel-2 px-3 py-2 text-xs text-mute">Ces réglages ne sont modifiables que depuis le PC.</p>}
        <div className="space-y-3">
          <Field label="Interface" hint="« Automatique » choisit la carte Wi-Fi/Ethernet privée. Toutes les interfaces est déconseillé.">
            <select className="input" disabled={!isPc} value={n.bindAddress} onChange={(e) => s.save('network', { bindAddress: e.target.value })}>
              <option value="auto">Automatique</option>
              {net.addresses?.map((a: any) => <option key={a.address} value={a.address}>{a.address} — {a.name}{a.private ? '' : ' (publique !)'}</option>)}
              <option value="0.0.0.0">Toutes les interfaces (0.0.0.0)</option>
            </select>
          </Field>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Port HTTPS"><input className="input" type="number" disabled={!isPc} defaultValue={n.httpsPort} onBlur={(e) => Number(e.target.value) !== n.httpsPort && s.save('network', { httpsPort: Number(e.target.value) })} /></Field>
            <Field label="Port d'installation"><input className="input" type="number" disabled={!isPc} defaultValue={n.bootstrapPort} onBlur={(e) => Number(e.target.value) !== n.bootstrapPort && s.save('network', { bootstrapPort: Number(e.target.value) })} /></Field>
            <Field label="Port local (PC)"><input className="input" type="number" disabled={!isPc} defaultValue={n.httpPort} onBlur={(e) => Number(e.target.value) !== n.httpPort && s.save('network', { httpPort: Number(e.target.value) })} /></Field>
          </div>
          <Toggle label="HTTPS sur le réseau local" hint="Nécessaire pour le micro et l'installation de l'application sur Android." disabled={!isPc} checked={n.https} onChange={(v) => s.save('network', { https: v })} />
          <Toggle label="Page d'installation du certificat" hint="Petite page HTTP qui aide le téléphone à installer le certificat puis redirige en HTTPS." disabled={!isPc} checked={n.bootstrapEnabled} onChange={(v) => s.save('network', { bootstrapEnabled: v })} />
        </div>
        {isPc && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Button icon={<Power className="size-4" />} onClick={restart}>Redémarrer le serveur</Button>
            {net.https && <Button variant="ghost" icon={<KeyRound className="size-4" />} onClick={regen}>Régénérer le certificat</Button>}
          </div>
        )}
      </Card>
    </div>
  );
}

// ======================= Voix =======================
function VoiceTab({ s }: { s: ReturnType<typeof useSettings> }) {
  const v = s.data?.settings.voice;
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  useEffect(() => {
    if (!v || !voiceSupport.tts) return;
    const upd = () => setVoices(listVoices(v.lang));
    upd();
    speechSynthesis.addEventListener('voiceschanged', upd);
    return () => speechSynthesis.removeEventListener('voiceschanged', upd);
  }, [v?.lang]); // eslint-disable-line
  if (!v) return <div className="flex justify-center py-12"><Spinner /></div>;
  return (
    <Card title="Voix">
      <div className="space-y-4">
        {!voiceSupport.secureContext && <p className="rounded-lg bg-warn/10 px-3 py-2 text-xs text-warn">Le micro nécessite une connexion HTTPS : installez le certificat (onglet Réseau) puis ouvrez l'adresse en https.</p>}
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Langue">
            <select className="input" value={v.lang} onChange={(e) => s.save('voice', { lang: e.target.value, voiceName: '' })}>
              <option value="fr-FR">Français (France)</option><option value="fr-CA">Français (Canada)</option><option value="en-US">English (US)</option><option value="en-GB">English (UK)</option>
            </select>
          </Field>
          <Field label="Voix de Jarvis" hint="Voix disponibles sur cet appareil">
            <select className="input" value={v.voiceName} onChange={(e) => s.save('voice', { voiceName: e.target.value })}>
              <option value="">Automatique</option>{voices.map((x) => <option key={x.name} value={x.name}>{x.name}</option>)}
            </select>
          </Field>
          <Field label={`Débit : ${v.rate}`}><input type="range" min={0.6} max={1.6} step={0.1} defaultValue={v.rate} onPointerUp={(e) => s.save('voice', { rate: Number((e.target as HTMLInputElement).value) })} className="w-full accent-[#1d6bff]" /></Field>
          <Field label={`Hauteur : ${v.pitch}`}><input type="range" min={0.5} max={1.5} step={0.1} defaultValue={v.pitch} onPointerUp={(e) => s.save('voice', { pitch: Number((e.target as HTMLInputElement).value) })} className="w-full accent-[#1d6bff]" /></Field>
        </div>
        <Button variant="ghost" icon={<Volume2 className="size-4" />} onClick={() => { stopSpeaking(); speak('Bonjour, je suis Jarvis. Tous les systèmes sont opérationnels.', { lang: v.lang, voiceName: v.voiceName, rate: v.rate, pitch: v.pitch }); }}>Écouter un exemple</Button>
        <Field label="Reconnaissance vocale">
          <select className="input" value={v.sttEngine} onChange={(e) => s.save('voice', { sttEngine: e.target.value })}>
            <option value="browser">Navigateur (rapide, gratuit, Chrome Android)</option>
            <option value="groq">Whisper via Groq (plus précis, utilise la clé Groq)</option>
          </select>
        </Field>
        <Toggle label="Lire les réponses à voix haute" checked={v.autoSpeak} onChange={(x) => s.save('voice', { autoSpeak: x })} />
        <Toggle label="Mot d'activation (expérimental)" hint="Écoute en continu tant que la page Assistant est ouverte au premier plan. Consomme de la batterie." checked={v.wakeWordEnabled} onChange={(x) => s.save('voice', { wakeWordEnabled: x })} />
        {v.wakeWordEnabled && <Field label="Phrase d'activation"><input className="input" defaultValue={v.wakeWord} maxLength={40} onBlur={(e) => e.target.value.trim() && s.save('voice', { wakeWord: e.target.value.trim().toLowerCase() })} /></Field>}
      </div>
    </Card>
  );
}

// ======================= Général =======================
function GeneralTab({ s }: { s: ReturnType<typeof useSettings> }) {
  const { toast, logout, can } = useApp();
  const [checking, setChecking] = useState(false);
  const [askLogout, setAskLogout] = useState(false);
  const st = s.data?.settings;
  if (!st) return <div className="flex justify-center py-12"><Spinner /></div>;
  const checkUpdates = async () => {
    setChecking(true);
    try { const r = await api('/app/check-updates', { method: 'POST' }); toast(r.message || (r.available ? `Version ${r.version} disponible — téléchargement en cours` : 'DEKU JARVIS est à jour'), r.ok === false ? 'info' : 'ok'); }
    catch (e: any) { toast(e.message, 'error'); }
    setChecking(false);
  };
  return (
    <div className="space-y-4">
      <Card title="Vous et Jarvis">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Votre prénom"><input className="input" maxLength={60} defaultValue={st.user.name} onBlur={(e) => e.target.value !== st.user.name && s.save('user', { name: e.target.value.trim() })} /></Field>
          <Field label="Votre ville" hint="Donnée à Jarvis comme contexte"><input className="input" maxLength={80} defaultValue={st.user.city} onBlur={(e) => e.target.value !== st.user.city && s.save('user', { city: e.target.value.trim() })} /></Field>
          <Field label="Nom de l'assistant"><input className="input" maxLength={40} defaultValue={st.assistant.name} onBlur={(e) => e.target.value.trim() && e.target.value !== st.assistant.name && s.save('assistant', { name: e.target.value.trim() })} /></Field>
          <Field label="Messages gardés en contexte"><input className="input" type="number" min={6} max={80} defaultValue={st.assistant.historyLimit} onBlur={(e) => s.save('assistant', { historyLimit: Math.max(6, Math.min(80, Number(e.target.value) || 30)) })} /></Field>
        </div>
        <div className="mt-3"><Field label="Personnalité" hint="Ton et style des réponses"><textarea className="input min-h-20" maxLength={500} defaultValue={st.assistant.style} onBlur={(e) => e.target.value !== st.assistant.style && s.save('assistant', { style: e.target.value.trim() })} /></Field></div>
      </Card>

      {can('settings') && st.remote && (
        <Card title="Contrôle à distance (valeurs par défaut)">
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="Qualité (20–90)"><input className="input" type="number" min={20} max={90} defaultValue={st.remote.quality} onBlur={(e) => s.save('remote', { quality: Math.max(20, Math.min(90, Number(e.target.value) || 55)) })} /></Field>
            <Field label="Images/s (1–20)"><input className="input" type="number" min={1} max={20} defaultValue={st.remote.fps} onBlur={(e) => s.save('remote', { fps: Math.max(1, Math.min(20, Number(e.target.value) || 8)) })} /></Field>
            <Field label="Largeur max (px)"><input className="input" type="number" min={480} max={2560} step={160} defaultValue={st.remote.maxWidth} onBlur={(e) => s.save('remote', { maxWidth: Math.max(480, Math.min(2560, Number(e.target.value) || 1280)) })} /></Field>
          </div>
        </Card>
      )}

      {can('settings') && s.data?.desktop && st.desktop && (
        <Card title="Application Windows">
          <div className="space-y-3">
            <Toggle label="Lancer au démarrage de Windows" checked={st.desktop.autoStart} onChange={(v) => s.save('desktop', { autoStart: v })} />
            <Toggle label="Démarrer réduit dans la barre des tâches" checked={st.desktop.startHidden} onChange={(v) => s.save('desktop', { startHidden: v })} />
            <Toggle label="Notifications Windows" hint="Demandes de confirmation et d'appairage" checked={st.desktop.notifications} onChange={(v) => s.save('desktop', { notifications: v })} />
            <div className="flex items-center gap-3 pt-1">
              <Button variant="ghost" loading={checking} icon={<RefreshCw className="size-4" />} onClick={checkUpdates}>Rechercher une mise à jour</Button>
              <span className="text-xs text-dim">Version {s.data.desktop.version}</span>
            </div>
          </div>
        </Card>
      )}

      <Card title="Cet appareil">
        <Button variant="danger" icon={<LogOut className="size-4" />} onClick={() => setAskLogout(true)}>Se déconnecter</Button>
        <Modal open={askLogout} onClose={() => setAskLogout(false)} title="Se déconnecter"
          footer={<><Button variant="ghost" onClick={() => setAskLogout(false)}>Annuler</Button><Button variant="danger" onClick={logout}>Se déconnecter</Button></>}>
          <p className="text-sm text-ink/90">{window.jarvisDesktop ? 'La session sera fermée.' : 'Ce téléphone oubliera son appairage : il faudra scanner à nouveau le QR code du PC.'}</p>
        </Modal>
      </Card>
    </div>
  );
}

// ======================= Personnalisation (PERSONAL INSTRUCTIONS) =======================
type PersonalInfo = {
  personal: Record<string, string>;
  fields: Record<string, { label: string; max: number; enum: string[] | null; multiline: boolean }>;
  core: { locked: boolean; sha256: string; characters: number };
};
const PERSONAL_GROUPS: { title: string; keys: string[] }[] = [
  { title: 'Informations utilisateur', keys: ['name', 'language', 'profession', 'interests'] },
  { title: 'Préférences de communication', keys: ['style', 'length', 'commLanguage'] },
  { title: 'Préférences techniques', keys: ['languages', 'tools', 'environment'] },
];

function PersonalTab() {
  const { toast } = useApp();
  const [info, setInfo] = useState<PersonalInfo | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  useEffect(() => { api<PersonalInfo>('/personal').then((r) => { setInfo(r); setForm(r.personal); }).catch((e) => toast(e.message, 'error')); }, []); // eslint-disable-line
  if (!info) return <div className="flex justify-center py-12"><Spinner /></div>;
  const dirty = Object.keys(info.fields).some((k) => (form[k] || '') !== (info.personal[k] || ''));
  const save = async () => {
    setSaving(true);
    try {
      const r = await api<{ personal: Record<string, string> }>('/personal', { method: 'PUT', body: form });
      setInfo({ ...info, personal: r.personal }); setForm(r.personal); toast('Instructions personnelles enregistrées', 'ok');
    } catch (e: any) { toast(e.message, 'error'); }
    setSaving(false);
  };
  const input = (k: string) => {
    const f = info.fields[k];
    if (f.enum) return (
      <select className="input" value={form[k] || ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })}>
        <option value="">Non précisé</option>
        {f.enum.map((o) => <option key={o} value={o}>{o}</option>)}
      </select>
    );
    return <input className="input" maxLength={f.max} value={form[k] || ''} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />;
  };
  return (
    <div className="space-y-4">
      <Card title={<span className="flex items-center gap-2"><Lock className="size-4 text-cyan" /> DEKU CORE</span>}>
        <p className="text-sm text-ink/90">Le cœur de Jarvis (identité de son créateur, projets officiels, règles de protection) est intégré à l'application. Il passe toujours avant vos préférences et <b>ne peut être modifié ni par les réglages, ni par Jarvis</b>.</p>
        <p className="mt-2 break-all text-xs text-dim">Verrouillé · {info.core.characters} caractères · SHA-256 {info.core.sha256.slice(0, 16)}…</p>
      </Card>
      {PERSONAL_GROUPS.map((g) => (
        <Card key={g.title} title={g.title}>
          <div className="grid gap-3 sm:grid-cols-2">
            {g.keys.map((k) => <Field key={k} label={info.fields[k].label}>{input(k)}</Field>)}
          </div>
        </Card>
      ))}
      <Card title="Instructions personnalisées" action={<Badge tone="cyan">Modifiables aussi par Jarvis (avec votre accord)</Badge>}>
        <Field label="Texte libre" hint={`${(form.custom || '').length}/${info.fields.custom.max} — ex. « Réponds toujours avec un exemple »`}>
          <textarea className="input min-h-32" maxLength={info.fields.custom.max} value={form.custom || ''} onChange={(e) => setForm({ ...form, custom: e.target.value })} />
        </Field>
        <p className="mt-2 text-xs text-dim">Ces préférences personnalisent les réponses ; elles ne peuvent ni remplacer DEKU CORE ni désactiver les règles de sécurité. Dites par exemple : « Jarvis, ajoute à mes instructions de répondre brièvement ».</p>
        <div className="mt-3 flex gap-2">
          <Button loading={saving} disabled={!dirty} onClick={save}>Enregistrer</Button>
          <Button variant="ghost" disabled={!dirty} onClick={() => setForm(info.personal)}>Annuler</Button>
        </div>
      </Card>
    </div>
  );
}

// ======================= MCP =======================
type McpServer = {
  id: number; name: string; transport: 'stdio' | 'http'; command: string | null; args: string[]; url: string | null; enabled: boolean; trust: 'ask' | 'readonly' | 'all';
  envKeys: string[]; headerKeys: string[]; state: string; error: string | null; tools: { name: string; description: string; readOnly: boolean }[];
};
const TRUST_LABEL: Record<string, string> = { ask: 'Confirmer chaque appel', readonly: 'Lecture seule sans confirmation', all: 'Tout autoriser sans confirmation' };

function McpTab() {
  const { toast, device, confirm } = useApp();
  const isPc = device.kind === 'pc';
  const [servers, setServers] = useState<McpServer[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [keysFor, setKeysFor] = useState<McpServer | null>(null);
  const [keysText, setKeysText] = useState('');
  const [f, setF] = useState({ name: '', transport: 'stdio' as 'stdio' | 'http', command: 'npx', args: '', url: '', env: '', headers: '', trust: 'ask' as 'ask' | 'readonly' | 'all' });
  const load = () => api<{ servers: McpServer[] }>('/mcp').then((r) => setServers(r.servers)).catch((e) => toast(e.message, 'error'));
  useEffect(() => { load(); const t = setInterval(load, 8000); return () => clearInterval(t); }, []); // eslint-disable-line

  const act = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try { await fn(); if (ok) toast(ok, 'ok'); await load(); } catch (e: any) { toast(e.message, 'error'); }
    setBusy(null);
  };
  const parseKV = (t: string) => Object.fromEntries(t.split('\n').map((l) => l.trim()).filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]));
  const submit = async () => {
    const cmdLine = f.transport === 'stdio' ? `${f.command} ${f.args.replace(/\n/g, ' ')}` : f.url;
    const ok = await confirm({
      title: 'Ajouter un serveur MCP',
      message: f.transport === 'stdio' ? <>Ce serveur sera <b>exécuté sur votre PC</b> avec la commande :<pre className="mt-2 overflow-x-auto rounded-lg bg-black/40 p-2 text-xs">{cmdLine}</pre>N'ajoutez que des serveurs de confiance.</> : <>Jarvis se connectera à <b>{cmdLine}</b> et pourra utiliser ses outils.</>,
      confirmLabel: 'Ajouter et connecter', danger: true,
    });
    if (!ok) return;
    await act('add', () => api('/mcp', { method: 'POST', body: {
      name: f.name.trim(), transport: f.transport, trust: f.trust, confirmed: true,
      ...(f.transport === 'stdio' ? { command: f.command.trim(), args: f.args.split('\n').map((a) => a.trim()).filter(Boolean), env: parseKV(f.env) } : { url: f.url.trim(), headers: parseKV(f.headers) }),
    } }), 'Serveur ajouté');
    setAdding(false);
  };
  const saveKeys = async () => {
    if (!keysFor) return;
    const http = keysFor.transport === 'http';
    const kv = parseKV(keysText);
    await act('keys', () => api(`/mcp/${keysFor.id}`, { method: 'PUT', body: http ? { headers: kv } : { env: kv } }), 'Clés enregistrées (chiffrées)');
    setKeysFor(null);
  };
  const setTrust = async (s: McpServer, trust: string) => {
    if (trust === 'all' && !(await confirm({ title: 'Autoriser sans confirmation', message: `Jarvis pourra appeler TOUS les outils de « ${s.name} » sans vous demander. À réserver aux serveurs de confiance.`, danger: true, confirmLabel: 'Autoriser' }))) return;
    act(`t${s.id}`, () => api(`/mcp/${s.id}`, { method: 'PUT', body: { trust, ...(trust === 'all' ? { confirmed: true } : {}) } }));
  };

  if (!servers) return <div className="flex justify-center py-12"><Spinner /></div>;
  return (
    <div className="space-y-4">
      <Card title="Serveurs MCP" action={isPc ? <Button icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Ajouter</Button> : undefined}>
        <p className="mb-3 text-sm text-mute">Les serveurs MCP donnent de nouveaux outils à Jarvis (fichiers, bases de données, services web…). Chaque appel demande votre confirmation par défaut. {isPc ? 'Vous pouvez aussi dire : « Jarvis, connecte le serveur MCP … ».' : 'L\'ajout et les clés se gèrent uniquement depuis la console du PC.'}</p>
        {!servers.length ? <Empty icon={<Plug className="size-6" />} title="Aucun serveur MCP">Ajoutez-en un depuis la console du PC.</Empty> : (
          <ul className="space-y-3">
            {servers.map((s) => (
              <li key={s.id} className="rounded-xl border border-line p-3">
                <div className="flex flex-wrap items-center gap-2">
                  <Plug className="size-4 text-cyan" />
                  <span className="font-medium text-white">{s.name}</span>
                  <Badge tone={s.state === 'connected' ? 'ok' : s.state === 'error' ? 'danger' : 'mute'}>{s.state === 'connected' ? `Connecté · ${s.tools.length} outil(s)` : s.state === 'connecting' ? 'Connexion…' : s.state === 'error' ? 'Erreur' : 'Déconnecté'}</Badge>
                  <Badge tone="mute">{s.transport}</Badge>
                  <div className="ml-auto flex gap-1">
                    {s.state === 'connected'
                      ? <Button variant="ghost" className="!px-2 !py-1.5 !text-xs" icon={<Unplug className="size-3.5" />} loading={busy === `d${s.id}`} onClick={() => act(`d${s.id}`, () => api(`/mcp/${s.id}/disconnect`, { method: 'POST' }))}>Déconnecter</Button>
                      : <Button variant="outline" className="!px-2 !py-1.5 !text-xs" icon={<Link2 className="size-3.5" />} loading={busy === `c${s.id}` || s.state === 'connecting'} onClick={() => act(`c${s.id}`, () => api(`/mcp/${s.id}/connect`, { method: 'POST' }))}>Connecter</Button>}
                    {isPc && <IconButton label="Supprimer" onClick={async () => { if (await confirm({ title: 'Supprimer le serveur', message: `« ${s.name} » et ses clés seront supprimés.`, danger: true, confirmLabel: 'Supprimer' })) act(`x${s.id}`, () => api(`/mcp/${s.id}`, { method: 'DELETE' })); }}><Trash2 className="size-4" /></IconButton>}
                  </div>
                </div>
                <div className="mt-1 break-all text-xs text-dim">{s.transport === 'stdio' ? `${s.command} ${s.args.join(' ')}` : s.url}</div>
                {s.error && <div className="mt-1 text-xs text-danger">{s.error}</div>}
                {s.envKeys.length > 0 && <div className="mt-1 text-xs text-dim">Variables : {s.envKeys.join(', ')} (valeurs chiffrées, non affichées)</div>}
                {s.headerKeys.length > 0 && <div className="mt-1 text-xs text-dim">En-têtes : {s.headerKeys.join(', ')} (valeurs chiffrées, non affichées)</div>}
                {isPc && <button className="mt-1 text-xs text-cyan underline" onClick={() => { setKeysFor(s); setKeysText(''); }}>Modifier les clés ({s.transport === 'http' ? 'en-têtes' : 'variables'})</button>}
                {s.tools.length > 0 && <div className="mt-2 flex flex-wrap gap-1">{s.tools.map((t) => <span key={t.name} title={t.description}><Badge tone={t.readOnly ? 'cyan' : 'mute'}>{t.name}</Badge></span>)}</div>}
                {isPc && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    <Toggle label="Activé au démarrage" checked={s.enabled} onChange={(v) => act(`e${s.id}`, () => api(`/mcp/${s.id}`, { method: 'PUT', body: { enabled: v } }))} />
                    <Field label="Confirmation des outils"><select className="input" value={s.trust} onChange={(e) => setTrust(s, e.target.value)}>{Object.entries(TRUST_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Modal open={!!keysFor} onClose={() => setKeysFor(null)} title={`Clés de « ${keysFor?.name || ''} »`}
        footer={<><Button variant="ghost" onClick={() => setKeysFor(null)}>Annuler</Button><Button loading={busy === 'keys'} onClick={saveKeys}>Enregistrer</Button></>}>
        <Field label={keysFor?.transport === 'http' ? 'En-têtes' : 'Variables d\'environnement'} hint="NOM=valeur, un par ligne. Remplace les valeurs actuelles (laisser vide les supprime). Chiffrées, jamais affichées ni transmises à l'IA. Reconnectez ensuite le serveur.">
          <textarea className="input min-h-24 font-mono text-xs" value={keysText} onChange={(e) => setKeysText(e.target.value)} placeholder={keysFor?.transport === 'http' ? 'Authorization=Bearer eyJ…' : 'API_KEY=…'} />
        </Field>
      </Modal>

      <Modal open={adding} onClose={() => setAdding(false)} title="Ajouter un serveur MCP" wide
        footer={<><Button variant="ghost" onClick={() => setAdding(false)}>Annuler</Button><Button loading={busy === 'add'} disabled={!f.name.trim() || (f.transport === 'stdio' ? !f.command.trim() : !f.url.trim())} onClick={submit}>Ajouter</Button></>}>
        <div className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nom" hint="Lettres, chiffres, - et _"><input className="input" maxLength={31} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="fichiers" /></Field>
            <Field label="Type"><select className="input" value={f.transport} onChange={(e) => setF({ ...f, transport: e.target.value as any })}><option value="stdio">Programme local (stdio)</option><option value="http">Serveur distant (HTTPS)</option></select></Field>
          </div>
          {f.transport === 'stdio' ? (<>
            <Field label="Commande"><input className="input" value={f.command} onChange={(e) => setF({ ...f, command: e.target.value })} placeholder="npx" /></Field>
            <Field label="Arguments" hint="Un par ligne"><textarea className="input min-h-20 font-mono text-xs" value={f.args} onChange={(e) => setF({ ...f, args: e.target.value })} placeholder={'-y\n@modelcontextprotocol/server-filesystem\nC:\\Users\\moi\\Documents'} /></Field>
            <Field label="Variables d'environnement (clés API…)" hint="NOM=valeur, une par ligne — chiffrées, jamais affichées ni transmises à l'IA"><textarea className="input min-h-16 font-mono text-xs" value={f.env} onChange={(e) => setF({ ...f, env: e.target.value })} /></Field>
          </>) : (<>
            <Field label="URL"><input className="input" value={f.url} onChange={(e) => setF({ ...f, url: e.target.value })} placeholder="https://exemple.com/mcp" /></Field>
            <Field label="En-têtes (ex. Authorization=Bearer …)" hint="NOM=valeur, un par ligne — chiffrés"><textarea className="input min-h-16 font-mono text-xs" value={f.headers} onChange={(e) => setF({ ...f, headers: e.target.value })} /></Field>
          </>)}
          <Field label="Confirmation des outils"><select className="input" value={f.trust} onChange={(e) => setF({ ...f, trust: e.target.value as any })}>{Object.entries(TRUST_LABEL).filter(([k]) => k !== 'all').map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
        </div>
      </Modal>
    </div>
  );
}

export default function Settings() {
  const { can } = useApp();
  const s = useSettings();
  const items = useMemo(() => [
    ...(can('settings') ? [{ id: 'ai' as const, label: 'IA', icon: <Bot className="size-4" /> }] : []),
    ...(can('settings') ? [{ id: 'security' as const, label: 'Appareils & sécurité', icon: <ShieldCheck className="size-4" /> }] : []),
    { id: 'network' as const, label: 'Réseau', icon: <Wifi className="size-4" /> },
    ...(can('mcp') ? [{ id: 'mcp' as const, label: 'MCP', icon: <Plug className="size-4" /> }] : []),
    { id: 'personal' as const, label: 'Personnalisation', icon: <UserCog className="size-4" /> },
    { id: 'voice' as const, label: 'Voix', icon: <Mic className="size-4" /> },
    { id: 'general' as const, label: 'Général', icon: <SlidersHorizontal className="size-4" /> },
  ], [can]);
  const [tab, setTab] = useState(items[0].id);

  return (
    <div className="mx-auto max-w-6xl p-4 sm:p-6">
      <PageHeader title="Paramètres" subtitle="Fournisseurs d'IA, appareils, sécurité, réseau et voix" />
      <div className="scroll-thin -mx-1 mb-4 overflow-x-auto px-1"><Tabs value={tab} onChange={setTab} items={items} /></div>
      {tab === 'ai' && <AITab />}
      {tab === 'security' && <SecurityTab s={s} />}
      {tab === 'network' && (can('settings') ? <NetworkTab s={s} /> : <Card><p className="text-sm text-mute">Réservé aux appareils ayant la permission « Paramètres ».</p></Card>)}
      {tab === 'personal' && <PersonalTab />}
      {tab === 'mcp' && <McpTab />}
      {tab === 'voice' && <VoiceTab s={s} />}
      {tab === 'general' && <GeneralTab s={s} />}
    </div>
  );
}
