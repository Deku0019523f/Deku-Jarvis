// Demandes de confirmation émises par Jarvis (actions sensibles) : affichées sur tous
// les appareils autorisés ; la première réponse l'emporte.
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { ShieldAlert, Check, X } from 'lucide-react';
import { getSocket, emitAck } from '../services/socket';
import { useApp } from '../hooks/useApp';

type Req = { id: string; tool: string; title: string; summary: string; risk: string; expiresAt: number; origin: string };

export function ConfirmCenter() {
  const { toast, can } = useApp();
  const [items, setItems] = useState<Req[]>([]);
  const [, tick] = useState(0);

  useEffect(() => {
    const s = getSocket();
    const onReq = (r: Req) => {
      setItems((x) => (x.some((i) => i.id === r.id) ? x : [...x, r]));
      try { navigator.vibrate?.([60, 40, 60]); } catch { /* ignore */ }
    };
    const onRes = ({ id }: { id: string }) => setItems((x) => x.filter((i) => i.id !== id));
    const onHello = (h: { pendingConfirmations: Req[] }) => setItems(h.pendingConfirmations || []);
    s.on('confirm:request', onReq);
    s.on('confirm:resolved', onRes);
    s.on('hello', onHello);
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => { s.off('confirm:request', onReq); s.off('confirm:resolved', onRes); s.off('hello', onHello); clearInterval(t); };
  }, []);

  const respond = async (id: string, approved: boolean) => {
    try {
      await emitAck('confirm:respond', { id, approved });
      setItems((x) => x.filter((i) => i.id !== id));
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const visible = items.filter((i) => i.expiresAt > Date.now());
  if (!can('chat') && !visible.length) return null;

  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-[84px] z-50 flex flex-col items-center gap-2 px-3 lg:bottom-6">
      <AnimatePresence>
        {visible.map((r) => (
          <motion.div key={r.id} layout initial={{ opacity: 0, y: 30, scale: 0.96 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 20 }}
            className="pointer-events-auto w-full max-w-md overflow-hidden rounded-2xl border border-warn/50 bg-[#0d1220]/95 shadow-[0_0_40px_-10px_rgba(255,181,71,.6)] backdrop-blur">
            <div className="flex items-start gap-3 p-4">
              <ShieldAlert className="mt-0.5 size-5 shrink-0 text-warn" />
              <div className="min-w-0 flex-1">
                <div className="label !text-warn">Confirmation requise · {Math.max(0, Math.round((r.expiresAt - Date.now()) / 1000))} s</div>
                <div className="mt-1 font-display text-[15px] text-white">{r.title}</div>
                <div className="mt-0.5 break-words text-sm text-ink/85">{r.summary}</div>
              </div>
            </div>
            <div className="grid grid-cols-2 border-t border-warn/25">
              <button onClick={() => respond(r.id, false)} className="flex items-center justify-center gap-2 py-3 text-sm text-mute hover:bg-white/5"><X className="size-4" />Refuser</button>
              <button onClick={() => respond(r.id, true)} className="flex items-center justify-center gap-2 border-l border-warn/25 py-3 text-sm font-semibold text-warn hover:bg-warn/10"><Check className="size-4" />Autoriser</button>
            </div>
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  );
}
