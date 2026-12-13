import { useCallback, useEffect, useRef, useState } from 'react';
import { Eye, EyeOff, RefreshCw, ScanSearch, OctagonX, Play, Square, Trash2, ShieldCheck, Wand2, Radio, Camera, AppWindow, MonitorSmartphone, Loader2, CheckCircle2, XCircle, ShieldAlert, Clock } from 'lucide-react';
import { PageHeader, Card, Button, Badge, Toggle, Modal, Field, Spinner, Empty } from '../components/ui';
import { api, timeAgo } from '../services/api';
import { getSocket } from '../services/socket';
import { useApp } from '../hooks/useApp';

type Region = { x: number; y: number; w: number; h: number };
type VStatus = {
  enabled: boolean; mode: 'off' | 'once' | 'watch' | 'stream'; allowProviderUpload: boolean; busy: boolean;
  connection: { state: string; error: string | null }; region: (Region & { imageWidth: number; imageHeight: number }) | null;
  watch: { until: number; intervalSec: number } | null; settings?: VSettings;
};
type VSettings = { saveHistory: boolean; maskSensitive: boolean; sensitivePatterns: string; confirmActions: 'sensitive' | 'all'; maxSteps: number; quality: number; maxWidth: number; model: string };
type Element = { id: number; label: string; type: string; box: [number, number, number, number] };
type Analysis = {
  summary: string; answer: string | null; apps: string[]; windows: { title: string; app: string; focused: boolean }[]; dialogs: { title: string; text: string; buttons: string[] }[];
  errors: { message: string; explanation: string; suggestion: string }[]; texts: string[]; elements: Element[]; next_steps: string; model?: string;
};
type HistoryRow = { id: number; ts: number; kind: string; goal: string | null; summary: string; detail: any; model: string | null; origin: string | null };
type Step = { n: number; status: string; observation?: string; action?: string; message?: string };
type Monitor = { index: number; width: number; height: number; primary: boolean };
type Win = { hwnd: number; title: string; process: string; minimized: boolean };

const MODE_LABEL: Record<string, string> = { off: 'Aucun (au repos)', once: 'Capture ponctuelle', watch: 'Surveillance périodique', stream: 'Streaming' };
const KIND_LABEL: Record<string, string> = { analyze: 'Analyse', look: 'Regard', loop: 'Action', watch: 'Surveillance' };
const STEP_ICON: Record<string, React.ReactNode> = {
  acting: <Loader2 className="size-3.5 animate-spin text-cyan" />, done: <CheckCircle2 className="size-3.5 text-ok" />, blocked: <XCircle className="size-3.5 text-danger" />,
  rejected: <XCircle className="size-3.5 text-warn" />, awaiting_confirmation: <ShieldAlert className="size-3.5 text-warn" />, stale: <RefreshCw className="size-3.5 text-mute" />,
};

