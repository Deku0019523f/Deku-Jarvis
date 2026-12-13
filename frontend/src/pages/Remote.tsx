import { useCallback, useEffect, useRef, useState } from 'react';
import { MousePointer2, Hand, Keyboard, Settings2, Lock, Camera, Volume1, Volume2, VolumeX, Play, Maximize2, Minimize2, MonitorX, RefreshCw, Send, Copy, ClipboardPaste, Undo2, LayoutGrid, ArrowLeftRight } from 'lucide-react';
import { IconButton, Modal, Field, Spinner, Button } from '../components/ui';
import { getSocket, emitAck } from '../services/socket';
import { runTool } from '../services/api';
import { useApp } from '../hooks/useApp';

type Frame = { width: number; height: number; screenWidth: number; screenHeight: number; captureMs: number; ts: number };
type Monitor = { index: number; width: number; height: number; primary: boolean };
type Mode = 'direct' | 'pad';

const SPECIAL_KEYS: { label: string; combo: string }[] = [
  { label: 'Échap', combo: 'escape' }, { label: 'Tab', combo: 'tab' }, { label: 'Entrée', combo: 'enter' }, { label: '⌫', combo: 'backspace' },
  { label: 'Suppr', combo: 'delete' }, { label: '←', combo: 'left' }, { label: '↑', combo: 'up' }, { label: '↓', combo: 'down' }, { label: '→', combo: 'right' },
  { label: 'Début', combo: 'home' }, { label: 'Fin', combo: 'end' }, { label: 'PgPréc', combo: 'pageup' }, { label: 'PgSuiv', combo: 'pagedown' },
  { label: 'Win', combo: 'win' }, { label: 'Alt+Tab', combo: 'alt+tab' }, { label: 'Alt+F4', combo: 'alt+f4' }, { label: 'Ctrl+A', combo: 'ctrl+a' },
  { label: 'Ctrl+S', combo: 'ctrl+s' }, { label: 'Ctrl+F', combo: 'ctrl+f' }, { label: 'Ctrl+W', combo: 'ctrl+w' }, { label: 'Ctrl+T', combo: 'ctrl+t' },
  { label: 'F5', combo: 'f5' }, { label: 'F11', combo: 'f11' }, { label: 'Gest. tâches', combo: 'ctrl+shift+escape' },
];

