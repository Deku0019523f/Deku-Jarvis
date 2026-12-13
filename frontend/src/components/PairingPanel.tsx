// Panneau d'appairage (console PC) : QR code, code, demandes en attente à valider.
import { useCallback, useEffect, useState } from 'react';
import { Check, RefreshCw, ShieldCheck, Smartphone, X } from 'lucide-react';
import { api } from '../services/api';
import { getSocket } from '../services/socket';
import { useApp, useAction } from '../hooks/useApp';
import { Badge, Button, Spinner } from './ui';

type Req = { id: string; deviceName: string; ip: string; verification: string; status: string; createdAt: number };
type Info = { code: string; expiresAt: number; url: string | null; qr: string | null; pending: Req[]; fingerprint: string | null; lanUrl: string | null };

const PERMS: { id: string; label: string }[] = [
  { id: 'chat', label: 'Assistant' }, { id: 'system', label: 'Système' }, { id: 'apps', label: 'Applications' }, { id: 'files', label: 'Fichiers' },
  { id: 'terminal', label: 'Scripts' }, { id: 'remote', label: 'Écran / souris' }, { id: 'automation', label: 'Automatisation' }, { id: 'settings', label: 'Paramètres' },
];

export function PairingPanel() {
  const { toast } = useApp();
  const { busy, run } = useAction();
  const [info, setInfo] = useState<Info | null>(null);
  const [perms, setPerms] = useState<Record<string, string[]>>({});
  const [, tick] = useState(0);

  const load = useCallback(() => api<Info>('/pairing').then(setInfo).catch((e) => toast(e.message, 'error')), [toast]);

  useEffect(() => {
    load();
    const s = getSocket();
    const onReq = (r: Req) => { setInfo((i) => i && { ...i, pending: [...i.pending.filter((p) => p.id !== r.id), r] }); };
    const onUpd = () => load();
    s.on('pairing:request', onReq);
    s.on('pairing:update', onUpd);
    s.on('pairing:code', onUpd);
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => { s.off('pairing:request', onReq); s.off('pairing:update', onUpd); s.off('pairing:code', onUpd); clearInterval(t); };
  }, [load]);

  useEffect(() => {
    if (info && info.expiresAt < Date.now()) load();
  });

  const decide = (r: Req, approve: boolean) => run(r.id, async () => {
    await api(`/pairing/${r.id}/decide`, { body: { approve, permissions: perms[r.id] || PERMS.map((p) => p.id) } });
    await load();
  }, approve ? `${r.deviceName} est autorisé` : 'Demande refusée');

  if (!info) return <div className="flex justify-center py-10"><Spinner /></div>;
  const left = Math.max(0, Math.round((info.expiresAt - Date.now()) / 1000));

  return (
    <div className="grid gap-5 md:grid-cols-[260px_1fr]">
      <div className="flex flex-col items-center">
        {info.qr ? (
          <div className="rounded-2xl border border-line-2 bg-[#020812] p-3 shadow-[0_0_40px_-12px_rgba(0,229,255,.6)]">
            <div className="size-56" dangerouslySetInnerHTML={{ __html: info.qr }} />
          </div>
        ) : (
          <div className="flex size-60 items-center justify-center rounded-2xl border border-danger/40 p-4 text-center text-sm text-danger">Aucun réseau local détecté. Connectez le PC au Wi-Fi puis redémarrez DEKU JARVIS.</div>
        )}
        <div className="mt-3 font-mono text-2xl tracking-[.3em] text-white">{info.code}</div>
        <div className="mt-1 flex items-center gap-2 text-xs text-mute">
          Expire dans {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
          <button className="text-cyan hover:underline" onClick={() => run('rotate', async () => { await api('/pairing/rotate', { method: 'POST' }); await load(); })}><RefreshCw className="inline size-3" /> nouveau</button>
        </div>
      </div>
      <div className="space-y-3 text-sm">
        <ol className="list-decimal space-y-1.5 pl-5 text-mute">
          <li>Connectez le téléphone au <b className="text-ink">même Wi-Fi</b> que ce PC.</li>
          <li>Scannez le QR code avec l'appareil photo{info.url && <> (ou ouvrez <span className="break-all font-mono text-xs text-cyan">{info.url.replace(/\?.*/, '')}</span>)</>}.</li>
          <li>Installez le certificat proposé (une seule fois), puis demandez l'accès.</li>
          <li>Vérifiez que le code à 4 chiffres est identique, puis autorisez ci-dessous.</li>
        </ol>
        {info.fingerprint && <p className="break-all text-[11px] text-dim">Empreinte du certificat : {info.fingerprint}</p>}
        <div className="pt-1">
          <div className="label mb-2">Demandes en attente</div>
          {info.pending.length === 0 && <p className="text-mute">Aucune demande pour l'instant.</p>}
          {info.pending.map((r) => (
            <div key={r.id} className="mb-3 rounded-xl border border-volt/50 bg-volt/[.07] p-3">
              <div className="flex items-center gap-3">
                <Smartphone className="size-5 text-cyan" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-white">{r.deviceName}</div>
                  <div className="text-xs text-mute">{r.ip?.replace('::ffff:', '')}</div>
                </div>
                <div className="text-right">
                  <div className="label">Code</div>
                  <div className="font-mono text-xl tracking-widest text-white">{r.verification}</div>
                </div>
              </div>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {PERMS.map((p) => {
                  const sel = perms[r.id] || PERMS.map((x) => x.id);
                  const on = sel.includes(p.id);
                  return (
                    <button key={p.id} onClick={() => setPerms({ ...perms, [r.id]: on ? sel.filter((x) => x !== p.id) : [...sel, p.id] })}
                      className={`rounded-lg border px-2 py-1 text-xs ${on ? 'border-volt bg-volt/20 text-white' : 'border-line text-dim line-through'}`}>{p.label}</button>
                  );
                })}
              </div>
              <div className="mt-3 flex gap-2">
                <Button className="flex-1" loading={busy === r.id} onClick={() => decide(r, true)} icon={<Check className="size-4" />}>Autoriser</Button>
                <Button variant="danger" onClick={() => decide(r, false)} icon={<X className="size-4" />}>Refuser</Button>
              </div>
            </div>
          ))}
        </div>
        <p className="flex items-center gap-2 text-xs text-mute"><ShieldCheck className="size-4 text-ok" /> Chaque appareil reçoit un secret unique, révocable à tout moment dans Paramètres → Appareils. <Badge tone="cyan">{PERMS.length} permissions</Badge></p>
      </div>
    </div>
  );
}
