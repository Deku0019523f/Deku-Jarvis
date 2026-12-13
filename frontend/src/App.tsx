import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { AppProvider } from './hooks/useApp';
import { Reactor } from './components/Reactor';
import { Spinner } from './components/ui';
import { clearSession, forgetDevice, getSession, getStoredDevice, loginAdmin, loginDevice, type Device } from './services/auth';
import { api } from './services/api';
import { closeSocket } from './services/socket';
import { PairPage } from './pages/Pair';
import { Home } from './pages/Home';

const Assistant = lazy(() => import('./pages/Assistant'));
const Remote = lazy(() => import('./pages/Remote'));
const Vision = lazy(() => import('./pages/Vision'));
const Apps = lazy(() => import('./pages/Apps'));
const Files = lazy(() => import('./pages/Files'));
const Automation = lazy(() => import('./pages/Automation'));
const Memory = lazy(() => import('./pages/Memory'));
const SettingsPage = lazy(() => import('./pages/Settings'));

type Phase = { state: 'loading' } | { state: 'ready'; device: Device } | { state: 'pair'; error?: string };

async function bootstrap(): Promise<Device | null> {
  // 1. Console Electron
  if (window.jarvisDesktop?.adminToken) return (await loginAdmin(window.jarvisDesktop.adminToken)).device;
  // 2. Lien administrateur (ce PC uniquement)
  const m = location.hash.match(/[?&]admin=([^&]+)/);
  if (m) {
    const s = await loginAdmin(decodeURIComponent(m[1]));
    history.replaceState(null, '', `${location.pathname}#/`);
    return s.device;
  }
  // 3. Session encore valide
  if (getSession()) {
    try { return (await api<{ device: Device }>('/auth/me')).device; } catch { clearSession(); }
  }
  // 4. Téléphone appairé
  if (getStoredDevice()) {
    try { return (await loginDevice()).device; } catch (e: any) {
      if (e.status === 401) forgetDevice();
      throw e;
    }
  }
  return null;
}

export function App() {
  const [phase, setPhase] = useState<Phase>({ state: 'loading' });

  const start: () => void = useCallback(() => {
    setPhase({ state: 'loading' });
    bootstrap()
      .then((device) => setPhase(device ? { state: 'ready', device } : { state: 'pair' }))
      .catch((e) => {
        // Coupure réseau / PC injoignable : l'appareil reste appairé, on réessaie au lieu de demander un nouvel appairage
        if (!e.status && getStoredDevice()) { setTimeout(start, 3000); return; }
        setPhase({ state: 'pair', error: e.message });
      });
  }, []);

  useEffect(() => {
    if (location.hash.startsWith('#/pair')) { setPhase({ state: 'pair' }); return; }
    start();
    const onUnauth = () => { closeSocket(); start(); };
    window.addEventListener('jarvis:unauthorized', onUnauth);
    return () => window.removeEventListener('jarvis:unauthorized', onUnauth);
  }, [start]);

  const logout = useCallback(() => {
    api('/auth/logout', { method: 'POST' }).catch(() => {});
    closeSocket();
    if (!window.jarvisDesktop) forgetDevice(); else clearSession();
    setPhase({ state: 'pair' });
  }, []);

  if (phase.state === 'loading') {
    return (
      <div className="app-bg flex h-full flex-col items-center justify-center gap-6">
        <Reactor size={130} state="thinking" />
        <div className="font-logo tracking-[.3em] text-mute">INITIALISATION…</div>
      </div>
    );
  }
  if (phase.state === 'pair') return <PairPage error={phase.error} onPaired={start} />;

  return (
    <AppProvider device={phase.device} onLogout={logout}>
      <HashRouter>
        <Suspense fallback={<div className="flex h-40 items-center justify-center"><Spinner /></div>}>
          <Routes>
            <Route element={<Layout />}>
              <Route index element={<Home />} />
              <Route path="assistant" element={<Assistant />} />
              <Route path="remote" element={<Remote />} />
              <Route path="vision" element={<Vision />} />
              <Route path="apps" element={<Apps />} />
              <Route path="files" element={<Files />} />
              <Route path="automation" element={<Automation />} />
              <Route path="memory" element={<Memory />} />
              <Route path="settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </Suspense>
      </HashRouter>
    </AppProvider>
  );
}
