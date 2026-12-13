// Appairage d'un téléphone : code du QR → demande → validation sur le PC → secret d'appareil.
import { useEffect, useRef, useState } from 'react';
import { motion } from 'framer-motion';
import { QrCode, Smartphone, ShieldCheck, Loader2, RefreshCw } from 'lucide-react';
import { Reactor } from '../components/Reactor';
import { Button, Field } from '../components/ui';
import { storeDevice } from '../services/auth';

function defaultName() {
  const ua = navigator.userAgent;
  const m = ua.match(/Android [\d.]+; ([^;)]+)/);
  if (m) return m[1].replace(/Build.*/, '').trim().slice(0, 40);
  if (/iPhone/.test(ua)) return 'iPhone';
  return 'Mon téléphone';
}

export function PairPage({ onPaired, error }: { onPaired: () => void; error?: string }) {
  const initialCode = (location.hash.match(/code=([A-Z0-9]+)/i)?.[1] || '').toUpperCase();
  const [code, setCode] = useState(initialCode);
  const [name, setName] = useState(defaultName());
  const [step, setStep] = useState<'form' | 'waiting' | 'done'>('form');
  const [verification, setVerification] = useState('');
  const [err, setErr] = useState(error || '');
  const [busy, setBusy] = useState(false);
  const poll = useRef<number | null>(null);

  useEffect(() => () => { if (poll.current) clearInterval(poll.current); }, []);

  const submit = async () => {
    setErr('');
    setBusy(true);
    try {
      const res = await fetch('./api/pair/request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: code.trim().toUpperCase(), deviceName: name.trim() || 'Téléphone' }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Demande refusée');
      setVerification(data.verification);
      setStep('waiting');
      poll.current = window.setInterval(async () => {
        try {
          const r = await fetch(`./api/pair/status/${data.requestId}?secret=${encodeURIComponent(data.pollSecret)}`);
          const s = await r.json();
          if (s.status === 'approved') {
            clearInterval(poll.current!);
            storeDevice({ deviceId: s.deviceId, deviceSecret: s.deviceSecret });
            setStep('done');
            history.replaceState(null, '', `${location.pathname}#/`);
            setTimeout(onPaired, 900);
          } else if (s.status === 'denied' || s.status === 'expired' || !r.ok) {
            clearInterval(poll.current!);
            setErr(s.status === 'denied' ? 'Le PC a refusé la connexion.' : 'La demande a expiré. Scannez un nouveau QR code.');
            setStep('form');
          }
        } catch { /* nouvel essai */ }
      }, 1500);
    } catch (e: any) {
      setErr(e.message.includes('fetch') ? 'PC injoignable' : e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="app-bg flex min-h-full items-center justify-center px-4 py-10">
      <motion.div initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} className="w-full max-w-md">
        <div className="mb-7 flex flex-col items-center text-center">
          <Reactor size={110} state={step === 'waiting' ? 'thinking' : 'idle'} />
          <h1 className="mt-5 font-logo text-2xl font-bold tracking-[.2em] text-white">DEKU <span className="text-cyan glow-text">JARVIS</span></h1>
          <p className="mt-2 text-sm text-mute">Connectez ce téléphone à votre PC</p>
        </div>

        <div className="panel panel-glow p-5">
          {step === 'form' && (
            <div className="space-y-4">
              {!initialCode && (
                <div className="flex gap-3 rounded-xl border border-line bg-abyss p-3 text-sm text-mute">
                  <QrCode className="mt-0.5 size-5 shrink-0 text-cyan" />
                  <span>Sur le PC, ouvrez DEKU JARVIS → <b className="text-ink">Appairer un téléphone</b>, puis scannez le QR code avec l'appareil photo, ou saisissez le code affiché.</span>
                </div>
              )}
              <Field label="Code d'appairage">
                <input className="input font-mono text-lg tracking-[.35em] uppercase" value={code} maxLength={12} autoCapitalize="characters" onChange={(e) => setCode(e.target.value.toUpperCase())} placeholder="XXXXXXXX" />
              </Field>
              <Field label="Nom de cet appareil">
                <input className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
              </Field>
              {err && <p className="rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{err}</p>}
              <Button className="w-full" onClick={submit} loading={busy} disabled={code.length < 6} icon={<Smartphone className="size-4" />}>Demander l'accès</Button>
            </div>
          )}
          {step === 'waiting' && (
            <div className="space-y-4 text-center">
              <Loader2 className="mx-auto size-7 animate-spin text-cyan" />
              <p className="text-sm text-mute">Validez la demande sur l'écran du PC.<br />Vérifiez que le code affiché est identique :</p>
              <div className="font-mono text-4xl font-semibold tracking-[.3em] text-white glow-text">{verification}</div>
              <Button variant="ghost" onClick={() => { if (poll.current) clearInterval(poll.current); setStep('form'); }} icon={<RefreshCw className="size-4" />}>Annuler</Button>
            </div>
          )}
          {step === 'done' && (
            <div className="space-y-3 py-4 text-center">
              <ShieldCheck className="mx-auto size-10 text-ok" />
              <p className="font-display text-lg text-white">Appareil autorisé</p>
              <p className="text-sm text-mute">Connexion au centre de contrôle…</p>
            </div>
          )}
        </div>
        {!window.isSecureContext && (
          <p className="mt-4 text-center text-xs text-dim">Connexion non chiffrée : le micro et l'installation de l'application nécessitent HTTPS (installez le certificat DEKU JARVIS).</p>
        )}
      </motion.div>
    </div>
  );
}
