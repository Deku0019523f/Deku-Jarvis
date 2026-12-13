import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react';
import { getSocket } from '../services/socket';
import { runTool, ApiError } from '../services/api';
import type { Device } from '../services/auth';
import { Button, Modal } from '../components/ui';

type Toast = { id: number; tone: 'ok' | 'error' | 'info'; text: string };
type ConfirmReq = { title: string; message: ReactNode; confirmLabel?: string; danger?: boolean };

type Ctx = {
  device: Device;
  connected: boolean;
  toast: (text: string, tone?: Toast['tone']) => void;
  confirm: (req: ConfirmReq) => Promise<boolean>;
  can: (perm: string) => boolean;
  logout: () => void;
};

const AppCtx = createContext<Ctx | null>(null);

export function useApp() {
  const c = useContext(AppCtx);
  if (!c) throw new Error('useApp hors du fournisseur');
  return c;
}

export function AppProvider({ device, onLogout, children }: { device: Device; onLogout: () => void; children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [confirmReq, setConfirmReq] = useState<(ConfirmReq & { resolve: (v: boolean) => void }) | null>(null);
  const seq = useRef(0);

  const toast = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = ++seq.current;
    setToasts((t) => [...t.slice(-3), { id, tone, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), tone === 'error' ? 6000 : 3500);
  }, []);

  const confirm = useCallback((req: ConfirmReq) => new Promise<boolean>((resolve) => setConfirmReq({ ...req, resolve })), []);

  useEffect(() => {
    const s = getSocket();
    const on = () => setConnected(true);
    const off = () => setConnected(false);
    const revoked = () => { toast('Cet appareil a été révoqué depuis le PC', 'error'); onLogout(); };
    const connectError = (e: Error) => {
      setConnected(false);
      if (/session|authentification|révoqué/i.test(e.message)) onLogout();
    };
    s.on('connect', on);
    s.on('disconnect', off);
    s.on('connect_error', connectError);
    s.on('auth:revoked', revoked);
    if (s.connected) setConnected(true);
    return () => { s.off('connect', on); s.off('disconnect', off); s.off('connect_error', connectError); s.off('auth:revoked', revoked); };
  }, [onLogout, toast]);

  const close = (v: boolean) => { confirmReq?.resolve(v); setConfirmReq(null); };

  return (
    <AppCtx.Provider value={{ device, connected, toast, confirm, can: (p) => device.permissions.includes(p), logout: onLogout }}>
      {children}
      <Modal open={Boolean(confirmReq)} onClose={() => close(false)} title={confirmReq?.title || ''}
        footer={<>
          <Button variant="ghost" onClick={() => close(false)}>Annuler</Button>
          <Button variant={confirmReq?.danger ? 'danger' : 'primary'} onClick={() => close(true)}>{confirmReq?.confirmLabel || 'Confirmer'}</Button>
        </>}>
        <div className="text-sm text-ink/90">{confirmReq?.message}</div>
      </Modal>
      <div className="pointer-events-none fixed inset-x-0 top-3 z-[60] flex flex-col items-center gap-2 px-4">
        <AnimatePresence>
          {toasts.map((t) => (
            <motion.div key={t.id} initial={{ opacity: 0, y: -12 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -12 }}
              className="panel panel-glow pointer-events-auto flex max-w-md items-start gap-2.5 px-4 py-3 text-sm">
              {t.tone === 'ok' ? <CheckCircle2 className="mt-px size-4 shrink-0 text-ok" /> : t.tone === 'error' ? <XCircle className="mt-px size-4 shrink-0 text-danger" /> : <Info className="mt-px size-4 shrink-0 text-cyan" />}
              <span>{t.text}</span>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </AppCtx.Provider>
  );
}

/** Exécute une action et affiche les erreurs en notification. */
export function useAction() {
  const { toast } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(async <T,>(key: string, fn: () => Promise<T>, okMsg?: string): Promise<T | undefined> => {
    setBusy(key);
    try {
      const r = await fn();
      if (okMsg) toast(okMsg, 'ok');
      return r;
    } catch (e: any) {
      toast(e.message || 'Erreur', 'error');
      return undefined;
    } finally {
      setBusy(null);
    }
  }, [toast]);
  return { busy, run };
}

/**
 * Exécute un outil serveur depuis l'interface. Si le serveur exige une confirmation (428),
 * on affiche une boîte de dialogue puis on relance avec confirmed=true.
 */
export function useTool() {
  const { confirm } = useApp();
  return useCallback(async <T = any,>(name: string, args: Record<string, unknown>, ask?: { title: string; message: ReactNode; danger?: boolean; confirmLabel?: string }): Promise<T | null> => {
    try {
      return await runTool<T>(name, args, false);
    } catch (e) {
      if (!(e instanceof ApiError) || e.status !== 428) throw e;
      const ok = await confirm(ask || { title: 'Confirmer l\'action', message: 'Cette action est sensible. Continuer ?' });
      if (!ok) return null;
      return runTool<T>(name, args, true);
    }
  }, [confirm]);
}

export { AlertTriangle };
