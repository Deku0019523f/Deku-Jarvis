import { NavLink, Outlet, useLocation } from 'react-router-dom';
import { Home, MessageSquare, MonitorSmartphone, Eye, AppWindow, FolderOpen, Workflow, Brain, Settings, Wifi, WifiOff, LogOut } from 'lucide-react';
import { Logo } from './Reactor';
import { useApp } from '../hooks/useApp';
import { ConfirmCenter } from './ConfirmCenter';

export const NAV = [
  { to: '/', label: 'Accueil', icon: Home, perm: null },
  { to: '/assistant', label: 'Assistant', icon: MessageSquare, perm: 'chat' },
  { to: '/remote', label: 'Contrôle PC', icon: MonitorSmartphone, perm: 'remote' },
  { to: '/vision', label: 'DEKU VISION', icon: Eye, perm: 'remote' },
  { to: '/apps', label: 'Applications', icon: AppWindow, perm: 'apps' },
  { to: '/files', label: 'Fichiers', icon: FolderOpen, perm: 'files' },
  { to: '/automation', label: 'Automatisation', icon: Workflow, perm: 'automation' },
  { to: '/memory', label: 'Mémoire', icon: Brain, perm: 'chat' },
  { to: '/settings', label: 'Paramètres', icon: Settings, perm: null },
] as const;

const MOBILE = ['/', '/assistant', '/remote', '/files', '/settings'];

export function Layout() {
  const { device, connected, can, logout } = useApp();
  const loc = useLocation();
  const items = NAV.filter((n) => !n.perm || can(n.perm));
  const fullBleed = loc.pathname === '/assistant' || loc.pathname === '/remote';

  return (
    <div className="app-bg flex h-full">
      {/* Barre latérale (PC / tablette) */}
      <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-abyss/70 px-4 py-5 lg:flex">
        <Logo />
        <nav className="mt-8 flex flex-1 flex-col gap-1">
          {items.map(({ to, label, icon: Icon }) => (
            <NavLink key={to} to={to} end={to === '/'}
              className={({ isActive }) => `group flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm transition-colors ${isActive ? 'bg-volt/15 text-white shadow-[inset_2px_0_0_#1d6bff]' : 'text-mute hover:bg-white/[.03] hover:text-ink'}`}>
              <Icon className="size-[18px]" />{label}
            </NavLink>
          ))}
        </nav>
        <div className="rounded-xl border border-line p-3 text-xs">
          <div className="flex items-center gap-2">
            {connected ? <Wifi className="size-3.5 text-ok" /> : <WifiOff className="size-3.5 text-danger" />}
            <span className={connected ? 'text-ok' : 'text-danger'}>{connected ? 'Connecté au PC' : 'Déconnecté'}</span>
          </div>
          <div className="mt-1.5 flex items-center justify-between text-mute">
            <span className="truncate">{device.name}</span>
            {device.kind !== 'pc' && <button onClick={logout} title="Se déconnecter" className="hover:text-ink"><LogOut className="size-3.5" /></button>}
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {/* En-tête mobile */}
        <header className="flex items-center justify-between border-b border-line bg-abyss/80 px-4 py-2.5 backdrop-blur lg:hidden">
          <Logo compact />
          <div className="font-logo text-[13px] tracking-[.2em] text-white">DEKU <span className="text-cyan">JARVIS</span></div>
          <span className={`flex items-center gap-1.5 text-[11px] ${connected ? 'text-ok' : 'text-danger'}`}>
            <span className={`size-2 rounded-full ${connected ? 'bg-ok shadow-[0_0_8px_#2ee6a6]' : 'bg-danger'}`} />{connected ? 'PC' : 'Hors ligne'}
          </span>
        </header>

        <main className={`scroll-thin min-h-0 flex-1 ${fullBleed ? 'overflow-hidden' : 'overflow-y-auto px-4 pb-28 pt-5 sm:px-6 lg:px-8 lg:pb-10'}`}>
          <Outlet />
        </main>

        {/* Navigation basse (téléphone) */}
        <nav className="safe-bottom fixed inset-x-0 bottom-0 z-40 border-t border-line bg-abyss/95 backdrop-blur lg:hidden">
          <div className="grid grid-cols-5">
            {items.filter((n) => MOBILE.includes(n.to)).map(({ to, label, icon: Icon }) => (
              <NavLink key={to} to={to} end={to === '/'}
                className={({ isActive }) => `flex flex-col items-center gap-1 py-2.5 text-[10.5px] ${isActive ? 'text-cyan' : 'text-mute'}`}>
                <Icon className="size-5" />{label.replace('Contrôle PC', 'Écran')}
              </NavLink>
            ))}
          </div>
        </nav>
      </div>
      <ConfirmCenter />
    </div>
  );
}