export default function Remote() {
  const { toast } = useApp();
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const [frame, setFrame] = useState<Frame | null>(null);
  const [src, setSrc] = useState('');
  const [mode, setMode] = useState<Mode>(() => (('ontouchstart' in window) ? 'pad' : 'direct'));
  const [showKeys, setShowKeys] = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [text, setText] = useState('');
  const [opts, setOpts] = useState({ quality: 55, maxWidth: 1280, fps: 8, monitor: 0 });
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [stats, setStats] = useState({ fps: 0, kb: 0, latency: 0 });
  const [fullscreen, setFullscreen] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const urlRef = useRef('');
  const counter = useRef({ n: 0, bytes: 0, t: Date.now() });
  const optsRef = useRef(opts);
  optsRef.current = opts;

  const send = useCallback((evt: Record<string, unknown>) => {
    getSocket().emit('input', { ...evt, monitor: optsRef.current.monitor }, (r: any) => { if (r && r.ok === false) toast(r.error, 'error'); });
  }, [toast]);
  const key = (combo: string) => send({ type: 'key', combo });

  // ---- Flux d'écran ----
  const start = useCallback(async (o = optsRef.current) => {
    setError('');
    try {
      const r = await emitAck('screen:start', o);
      setOpts(r.options);
      setRunning(true);
    } catch (e: any) { setError(e.message); setRunning(false); }
  }, []);

  useEffect(() => {
    const s = getSocket();
    const onFrame = (f: Frame & { image: ArrayBuffer }) => {
      const blob = new Blob([f.image], { type: 'image/jpeg' });
      const url = URL.createObjectURL(blob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      setSrc(url);
      setFrame({ width: f.width, height: f.height, screenWidth: f.screenWidth, screenHeight: f.screenHeight, captureMs: f.captureMs, ts: f.ts });
      setError('');
      const c = counter.current;
      c.n += 1; c.bytes += blob.size;
      const dt = Date.now() - c.t;
      if (dt > 2000) {
        setStats({ fps: Math.round((c.n * 1000 / dt) * 10) / 10, kb: Math.round(c.bytes / c.n / 1024), latency: f.captureMs });
        counter.current = { n: 0, bytes: 0, t: Date.now() };
      }
    };
    const onErr = ({ message }: { message: string }) => setError(message);
    const onConnect = () => { if (running) start(); };
    s.on('screen:frame', onFrame);
    s.on('screen:error', onErr);
    s.on('connect', onConnect);
    return () => { s.off('screen:frame', onFrame); s.off('screen:error', onErr); s.off('connect', onConnect); };
  }, [running, start]);

  useEffect(() => {
    start();
    emitAck('screen:monitors').then((r) => setMonitors(r.monitors || [])).catch(() => {});
    const onVis = () => { if (document.hidden) getSocket().emit('screen:stop'); else start(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      getSocket().emit('screen:stop');
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []); // eslint-disable-line

  const updateOpts = (patch: Partial<typeof opts>) => {
    const next = { ...opts, ...patch };
    setOpts(next);
    getSocket().emit('screen:update', patch);
  };

  // ---- Coordonnées ----
  const norm = (clientX: number, clientY: number) => {
    const img = imgRef.current;
    if (!img) return null;
    const r = img.getBoundingClientRect();
    const x = (clientX - r.left) / r.width;
    const y = (clientY - r.top) / r.height;
    if (x < 0 || y < 0 || x > 1 || y > 1) return null;
    return { x, y };
  };

  // ---- Souris (ordinateur) en mode direct ----
  const lastMove = useRef(0);
  const mouseDown = useRef<{ x: number; y: number; dragging: boolean; button: string } | null>(null);
  const onMouseMove = (e: React.MouseEvent) => {
    if (mode !== 'direct' || 'ontouchstart' in window) return;
    const now = Date.now();
    if (now - lastMove.current < 33) return;
    lastMove.current = now;
    const p = norm(e.clientX, e.clientY);
    if (!p) return;
    const d = mouseDown.current;
    if (d && !d.dragging && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) { d.dragging = true; send({ type: 'button', button: d.button, action: 'down' }); }
    send({ type: 'move', ...p });
  };
  const onMouseDown = (e: React.MouseEvent) => {
    if (mode !== 'direct' || 'ontouchstart' in window) return;
    e.preventDefault();
    const p = norm(e.clientX, e.clientY);
    if (!p) return;
    send({ type: 'move', ...p });
    mouseDown.current = { x: e.clientX, y: e.clientY, dragging: false, button: e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left' };
  };
  const onMouseUp = (e: React.MouseEvent) => {
    if (mode !== 'direct' || 'ontouchstart' in window) return;
    const d = mouseDown.current;
    mouseDown.current = null;
    if (!d) return;
    if (d.dragging) send({ type: 'button', button: d.button, action: 'up' });
    else { const p = norm(e.clientX, e.clientY); if (p) send({ type: 'click', ...p, button: d.button, double: e.detail === 2 }); }
  };
  const onWheel = (e: React.WheelEvent) => {
    if ('ontouchstart' in window) return;
    send({ type: 'scroll', dy: Math.round(-e.deltaY), dx: Math.round(e.deltaX) });
  };

  // ---- Tactile (téléphone) ----
  const touch = useRef<{
    startX: number; startY: number; lastX: number; lastY: number; t: number; fingers: number; moved: boolean;
    longTimer?: number; dragging: boolean; lastTap: number; scrollAcc: number;
  }>({ startX: 0, startY: 0, lastX: 0, lastY: 0, t: 0, fingers: 0, moved: false, dragging: false, lastTap: 0, scrollAcc: 0 });

  const onTouchStart = (e: React.TouchEvent) => {
    const t = touch.current;
    const p = e.touches[0];
    clearTimeout(t.longTimer);
    t.fingers = Math.max(t.fingers, e.touches.length);
    if (e.touches.length > 1) return;
    Object.assign(t, { startX: p.clientX, startY: p.clientY, lastX: p.clientX, lastY: p.clientY, t: Date.now(), fingers: 1, moved: false, dragging: false, scrollAcc: 0 });
    // Appui long = clic droit (mode direct) / glisser-déposer (mode pavé)
    t.longTimer = window.setTimeout(() => {
      if (t.moved) return;
      try { navigator.vibrate?.(30); } catch { /* */ }
      if (mode === 'direct') {
        const q = norm(t.startX, t.startY);
        if (q) send({ type: 'click', ...q, button: 'right' });
        t.moved = true; // empêche le clic gauche au relâchement
      } else {
        t.dragging = true;
        send({ type: 'button', button: 'left', action: 'down' });
      }
    }, 550);
  };

  const onTouchMove = (e: React.TouchEvent) => {
    const t = touch.current;
    if (e.touches.length >= 2) {
      // Défilement à deux doigts
      const y = (e.touches[0].clientY + e.touches[1].clientY) / 2;
      if (!t.moved) { t.lastY = y; t.moved = true; clearTimeout(t.longTimer); return; }
      t.scrollAcc += (y - t.lastY) * 4;
      t.lastY = y;
      if (Math.abs(t.scrollAcc) >= 60) { send({ type: 'scroll', dy: Math.round(t.scrollAcc) }); t.scrollAcc = 0; }
      return;
    }
    const p = e.touches[0];
    const dist = Math.hypot(p.clientX - t.startX, p.clientY - t.startY);
    if (dist > 8) { t.moved = true; clearTimeout(t.longTimer); }
    const now = Date.now();
    if (now - lastMove.current < 25) return;
    lastMove.current = now;
    if (mode === 'pad') {
      const img = imgRef.current;
      const scale = img && frame ? (frame.screenWidth / img.getBoundingClientRect().width) * 1.2 : 2;
      const dx = (p.clientX - t.lastX) * scale;
      const dy = (p.clientY - t.lastY) * scale;
      t.lastX = p.clientX; t.lastY = p.clientY;
      if (Math.abs(dx) + Math.abs(dy) >= 1) send({ type: 'moveRel', dx, dy });
    } else if (t.moved) {
      const q = norm(p.clientX, p.clientY);
      if (!q) return;
      if (!t.dragging) {
        const s0 = norm(t.startX, t.startY);
        if (s0) send({ type: 'move', ...s0 });
        send({ type: 'button', button: 'left', action: 'down' });
        t.dragging = true;
      }
      send({ type: 'move', ...q });
    }
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    const t = touch.current;
    clearTimeout(t.longTimer);
    if (e.touches.length > 0) return;
    const fingers = t.fingers;
    t.fingers = 0;
    if (t.dragging) { send({ type: 'button', button: 'left', action: 'up' }); t.dragging = false; return; }
    if (t.moved || Date.now() - t.t > 500) return;
    if (fingers >= 2) { send(mode === 'direct' ? { type: 'click', button: 'right', ...(norm(t.startX, t.startY) || {}) } : { type: 'click', button: 'right' }); return; }
    const now = Date.now();
    const double = now - t.lastTap < 300;
    t.lastTap = now;
    if (mode === 'direct') {
      const q = norm(t.startX, t.startY);
      if (q) send({ type: 'click', ...q, button: 'left' });
    } else send({ type: 'click', button: 'left' });
    if (double) { /* Le second clic rapide forme naturellement un double-clic côté Windows */ }
  };

  const typeText = async () => {
    if (!text) return;
    try { await emitAck('input', { type: 'type', text }, 30000); setText(''); } catch (e: any) { toast(e.message, 'error'); }
  };

  const tool = async (name: string, args: Record<string, unknown> = {}, okMsg?: string) => {
    try { const r = await runTool(name, args); if (okMsg) toast(r?.path ? `${okMsg} : ${r.path}` : okMsg, 'ok'); } catch (e: any) { toast(e.message, 'error'); }
  };

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) { await wrapRef.current?.requestFullscreen(); setFullscreen(true); }
      else { await document.exitFullscreen(); setFullscreen(false); }
    } catch { setFullscreen(!fullscreen); }
  };

  return (
    <div ref={wrapRef} className="flex h-full flex-col bg-void">
      {/* Barre */}
      <div className="scroll-thin flex items-center gap-1.5 overflow-x-auto border-b border-line bg-abyss/80 px-2 py-2 sm:px-4">
        <div className="mr-1 flex shrink-0 rounded-xl border border-line p-0.5">
          <button onClick={() => setMode('pad')} className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs ${mode === 'pad' ? 'bg-volt text-white' : 'text-mute'}`}><Hand className="size-3.5" />Pavé</button>
          <button onClick={() => setMode('direct')} className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs ${mode === 'direct' ? 'bg-volt text-white' : 'text-mute'}`}><MousePointer2 className="size-3.5" />Direct</button>
        </div>
        <IconButton label="Clavier" active={showKeys} onClick={() => setShowKeys(!showKeys)}><Keyboard className="size-[18px]" /></IconButton>
        <IconButton label="Volume -" onClick={() => key('volumedown')}><Volume1 className="size-[18px]" /></IconButton>
        <IconButton label="Volume +" onClick={() => key('volumeup')}><Volume2 className="size-[18px]" /></IconButton>
        <IconButton label="Muet" onClick={() => key('volumemute')}><VolumeX className="size-[18px]" /></IconButton>
        <IconButton label="Lecture / pause" onClick={() => key('mediaplaypause')}><Play className="size-[18px]" /></IconButton>
        <IconButton label="Afficher le bureau" onClick={() => key('win+d')}><LayoutGrid className="size-[18px]" /></IconButton>
        <IconButton label="Changer de fenêtre" onClick={() => key('alt+tab')}><ArrowLeftRight className="size-[18px]" /></IconButton>
        <IconButton label="Capture d'écran" onClick={() => tool('take_screenshot', { monitor: opts.monitor }, 'Capture enregistrée')}><Camera className="size-[18px]" /></IconButton>
        <IconButton label="Verrouiller le PC" onClick={() => tool('lock_pc', {}, 'PC verrouillé')}><Lock className="size-[18px]" /></IconButton>
        <div className="flex-1" />
        <span className="hidden shrink-0 font-mono text-[11px] text-dim sm:inline">{running ? `${stats.fps} i/s · ${stats.kb} Ko · ${stats.latency} ms` : 'arrêté'}</span>
        <IconButton label="Plein écran" onClick={toggleFullscreen}>{fullscreen ? <Minimize2 className="size-[18px]" /> : <Maximize2 className="size-[18px]" />}</IconButton>
        <IconButton label="Réglages du flux" onClick={() => setShowSettings(true)}><Settings2 className="size-[18px]" /></IconButton>
      </div>

      {/* Écran */}
      <div className={`relative flex min-h-0 flex-1 items-center justify-center overflow-hidden p-1 sm:p-3 ${showKeys ? '' : 'pb-[calc(68px+env(safe-area-inset-bottom))] lg:pb-3'}`}
        onContextMenu={(e) => e.preventDefault()}>
        {src ? (
          <img
            ref={imgRef}
            src={src}
            alt="Écran du PC"
            draggable={false}
            onLoad={() => getSocket().emit('screen:ack')}
            onError={() => getSocket().emit('screen:ack')}
            onMouseMove={onMouseMove} onMouseDown={onMouseDown} onMouseUp={onMouseUp} onWheel={onWheel}
            onTouchStart={onTouchStart} onTouchMove={onTouchMove} onTouchEnd={onTouchEnd}
            className={`max-h-full max-w-full touch-none select-none rounded-lg border border-line object-contain shadow-[0_0_40px_rgba(29,107,255,.15)] ${mode === 'direct' ? 'cursor-crosshair' : 'cursor-default'}`}
          />
        ) : error ? (
          <div className="max-w-sm text-center">
            <MonitorX className="mx-auto size-10 text-danger" />
            <p className="mt-3 text-sm text-ink">Impossible d'afficher l'écran</p>
            <p className="mt-1 text-xs text-mute">{error}</p>
            <Button className="mt-4" icon={<RefreshCw className="size-4" />} onClick={() => start()}>Réessayer</Button>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-3 text-sm text-mute"><Spinner />Connexion à l'écran…</div>
        )}
        {src && error && <div className="absolute left-3 top-3 rounded-lg bg-danger/20 px-3 py-1.5 text-xs text-danger">{error}</div>}
        {src && mode === 'pad' && (
          <div className="pointer-events-none absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-abyss/80 px-3 py-1 text-[11px] text-dim">
            Glisser : déplacer · Toucher : clic · 2 doigts : clic droit / défiler · Appui long : glisser
          </div>
        )}
      </div>

      {/* Clavier virtuel */}
      {showKeys && (
        <div className="border-t border-line bg-abyss/95 px-2 pb-[calc(84px+env(safe-area-inset-bottom))] pt-2 lg:pb-3">
          <div className="mx-auto flex max-w-3xl gap-2">
            <input value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') typeText(); }}
              placeholder="Texte à taper sur le PC…" className="input flex-1" autoCapitalize="off" autoCorrect="off" />
            <IconButton label="Taper le texte" onClick={typeText}><Send className="size-[18px]" /></IconButton>
            <IconButton label="Copier (Ctrl+C)" onClick={() => key('ctrl+c')}><Copy className="size-[18px]" /></IconButton>
            <IconButton label="Coller (Ctrl+V)" onClick={() => key('ctrl+v')}><ClipboardPaste className="size-[18px]" /></IconButton>
            <IconButton label="Annuler (Ctrl+Z)" onClick={() => key('ctrl+z')}><Undo2 className="size-[18px]" /></IconButton>
          </div>
          <div className="scroll-thin mx-auto mt-2 flex max-w-3xl gap-1.5 overflow-x-auto pb-1">
            {SPECIAL_KEYS.map((k) => (
              <button key={k.combo} onClick={() => key(k.combo)} className="shrink-0 rounded-lg border border-line bg-panel px-3 py-2 font-mono text-xs text-ink active:bg-volt active:text-white">{k.label}</button>
            ))}
          </div>
        </div>
      )}

      <Modal open={showSettings} onClose={() => setShowSettings(false)} title="Réglages du flux">
        <div className="space-y-4">
          <Field label={`Qualité JPEG : ${opts.quality}`} hint="Plus bas = plus fluide sur un Wi-Fi faible">
            <input type="range" min={20} max={90} step={5} value={opts.quality} onChange={(e) => updateOpts({ quality: Number(e.target.value) })} className="w-full accent-[#1d6bff]" />
          </Field>
          <Field label={`Images par seconde max : ${opts.fps}`}>
            <input type="range" min={1} max={20} value={opts.fps} onChange={(e) => updateOpts({ fps: Number(e.target.value) })} className="w-full accent-[#1d6bff]" />
          </Field>
          <Field label="Résolution envoyée">
            <select className="input" value={opts.maxWidth} onChange={(e) => updateOpts({ maxWidth: Number(e.target.value) })}>
              {[800, 1024, 1280, 1600, 1920].map((w) => <option key={w} value={w}>{w} px de large</option>)}
            </select>
          </Field>
          {monitors.length > 1 && (
            <Field label="Écran">
              <select className="input" value={opts.monitor} onChange={(e) => updateOpts({ monitor: Number(e.target.value) })}>
                {monitors.map((m) => <option key={m.index} value={m.index}>Écran {m.index + 1} — {m.width}×{m.height}{m.primary ? ' (principal)' : ''}</option>)}
              </select>
            </Field>
          )}
          {frame && <p className="text-xs text-dim">Écran du PC : {frame.screenWidth}×{frame.screenHeight} · image reçue {frame.width}×{frame.height}</p>}
        </div>
      </Modal>
    </div>
  );
}