export default function Vision() {
  const { toast } = useApp();
  const [st, setSt] = useState<VStatus | null>(null);
  const [img, setImg] = useState<{ src: string; width: number; height: number; masked: number; ts: number } | null>(null);
  const [analysis, setAnalysis] = useState<Analysis | null>(null);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [wins, setWins] = useState<Win[]>([]);
  const [monitor, setMonitor] = useState(0);
  const [hwnd, setHwnd] = useState(0);
  const [question, setQuestion] = useState('');
  const [goal, setGoal] = useState('');
  const [steps, setSteps] = useState<Step[]>([]);
  const [outcome, setOutcome] = useState<{ ok: boolean; reason: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [consent, setConsent] = useState(false);
  const [agree, setAgree] = useState(false);
  const [upload, setUpload] = useState(false);
  const [showBoxes, setShowBoxes] = useState(true);
  const [minutes, setMinutes] = useState(10);
  const [interval, setIntervalSec] = useState(30);
  const urlRef = useRef<string | null>(null);

  const setFrame = useCallback((src: string, width: number, height: number, masked = 0) => {
    setImg({ src, width, height, masked, ts: Date.now() });
  }, []);
  const setBlobFrame = useCallback((buf: ArrayBuffer | Uint8Array, width: number, height: number, masked = 0) => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = URL.createObjectURL(new Blob([buf as BlobPart], { type: 'image/jpeg' }));
    setFrame(urlRef.current, width, height, masked);
  }, [setFrame]);

  const loadHistory = () => api<{ history: HistoryRow[] }>('/vision/history').then((r) => setHistory(r.history)).catch(() => {});
  const loadStatus = () => api<VStatus>('/vision/status').then(setSt).catch((e) => toast(e.message, 'error'));
  const loadTargets = () => {
    api<{ monitors: Monitor[] }>('/vision/monitors').then((r) => setMonitors(r.monitors)).catch(() => {});
    api<{ windows: Win[] }>('/vision/windows').then((r) => setWins(r.windows.filter((w) => !w.minimized))).catch(() => {});
  };

  useEffect(() => {
    loadStatus(); loadHistory(); loadTargets();
    const s = getSocket();
    s.emit('vision:subscribe');
    const on = {
      'vision:state': (v: VStatus) => setSt((o) => ({ ...(o || ({} as VStatus)), ...v, settings: o?.settings })),
      'vision:frame': (f: any) => setBlobFrame(f.image, f.region.w, f.region.h, f.masked),
      'screen:frame': (f: any) => { setBlobFrame(f.image, f.screenWidth, f.screenHeight); s.emit('screen:ack'); },
      'vision:analysis': (a: HistoryRow) => { setHistory((h) => [a, ...h].slice(0, 60)); if (a.detail && a.kind !== 'loop' && a.detail.summary) setAnalysis(a.detail); },
      'vision:step': (x: Step) => setSteps((l) => [...l.filter((y) => !(y.n === x.n && y.status === 'awaiting_confirmation' && x.status !== y.status)), x].slice(-40)),
      'vision:done': (r: { ok: boolean; reason: string }) => { setOutcome({ ok: r.ok, reason: r.reason }); setBusy(null); loadStatus(); },
      'vision:error': (e: { message: string }) => toast(e.message, 'error'),
      'vision:stopped': () => { setBusy(null); setSteps([]); toast('Arrêt d\'urgence : vision désactivée, toute action interrompue', 'info'); },
      'screen:stopped': () => {},
    };
    for (const [k, fn] of Object.entries(on)) s.on(k, fn as any);
    return () => {
      for (const [k, fn] of Object.entries(on)) s.off(k, fn as any);
      s.emit('vision:unsubscribe'); s.emit('screen:stop');
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []); // eslint-disable-line

  const run = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    try { await fn(); } catch (e: any) { toast(e.message, 'error'); }
    setBusy((b) => (b === key ? null : b));
  };
  const target = () => ({ monitor, ...(hwnd ? { hwnd } : {}) });

  const refresh = () => run('capture', async () => {
    const r = await api<any>('/vision/capture', { method: 'POST', body: target() });
    setFrame(`data:image/jpeg;base64,${r.image}`, r.region.w, r.region.h, r.masked);
    loadStatus();
  });
  const analyze = () => run('analyze', async () => {
    const r = await api<any>('/vision/analyze', { method: 'POST', body: { ...target(), ...(question.trim() ? { question: question.trim() } : {}) } });
    setFrame(`data:image/jpeg;base64,${r.frame.image}`, r.frame.region.w, r.frame.region.h, r.frame.masked);
    setAnalysis(r.analysis);
  });
  const doGoal = () => run('do', async () => {
    setSteps([]); setOutcome(null);
    await api('/vision/do', { method: 'POST', body: { ...target(), goal: goal.trim() } });
    setBusy('do'); // reste actif jusqu'à vision:done
  });
  const enable = () => run('enable', async () => {
    await api('/vision/enable', { method: 'POST', body: { allowProviderUpload: upload, confirmed: true } });
    setConsent(false); setAgree(false); await loadStatus(); toast('Vision activée', 'ok');
  });
  const disable = () => run('disable', async () => { await api('/vision/disable', { method: 'POST' }); setImg(null); setAnalysis(null); await loadStatus(); toast('Vision désactivée', 'ok'); });
  const emergency = async () => {
    getSocket().emit('screen:stop');
    try { await api('/vision/stop', { method: 'POST' }); } catch (e: any) { toast(e.message, 'error'); }
    setBusy(null); loadStatus();
  };
  const startWatch = () => run('watch', async () => { await api('/vision/watch', { method: 'POST', body: { ...target(), minutes, intervalSec: interval } }); await loadStatus(); });
  const stopWatch = () => run('watch', async () => { await api('/vision/watch', { method: 'DELETE' }); await loadStatus(); });
  const startStream = () => {
    getSocket().emit('screen:start', { vision: true, monitor }, (r: any) => { if (r?.ok === false) toast(r.error, 'error'); else loadStatus(); });
  };
  const stopStream = () => { getSocket().emit('screen:stop'); setTimeout(loadStatus, 300); };
  const saveSettings = async (patch: Partial<VSettings>) => {
    try { const r = await api<{ vision: VSettings }>('/settings/vision', { method: 'PUT', body: patch }); setSt((o) => (o ? { ...o, settings: r.vision } : o)); toast('Enregistré', 'ok'); }
    catch (e: any) { toast(e.message, 'error'); }
  };
  const clearHistory = () => run('clear', async () => { await api('/vision/history', { method: 'DELETE' }); setHistory([]); });

  if (!st) return <div className="flex justify-center py-16"><Spinner /></div>;
  const on = st.enabled;
  const conn = st.connection.state;
  const cfg = st.settings;

  return (
    <div className="mx-auto max-w-6xl p-4 pb-[calc(88px+env(safe-area-inset-bottom))] sm:p-6">
      <PageHeader title="DEKU VISION" subtitle="Jarvis voit, comprend et agit sur l'écran de votre PC — uniquement avec votre autorisation"
        actions={<>
          <Button variant="danger" icon={<OctagonX className="size-4" />} onClick={emergency} className="font-semibold">ARRÊT D'URGENCE</Button>
          {on ? <Button variant="outline" icon={<EyeOff className="size-4" />} loading={busy === 'disable'} onClick={disable}>Désactiver la vision</Button>
            : <Button icon={<Eye className="size-4" />} onClick={() => setConsent(true)}>Activer la vision</Button>}
        </>} />

      <div className="mb-4 flex flex-wrap gap-2 text-xs">
        <Badge tone={on ? 'ok' : 'mute'}>{on ? 'Vision activée' : 'Vision désactivée'}</Badge>
        <Badge tone={conn === 'ok' ? 'ok' : conn === 'error' ? 'danger' : 'mute'}>{conn === 'ok' ? 'Agent Windows connecté' : conn === 'error' ? `Agent Windows : ${st.connection.error?.slice(0, 80)}` : 'Agent Windows : non sollicité'}</Badge>
        <Badge tone="cyan">Mode : {MODE_LABEL[st.mode]}</Badge>
        <Badge tone="mute">Résolution : {st.region ? `${st.region.w}×${st.region.h}` : '—'}</Badge>
        {on && <Badge tone={st.allowProviderUpload ? 'volt' : 'warn'}>{st.allowProviderUpload ? 'Analyse par Google Gemini autorisée' : 'Aucun envoi à Gemini'}</Badge>}
        {st.watch && <Badge tone="warn"><Clock className="mr-1 inline size-3" />Surveillance jusqu'à {new Date(st.watch.until).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</Badge>}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)]">
        <div className="space-y-4">
          <Card title="Aperçu de l'écran Windows" action={
            <div className="flex flex-wrap items-center gap-2">
              <select className="input !py-1.5 !text-xs" value={monitor} onChange={(e) => { setMonitor(Number(e.target.value)); setHwnd(0); }} aria-label="Écran">
                {(monitors.length ? monitors : [{ index: 0, width: 0, height: 0, primary: true }]).map((m) => <option key={m.index} value={m.index}>{m.primary ? 'Écran principal' : `Écran ${m.index + 1}`}{m.width ? ` (${m.width}×${m.height})` : ''}</option>)}
              </select>
              <select className="input !py-1.5 !text-xs max-w-44" value={hwnd} onChange={(e) => setHwnd(Number(e.target.value))} onFocus={loadTargets} aria-label="Fenêtre">
                <option value={0}>Tout l'écran</option>
                {wins.map((w) => <option key={w.hwnd} value={w.hwnd}>{w.title.slice(0, 40)}</option>)}
              </select>
            </div>}>
            <div className="relative overflow-hidden rounded-xl border border-line bg-black/60">
              {img ? (
                <div className="relative">
                  <img src={img.src} alt="Aperçu de l'écran" className="block w-full" />
                  {showBoxes && analysis?.elements.map((e) => (
                    <div key={e.id} title={`${e.label} (${e.type})`} className="pointer-events-auto absolute rounded-sm border border-cyan/80 bg-cyan/10 hover:bg-cyan/25"
                      style={{ top: `${e.box[0] / 10}%`, left: `${e.box[1] / 10}%`, height: `${(e.box[2] - e.box[0]) / 10}%`, width: `${(e.box[3] - e.box[1]) / 10}%` }} />
                  ))}
                </div>
              ) : (
                <div className="flex aspect-video items-center justify-center p-6 text-center text-sm text-mute">
                  {on ? 'Appuyez sur « Actualiser » pour capturer l\'écran.' : 'La vision est désactivée : aucune capture n\'est possible.'}
                </div>
              )}
              {img && img.masked > 0 && <div className="absolute left-2 top-2 rounded-md bg-black/70 px-2 py-1 text-[11px] text-warn"><ShieldCheck className="mr-1 inline size-3" />{img.masked} zone(s) sensible(s) masquée(s)</div>}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="outline" icon={<RefreshCw className="size-4" />} disabled={!on} loading={busy === 'capture'} onClick={refresh}>Actualiser</Button>
              <Button icon={<ScanSearch className="size-4" />} disabled={!on || !st.allowProviderUpload} loading={busy === 'analyze'} onClick={analyze}>Analyser</Button>
              <label className="ml-auto flex items-center gap-2 text-xs text-mute"><input type="checkbox" checked={showBoxes} onChange={(e) => setShowBoxes(e.target.checked)} /> Éléments repérés</label>
            </div>
            <div className="mt-3"><input className="input" placeholder="Question sur l'écran (facultatif) : « Pourquoi cette erreur ? »" value={question} maxLength={500} disabled={!on} onChange={(e) => setQuestion(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && on && st.allowProviderUpload && analyze()} /></div>
          </Card>

          <Card title="Demander à Jarvis d'agir" action={<Badge tone="mute">observe → agit → vérifie</Badge>}>
            <div className="flex gap-2">
              <input className="input" placeholder="Ex. « Clique sur le bouton Continuer »" maxLength={500} value={goal} disabled={!on || !st.allowProviderUpload} onChange={(e) => setGoal(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && goal.trim() && doGoal()} />
              <Button icon={<Wand2 className="size-4" />} disabled={!on || !st.allowProviderUpload || !goal.trim() || busy === 'do'} loading={busy === 'do'} onClick={doGoal}>Exécuter</Button>
            </div>
            <p className="mt-2 text-xs text-dim">Chaque action sensible (supprimer, payer, envoyer, fermer…) demande votre confirmation. L'écran est revérifié avant chaque clic.</p>
            {(steps.length > 0 || outcome) && (
              <ol className="mt-3 space-y-1.5 text-sm">
                {steps.map((s, i) => (
                  <li key={`${s.n}-${s.status}-${i}`} className="flex items-start gap-2">
                    <span className="mt-0.5">{STEP_ICON[s.status] || <Eye className="size-3.5 text-mute" />}</span>
                    <span className="min-w-0 text-ink/90"><span className="text-dim">{s.n}.</span> {s.action || s.message || s.observation}{s.action && s.observation ? <span className="text-dim"> — {s.observation}</span> : null}</span>
                  </li>
                ))}
                {outcome && <li className={`rounded-lg border px-3 py-2 text-sm ${outcome.ok ? 'border-ok/40 text-ok' : 'border-warn/40 text-warn'}`}>{outcome.ok ? 'Terminé : ' : 'Arrêté : '}{outcome.reason}</li>}
              </ol>
            )}
          </Card>

          {analysis && (
            <Card title="Analyse" action={analysis.model ? <Badge tone="mute">{analysis.model}</Badge> : undefined}>
              <div className="space-y-3 text-sm">
                {analysis.answer && <p className="rounded-lg border border-cyan/30 bg-cyan/5 p-3 text-ink">{analysis.answer}</p>}
                <p className="text-ink/90">{analysis.summary}</p>
                {analysis.errors.length > 0 && <div className="space-y-2">{analysis.errors.map((e, i) => <div key={i} className="rounded-lg border border-danger/40 bg-danger/10 p-3"><div className="font-medium text-danger">{e.message}</div>{e.explanation && <div className="mt-1 text-ink/80">{e.explanation}</div>}{e.suggestion && <div className="mt-1 text-cyan">→ {e.suggestion}</div>}</div>)}</div>}
                {analysis.dialogs.length > 0 && <div><div className="mb-1 text-xs uppercase tracking-wider text-dim">Dialogues</div>{analysis.dialogs.map((d, i) => <div key={i} className="mb-1 rounded-lg border border-line p-2"><b>{d.title}</b> {d.text}{d.buttons.length > 0 && <div className="mt-1 flex flex-wrap gap-1">{d.buttons.map((b) => <Badge key={b} tone="cyan">{b}</Badge>)}</div>}</div>)}</div>}
                {analysis.apps.length > 0 && <div><div className="mb-1 text-xs uppercase tracking-wider text-dim">Applications visibles</div><div className="flex flex-wrap gap-1">{analysis.apps.map((a) => <Badge key={a} tone="mute"><AppWindow className="mr-1 inline size-3" />{a}</Badge>)}</div></div>}
                {analysis.elements.length > 0 && <div><div className="mb-1 text-xs uppercase tracking-wider text-dim">Éléments interactifs ({analysis.elements.length})</div><div className="flex flex-wrap gap-1">{analysis.elements.slice(0, 30).map((e) => <Badge key={e.id} tone="volt">{e.label || e.type}</Badge>)}</div></div>}
                {analysis.texts.length > 0 && <details><summary className="cursor-pointer text-xs text-mute">Textes lus ({analysis.texts.length})</summary><ul className="mt-1 list-disc pl-5 text-ink/80">{analysis.texts.map((t, i) => <li key={i}>{t}</li>)}</ul></details>}
                {analysis.next_steps && <p className="text-mute"><b className="text-ink/80">Ensuite :</b> {analysis.next_steps}</p>}
              </div>
            </Card>
          )}
        </div>

        <div className="space-y-4">
          <Card title="Mode de capture">
            <div className="space-y-3 text-sm">
              <div className="rounded-xl border border-line p-3">
                <div className="font-medium text-ink">Capture ponctuelle</div>
                <p className="text-xs text-dim">Une capture à chaque clic sur Actualiser / Analyser ou à chaque demande à Jarvis.</p>
              </div>
              <div className="rounded-xl border border-line p-3">
                <div className="flex items-center justify-between"><div className="font-medium text-ink">Surveillance périodique</div>{st.watch ? <Button variant="danger" className="!py-1.5 !text-xs" icon={<Square className="size-3.5" />} loading={busy === 'watch'} onClick={stopWatch}>Arrêter</Button> : <Button variant="outline" className="!py-1.5 !text-xs" icon={<Play className="size-3.5" />} disabled={!on} loading={busy === 'watch'} onClick={startWatch}>Démarrer</Button>}</div>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <Field label="Durée (min)"><input className="input" type="number" min={1} max={120} value={minutes} onChange={(e) => setMinutes(Math.max(1, Math.min(120, Number(e.target.value) || 10)))} /></Field>
                  <Field label="Toutes les (s)"><input className="input" type="number" min={10} max={600} value={interval} onChange={(e) => setIntervalSec(Math.max(10, Math.min(600, Number(e.target.value) || 30)))} /></Field>
                </div>
                <p className="mt-1 text-xs text-dim">Durée limitée ; Jarvis n'analyse que lorsque l'écran change.</p>
              </div>
              <div className="rounded-xl border border-line p-3">
                <div className="flex items-center justify-between"><div className="font-medium text-ink">Streaming (contrôle distant)</div>{st.mode === 'stream' ? <Button variant="danger" className="!py-1.5 !text-xs" icon={<Square className="size-3.5" />} onClick={stopStream}>Arrêter</Button> : <Button variant="outline" className="!py-1.5 !text-xs" icon={<Radio className="size-3.5" />} disabled={!on} onClick={startStream}>Démarrer</Button>}</div>
                <p className="mt-1 text-xs text-dim">Flux en direct dans l'aperçu. Pour piloter à la souris, utilisez la page Contrôle PC.</p>
              </div>
            </div>
          </Card>

          <Card title="Historique des analyses" action={history.length > 0 && <Button variant="ghost" className="!px-2 !py-1 !text-xs" icon={<Trash2 className="size-3.5" />} onClick={clearHistory}>Effacer</Button>}>
            {!history.length ? <Empty icon={<Camera className="size-6" />} title="Aucune analyse">Seul le texte des analyses est conservé, jamais les images.</Empty> : (
              <ul className="scroll-thin max-h-96 space-y-2 overflow-y-auto pr-1">
                {history.map((h) => (
                  <li key={h.id} className="cursor-pointer rounded-lg border border-line p-2 text-sm hover:border-line-2" onClick={() => h.detail?.summary && setAnalysis(h.detail)}>
                    <div className="mb-0.5 flex items-center gap-2 text-[11px] text-dim"><Badge tone="mute">{KIND_LABEL[h.kind] || h.kind}</Badge><span>{timeAgo(h.ts)}</span>{h.model && <span className="truncate">{h.model}</span>}</div>
                    {h.goal && <div className="text-xs text-cyan">« {h.goal} »</div>}
                    <div className="line-clamp-2 text-ink/90">{h.summary}</div>
                  </li>
                ))}
              </ul>
            )}
          </Card>

          {cfg && (
            <Card title="Confidentialité et sécurité" action={<MonitorSmartphone className="size-4 text-dim" />}>
              <div className="space-y-3">
                <Toggle label="Masquer les fenêtres sensibles" hint="Gestionnaires de mots de passe, banque… noircis avant tout affichage ou envoi" checked={cfg.maskSensitive} onChange={(v) => saveSettings({ maskSensitive: v })} />
                <Field label="Titres de fenêtres à masquer" hint="Séparés par des virgules"><input className="input" maxLength={500} defaultValue={cfg.sensitivePatterns} onBlur={(e) => e.target.value !== cfg.sensitivePatterns && saveSettings({ sensitivePatterns: e.target.value })} /></Field>
                <Toggle label="Conserver le texte des analyses" hint="Jamais les images. Désactivé : l'historique reste vide." checked={cfg.saveHistory} onChange={(v) => saveSettings({ saveHistory: v })} />
                <Field label="Confirmation des actions visuelles">
                  <select className="input" value={cfg.confirmActions} onChange={(e) => saveSettings({ confirmActions: e.target.value as any })}>
                    <option value="sensitive">Seulement les actions sensibles</option>
                    <option value="all">Chaque action</option>
                  </select>
                </Field>
                <Field label="Actions maximum par demande"><input className="input" type="number" min={1} max={30} defaultValue={cfg.maxSteps} onBlur={(e) => saveSettings({ maxSteps: Math.max(1, Math.min(30, Number(e.target.value) || 10)) })} /></Field>
                <p className="text-xs text-dim">Modèle d'analyse : {cfg.model || 'modèle Gemini choisi dans Paramètres → IA'}. Dites « Jarvis, utilise Gemini Pro pour la vision » pour le changer.</p>
              </div>
            </Card>
          )}
        </div>
      </div>

      <Modal open={consent} onClose={() => setConsent(false)} title="Autoriser DEKU VISION"
        footer={<><Button variant="ghost" onClick={() => setConsent(false)}>Annuler</Button><Button disabled={!agree} loading={busy === 'enable'} onClick={enable}>Activer la vision</Button></>}>
        <div className="space-y-3 text-sm text-ink/90">
          <p>Jarvis pourra capturer l'écran de ce PC <b>à votre demande</b> (ou pendant une surveillance que vous démarrez) jusqu'à ce que vous désactiviez la vision, utilisiez l'arrêt d'urgence ou redémarriez DEKU JARVIS.</p>
          <ul className="list-disc space-y-1 pl-5 text-mute">
            <li>Les captures ne sont <b>jamais enregistrées</b> : seul le texte des analyses est conservé (désactivable).</li>
            <li>Les fenêtres sensibles (mots de passe, banque) sont masquées.</li>
            <li>Les actions sensibles demandent votre confirmation ; un bouton d'arrêt d'urgence est toujours disponible.</li>
          </ul>
          <label className="flex items-start gap-2 rounded-lg border border-line p-3"><input type="checkbox" className="mt-1" checked={agree} onChange={(e) => setAgree(e.target.checked)} /><span>J'autorise Jarvis à regarder l'écran de mon PC.</span></label>
          <label className="flex items-start gap-2 rounded-lg border border-line p-3"><input type="checkbox" className="mt-1" checked={upload} onChange={(e) => setUpload(e.target.checked)} /><span>J'autorise l'envoi des captures <b>à Google Gemini</b> pour les analyser (nécessaire pour comprendre l'écran et agir). Sans cela, seul l'aperçu local fonctionne.</span></label>
        </div>
      </Modal>
    </div>
  );
}
