import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { Mic, MicOff, Send, Square, Volume2, VolumeX, Plus, History, Trash2, ImagePlus, X, Wrench, CheckCircle2, XCircle, ShieldAlert, Loader2, Ban, Radio, Pin, CalendarDays } from 'lucide-react';
import { Reactor } from '../components/Reactor';
import { Markdown } from '../components/Markdown';
import { IconButton, Modal, Spinner } from '../components/ui';
import { api, timeAgo } from '../services/api';
import { getSocket, emitAck } from '../services/socket';
import { listen, speak, stopSpeaking, voiceSupport, WebSpeechWakeWord, type Listener } from '../services/voice';
import { useApp } from '../hooks/useApp';

type Img = { mime: string; base64: string };
type Item =
  | { kind: 'user'; key: string; text: string; images?: Img[]; from?: string }
  | { kind: 'assistant'; key: string; turnId?: string; text: string; streaming?: boolean; provider?: string; model?: string }
  | { kind: 'tool'; key: string; callId: string; name: string; args: any; status: string; result?: any; image?: Img; summary?: string };

type Conv = { id: string; title: string; updated_at: number; pinned: number; message_count: number; last_message?: string };

const TOOL_LABEL: Record<string, string> = {
  get_system_status: 'État du système', get_network_status: 'Réseau', power_action: 'Alimentation', lock_pc: 'Verrouillage', media_control: 'Son / média',
  list_installed_apps: 'Applications installées', list_running_apps: 'Applications ouvertes', open_app: 'Ouverture d\'application', close_app: 'Fermeture d\'application',
  is_app_running: 'Vérification d\'application', launch_app_with_args: 'Lancement de programme', list_directory: 'Lecture du dossier', search_files: 'Recherche de fichiers',
  read_text_file: 'Lecture de fichier', create_folder: 'Création de dossier', create_file: 'Création de fichier', copy_item: 'Copie', move_item: 'Déplacement',
  rename_item: 'Renommage', delete_item: 'Suppression', open_file: 'Ouverture de fichier', run_script: 'Script', run_powershell: 'PowerShell', open_url: 'Navigateur',
  web_search: 'Recherche web', read_web_page: 'Lecture de page web', take_screenshot: 'Capture d\'écran', type_text: 'Saisie clavier', press_keys: 'Raccourci clavier',
  remember: 'Mémorisation', recall: 'Mémoire', forget: 'Oubli', open_project: 'Projet', save_project: 'Enregistrement de projet', run_automation: 'Automatisation', create_automation: 'Nouvelle automatisation',
};

function historyToItems(msgs: any[]): Item[] {
  const items: Item[] = [];
  const results = new Map<string, any>();
  for (const m of msgs) if (m.role === 'tool') results.set(m.tool_call_id, m);
  for (const m of msgs) {
    if (m.role === 'user' && !m.auto) items.push({ kind: 'user', key: `u${m.id}`, text: m.content || '', images: m.images, from: m.from });
    if (m.role === 'assistant') {
      for (const c of m.tool_calls || []) {
        const r = results.get(c.id);
        let parsed: any = null;
        try { parsed = r ? JSON.parse(r.content) : null; } catch { parsed = r?.content; }
        items.push({ kind: 'tool', key: `t${c.id}`, callId: c.id, name: c.name, args: c.arguments, status: !r ? 'error' : parsed?.rejected ? 'rejected' : parsed?.ok === false ? 'error' : 'done', result: parsed, image: r?.image });
      }
      if (m.content) items.push({ kind: 'assistant', key: `a${m.id}`, text: m.content, provider: m.provider, model: m.model });
    }
  }
  return items;
}

function ToolCard({ it }: { it: Extract<Item, { kind: 'tool' }> }) {
  const [open, setOpen] = useState(false);
  const icon = {
    started: <Loader2 className="size-4 animate-spin text-cyan" />, running: <Loader2 className="size-4 animate-spin text-cyan" />,
    awaiting_confirmation: <ShieldAlert className="size-4 text-warn" />, done: <CheckCircle2 className="size-4 text-ok" />,
    error: <XCircle className="size-4 text-danger" />, rejected: <Ban className="size-4 text-mute" />,
  }[it.status] || <Wrench className="size-4 text-mute" />;
  const statusText = { started: 'en cours', running: 'exécution', awaiting_confirmation: 'attend votre confirmation', done: 'terminé', error: 'échec', rejected: 'annulé' }[it.status] || it.status;
  return (
    <div className="ml-10 max-w-[85%]">
      <button onClick={() => setOpen(!open)} className={`flex w-full items-center gap-2 rounded-xl border px-3 py-2 text-left text-xs transition-colors ${it.status === 'awaiting_confirmation' ? 'border-warn/50 bg-warn/5' : 'border-line bg-abyss/70 hover:border-line-2'}`}>
        {icon}
        <span className="font-display text-[13px] text-ink">{TOOL_LABEL[it.name] || it.name}</span>
        <span className="text-mute">· {statusText}</span>
        {it.summary && it.status === 'awaiting_confirmation' && <span className="truncate text-warn">— {it.summary}</span>}
      </button>
      {it.image && <img src={`data:${it.image.mime};base64,${it.image.base64}`} alt="Capture d'écran" className="mt-2 max-h-64 rounded-xl border border-line" />}
      {open && (
        <pre className="scroll-thin mt-1.5 max-h-60 overflow-auto rounded-xl border border-line bg-[#030810] p-3 font-mono text-[11px] text-mute">
          {JSON.stringify({ paramètres: it.args, résultat: it.result }, null, 2)}
        </pre>
      )}
    </div>
  );
}

export default function Assistant() {
  const { device, toast, confirm } = useApp();
  const [items, setItems] = useState<Item[]>([]);
  const [convId, setConvId] = useState<string | null>(() => { try { return localStorage.getItem('jarvis.conv'); } catch { return null; } });
  const [convs, setConvs] = useState<Conv[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [showToday, setShowToday] = useState(false);
  const [today, setToday] = useState<{ id: number; role: string; content: string; voice: boolean; conversation: string; created_at: number }[] | null>(null);
  const [groqReady, setGroqReady] = useState(false);
  const viaVoice = useRef(false);
  const groqRef = useRef(false);
  groqRef.current = groqReady;
  const [text, setText] = useState('');
  const [images, setImages] = useState<Img[]>([]);
  const [busy, setBusy] = useState(false);
  const [thinking, setThinking] = useState(false);
  const [listening, setListening] = useState(false);
  const [partial, setPartial] = useState('');
  const [speaking, setSpeaking] = useState(false);
  const [voice, setVoice] = useState<any>(null);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [handsFree, setHandsFree] = useState(false);
  const [providerInfo, setProviderInfo] = useState('');
  const [loadingConv, setLoadingConv] = useState(false);
  const listener = useRef<Listener | null>(null);
  const mine = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const convRef = useRef(convId);
  const handsFreeRef = useRef(handsFree);
  const wake = useRef<WebSpeechWakeWord | null>(null);
  convRef.current = convId;
  handsFreeRef.current = handsFree;

  useEffect(() => {
    api('/settings').then((r) => { setVoice(r.settings.voice); setAutoSpeak(r.settings.voice.autoSpeak); }).catch(() => {});
    api<{ providers: { id: string; hasKey: boolean }[] }>('/ai').then((r) => setGroqReady(Boolean(r.providers.find((p) => p.id === 'groq')?.hasKey))).catch(() => {});
    loadConvs();
    return () => { listener.current?.cancel(); stopSpeaking(); wake.current?.stop(); };
  }, []);

  const loadConvs = () => api<{ conversations: Conv[] }>('/conversations').then((r) => setConvs(r.conversations)).catch(() => {});

  const openConv = useCallback(async (id: string | null) => {
    setConvId(id);
    try { if (id) localStorage.setItem('jarvis.conv', id); else localStorage.removeItem('jarvis.conv'); } catch { /* ignore */ }
    setShowHistory(false);
    if (!id) { setItems([]); return; }
    setLoadingConv(true);
    try {
      const r = await api<{ messages: any[] }>(`/conversations/${id}/messages`);
      setItems(historyToItems(r.messages));
    } catch { setItems([]); setConvId(null); }
    setLoadingConv(false);
  }, []);

  useEffect(() => { if (convId) openConv(convId); }, []); // eslint-disable-line

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [items, thinking, partial]);

  // ---- Événements temps réel ----
  useEffect(() => {
    const s = getSocket();
    const mineConv = (cid: string) => cid === convRef.current;
    const h = {
      'chat:conversation': (c: Conv) => { if (mine.current) { setConvId(c.id); convRef.current = c.id; try { localStorage.setItem('jarvis.conv', c.id); } catch { /* */ } } loadConvs(); },
      'chat:user': ({ conversationId, message }: any) => {
        if (!mineConv(conversationId)) return;
        setItems((x) => [...x, { kind: 'user', key: `u${message.id}`, text: message.content, images: message.images, from: message.from }]);
        setBusy(true);
      },
      'chat:thinking': ({ conversationId }: any) => { if (mineConv(conversationId)) { setThinking(true); setBusy(true); } },
      'chat:provider': ({ conversationId, provider, model }: any) => { if (mineConv(conversationId)) setProviderInfo(`${provider} · ${model}`); },
      'chat:delta': ({ conversationId, turnId, text: t }: any) => {
        if (!mineConv(conversationId)) return;
        setThinking(false);
        setItems((x) => {
          const i = x.findIndex((it) => it.kind === 'assistant' && it.turnId === turnId);
          if (i === -1) return [...x, { kind: 'assistant', key: turnId, turnId, text: t, streaming: true }];
          const copy = x.slice();
          const it = copy[i] as Extract<Item, { kind: 'assistant' }>;
          copy[i] = { ...it, text: it.text + t };
          return copy;
        });
      },
      'chat:assistant': ({ conversationId, turnId, message }: any) => {
        if (!mineConv(conversationId)) return;
        setThinking(false);
        setItems((x) => {
          const i = x.findIndex((it) => it.kind === 'assistant' && it.turnId === turnId);
          if (i === -1) return message.content ? [...x, { kind: 'assistant', key: turnId, turnId, text: message.content, provider: message.provider, model: message.model }] : x;
          const copy = x.slice();
          copy[i] = { ...(copy[i] as any), text: message.content, streaming: false, provider: message.provider, model: message.model };
          return copy;
        });
      },
      'chat:tool': (e: any) => {
        if (!mineConv(e.conversationId)) return;
        setThinking(false);
        setItems((x) => {
          const i = x.findIndex((it) => it.kind === 'tool' && it.callId === e.callId);
          if (i === -1) return [...x, { kind: 'tool', key: `t${e.callId}`, callId: e.callId, name: e.name, args: e.args, status: e.status, summary: e.summary }];
          const copy = x.slice();
          copy[i] = { ...(copy[i] as any), status: e.status, ...(e.summary ? { summary: e.summary } : {}), ...(e.result !== undefined ? { result: e.result } : {}), ...(e.image ? { image: e.image } : {}) };
          return copy;
        });
      },
      'chat:done': ({ conversationId, text: t }: any) => {
        if (!mineConv(conversationId)) return;
        setBusy(false); setThinking(false);
        loadConvs();
        if (mine.current && t) {
          mine.current = false;
          const spoken = autoSpeakRef.current || viaVoice.current;
          viaVoice.current = false;
          if (spoken) {
            setSpeaking(true);
            speak(t, { lang: voiceRef.current?.lang || 'fr-FR', voiceName: voiceRef.current?.voiceName, rate: voiceRef.current?.rate, pitch: voiceRef.current?.pitch, onEnd: () => { setSpeaking(false); if (handsFreeRef.current) startListening(); } });
          } else if (handsFreeRef.current) startListening();
        }
      },
      'chat:error': ({ conversationId, message, aborted }: any) => {
        if (!mineConv(conversationId) && conversationId) return;
        setBusy(false); setThinking(false); mine.current = false;
        setItems((x) => x.map((it) => (it.kind === 'assistant' && it.streaming ? { ...it, streaming: false } : it)));
        if (!aborted) toast(message, 'error');
      },
    };
    for (const [k, fn] of Object.entries(h)) s.on(k, fn as any);
    return () => { for (const [k, fn] of Object.entries(h)) s.off(k, fn as any); };
  }, [toast]); // eslint-disable-line

  const autoSpeakRef = useRef(autoSpeak);
  autoSpeakRef.current = autoSpeak;
  const voiceRef = useRef(voice);
  voiceRef.current = voice;

  const send = async (override?: string, voiceCmd = false) => {
    const t = (override ?? text).trim();
    if ((!t && !images.length) || busy) return;
    stopSpeaking(); setSpeaking(false);
    mine.current = true;
    viaVoice.current = voiceCmd;
    setText('');
    const imgs = images;
    setImages([]);
    setBusy(true);
    try {
      let cid = convRef.current;
      if (voiceCmd) {
        // Les commandes vocales vont dans le « Journal vocal » du jour (texte + réponse parlée)
        const { conversation } = await api<{ conversation: Conv }>('/conversations/daily');
        if (conversation.id !== cid) { await openConv(conversation.id); cid = conversation.id; mine.current = true; }
      }
      await emitAck('chat:send', { conversationId: cid, text: t || 'Analyse cette image.', images: imgs, ...(voiceCmd ? { voice: true } : {}) });
    } catch (e: any) {
      setBusy(false); mine.current = false; viaVoice.current = false;
      toast(e.message, 'error');
    }
  };

  const stop = () => {
    emitAck('chat:stop', { conversationId: convRef.current }).catch(() => {});
    stopSpeaking(); setSpeaking(false);
  };

  function startListening() {
    if (listener.current) return;
    stopSpeaking(); setSpeaking(false);
    wake.current?.pause();
    setPartial('');
    setListening(true);
    listener.current = listen({
      // Whisper (Groq) par défaut ; repli sur la reconnaissance du navigateur si aucune clé Groq n'est configurée
      engine: voiceRef.current?.sttEngine !== 'browser' && groqRef.current ? 'groq' : 'browser',
      lang: voiceRef.current?.lang || 'fr-FR',
      onPartial: setPartial,
      onResult: (r) => send(r, true),
      onError: (m) => toast(m, 'error'),
      onEnd: () => { listener.current = null; setListening(false); setPartial(''); },
    });
  }

  const toggleMic = () => {
    if (listening) listener.current?.stop();
    else startListening();
  };

  // Mot d'activation (expérimental)
  useEffect(() => {
    if (!voice?.wakeWordEnabled || !voiceSupport.browserStt || !window.isSecureContext) return;
    wake.current = new WebSpeechWakeWord(voice.wakeWord || 'hey jarvis', voice.lang || 'fr-FR', (rest) => {
      try { navigator.vibrate?.(40); } catch { /* */ }
      if (rest.length > 3) send(rest, true); else startListening();
    });
    wake.current.start();
    return () => wake.current?.stop();
  }, [voice?.wakeWordEnabled]); // eslint-disable-line

  const onFiles = async (files: FileList | null) => {
    if (!files) return;
    const next: Img[] = [];
    for (const f of Array.from(files).slice(0, 4)) {
      if (!f.type.startsWith('image/')) continue;
      if (f.size > 5 * 1024 * 1024) { toast(`${f.name} dépasse 5 Mo`, 'error'); continue; }
      const b64 = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(f); });
      next.push({ mime: f.type, base64: b64 });
    }
    setImages((x) => [...x, ...next].slice(0, 4));
  };

  const deleteConv = async (c: Conv) => {
    if (!(await confirm({ title: 'Supprimer la conversation', message: `« ${c.title} » sera définitivement supprimée.`, danger: true, confirmLabel: 'Supprimer' }))) return;
    await api(`/conversations/${c.id}`, { method: 'DELETE' });
    if (c.id === convId) openConv(null);
    loadConvs();
  };

  const state = listening ? 'listening' : thinking || busy ? 'thinking' : speaking ? 'speaking' : 'idle';
  const suggestions = useMemo(() => ['Quel est l\'état de mon PC ?', 'Ouvre VS Code et lance mon projet Premium225', 'Montre-moi les fichiers récents de Téléchargements', 'Monte le volume', 'Fais une capture de l\'écran et décris-la'], []);

  return (
    <div className="flex h-full flex-col">
      {/* Barre d'outils */}
      <div className="flex items-center gap-2 border-b border-line bg-abyss/60 px-3 py-2 sm:px-5">
        <IconButton label="Historique" onClick={() => { loadConvs(); setShowHistory(true); }}><History className="size-[18px]" /></IconButton>
        <IconButton label="Historique d'aujourd'hui (voix et texte)" onClick={() => { setToday(null); setShowToday(true); api<{ messages: any[] }>('/history/today').then((r) => setToday(r.messages)).catch(() => setToday([])); }}><CalendarDays className="size-[18px]" /></IconButton>
        <IconButton label="Nouvelle conversation" onClick={() => openConv(null)}><Plus className="size-[18px]" /></IconButton>
        <div className="min-w-0 flex-1 px-1">
          <div className="truncate font-display text-sm text-white">{convs.find((c) => c.id === convId)?.title || 'Nouvelle conversation'}</div>
          <div className="truncate text-[11px] text-dim">{providerInfo || 'Jarvis'}</div>
        </div>
        <IconButton label={handsFree ? 'Conversation vocale continue : activée' : 'Conversation vocale continue'} active={handsFree} onClick={() => setHandsFree(!handsFree)}><Radio className="size-[18px]" /></IconButton>
        <IconButton label={autoSpeak ? 'Réponses vocales activées' : 'Réponses vocales désactivées'} active={autoSpeak} onClick={() => { setAutoSpeak(!autoSpeak); if (autoSpeak) { stopSpeaking(); setSpeaking(false); } }}>
          {autoSpeak ? <Volume2 className="size-[18px]" /> : <VolumeX className="size-[18px]" />}
        </IconButton>
      </div>

      {/* Messages */}
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-6">
        <div className="mx-auto max-w-3xl space-y-3 pb-4">
          {loadingConv && <div className="flex justify-center py-10"><Spinner /></div>}
          {!loadingConv && items.length === 0 && (
            <div className="flex flex-col items-center pt-6 text-center sm:pt-12">
              <Reactor size={120} state={state} />
              <h2 className="mt-5 font-display text-xl text-white">À votre service.</h2>
              <p className="mt-1 text-sm text-mute">Écrivez ou touchez le micro. Jarvis peut agir sur votre PC.</p>
              <div className="mt-5 flex max-w-xl flex-wrap justify-center gap-2">
                {suggestions.map((s) => <button key={s} onClick={() => send(s)} className="rounded-xl border border-line bg-panel/70 px-3 py-2 text-xs text-mute transition-colors hover:border-volt hover:text-ink">{s}</button>)}
              </div>
            </div>
          )}
          {items.map((it) => {
            if (it.kind === 'user') return (
              <motion.div key={it.key} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex justify-end">
                <div className="max-w-[85%] rounded-2xl rounded-br-md border border-volt/40 bg-volt/15 px-4 py-2.5 text-[15px] text-white">
                  {it.images?.map((im, i) => <img key={i} src={`data:${im.mime};base64,${im.base64}`} className="mb-2 max-h-48 rounded-lg" alt="" />)}
                  <div className="whitespace-pre-wrap break-words">{it.text}</div>
                  {it.from && it.from !== device.name && <div className="mt-1 text-right text-[10px] text-mute">depuis {it.from}</div>}
                </div>
              </motion.div>
            );
            if (it.kind === 'tool') return <ToolCard key={it.key} it={it} />;
            return (
              <motion.div key={it.key} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} className="flex gap-2.5">
                <div className="mt-1 shrink-0"><Reactor size={30} state={it.streaming ? 'speaking' : 'idle'} /></div>
                <div className="min-w-0 max-w-[88%] rounded-2xl rounded-tl-md border border-line bg-panel/90 px-4 py-2.5 text-[15px] leading-relaxed text-ink">
                  <Markdown text={it.text} />
                  {it.streaming && <span className="ml-0.5 inline-block h-4 w-1.5 animate-pulse bg-cyan align-middle" />}
                </div>
              </motion.div>
            );
          })}
          {thinking && (
            <div className="flex items-center gap-2.5 text-sm text-mute">
              <Reactor size={30} state="thinking" />
              <span className="font-display tracking-wide">Jarvis réfléchit<span className="animate-pulse">…</span></span>
            </div>
          )}
          <div ref={bottom} />
        </div>
      </div>

      {/* Saisie */}
      <div className="border-t border-line bg-abyss/90 px-3 pb-[calc(88px+env(safe-area-inset-bottom))] pt-3 backdrop-blur sm:px-6 lg:pb-4">
        <div className="mx-auto max-w-3xl">
          <AnimatePresence>
            {listening && (
              <motion.div initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: 'auto' }} exit={{ opacity: 0, height: 0 }} className="mb-2 flex items-center gap-3 rounded-xl border border-cyan/40 bg-cyan/5 px-3 py-2">
                <span className="relative flex size-3"><span className="absolute inline-flex size-full animate-ping rounded-full bg-cyan opacity-75" /><span className="relative inline-flex size-3 rounded-full bg-cyan" /></span>
                <span className="flex-1 truncate text-sm text-ink">{partial || 'Je vous écoute…'}</span>
                <button onClick={() => listener.current?.cancel()} className="text-xs text-mute hover:text-ink">Annuler</button>
              </motion.div>
            )}
          </AnimatePresence>
          {images.length > 0 && (
            <div className="mb-2 flex gap-2">
              {images.map((im, i) => (
                <div key={i} className="relative">
                  <img src={`data:${im.mime};base64,${im.base64}`} className="size-14 rounded-lg border border-line object-cover" alt="" />
                  <button onClick={() => setImages(images.filter((_, j) => j !== i))} className="absolute -right-1.5 -top-1.5 rounded-full bg-danger p-0.5"><X className="size-3" /></button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
            <IconButton label="Joindre une image" onClick={() => fileInput.current?.click()}><ImagePlus className="size-[18px]" /></IconButton>
            <input ref={fileInput} type="file" accept="image/*" multiple hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ''; }} />
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !('ontouchstart' in window)) { e.preventDefault(); send(); } }}
              rows={1}
              placeholder="Demandez quelque chose à Jarvis…"
              className="input scroll-thin max-h-36 min-h-[42px] flex-1 resize-none py-2.5"
              style={{ height: Math.min(144, 42 + Math.max(0, text.split('\n').length - 1) * 22) }}
            />
            {busy ? (
              <button onClick={stop} aria-label="Interrompre" className="flex size-[42px] shrink-0 items-center justify-center rounded-xl bg-danger/20 text-danger"><Square className="size-4 fill-current" /></button>
            ) : text.trim() || images.length ? (
              <button onClick={() => send()} aria-label="Envoyer" className="flex size-[42px] shrink-0 items-center justify-center rounded-xl bg-volt text-white"><Send className="size-[18px]" /></button>
            ) : (
              <button onClick={toggleMic} aria-label={listening ? 'Arrêter le micro' : 'Parler'}
                className={`flex size-[42px] shrink-0 items-center justify-center rounded-xl transition-colors ${listening ? 'bg-cyan text-void shadow-[0_0_24px_rgba(0,229,255,.7)]' : 'bg-volt text-white'}`}>
                {listening ? <MicOff className="size-[18px]" /> : <Mic className="size-[18px]" />}
              </button>
            )}
            {speaking && <IconButton label="Interrompre la voix" onClick={() => { stopSpeaking(); setSpeaking(false); }}><VolumeX className="size-[18px]" /></IconButton>}
          </div>
        </div>
      </div>

      <Modal open={showToday} onClose={() => setShowToday(false)} title="Historique d'aujourd'hui" wide>
        {today === null ? <div className="flex justify-center py-8"><Spinner /></div> : !today.length ? <p className="py-6 text-center text-sm text-mute">Aucun échange aujourd'hui.</p> : (
          <ul className="space-y-2">
            {today.map((m) => (
              <li key={m.id} className={`rounded-xl border px-3 py-2 text-sm ${m.role === 'user' ? 'border-line bg-panel/60' : 'border-cyan/25 bg-cyan/5'}`}>
                <div className="mb-1 flex items-center gap-2 text-[11px] text-dim">
                  <span className="font-medium text-ink/80">{m.role === 'user' ? 'Vous' : 'Jarvis'}</span>
                  {m.voice && <span className="inline-flex items-center gap-1 text-cyan"><Mic className="size-3" /> voix</span>}
                  <span>{new Date(m.created_at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</span>
                  {m.role === 'assistant' && voiceSupport.tts && (
                    <button className="ml-auto inline-flex items-center gap-1 text-mute hover:text-cyan" onClick={() => speak(m.content, { lang: voice?.lang || 'fr-FR', voiceName: voice?.voiceName, rate: voice?.rate, pitch: voice?.pitch })}><Volume2 className="size-3.5" /> écouter</button>
                  )}
                </div>
                <div className="whitespace-pre-wrap text-ink/90">{m.content}</div>
              </li>
            ))}
          </ul>
        )}
      </Modal>
      <Modal open={showHistory} onClose={() => setShowHistory(false)} title="Conversations">
        {convs.length === 0 && <p className="py-6 text-center text-sm text-mute">Aucune conversation.</p>}
        <ul className="space-y-1.5">
          {convs.map((c) => (
            <li key={c.id} className={`group flex items-center gap-2 rounded-xl border px-3 py-2.5 ${c.id === convId ? 'border-volt bg-volt/10' : 'border-line hover:border-line-2'}`}>
              <button className="min-w-0 flex-1 text-left" onClick={() => openConv(c.id)}>
                <div className="flex items-center gap-1.5 truncate text-sm text-ink">{c.pinned ? <Pin className="size-3 text-cyan" /> : null}{c.title}</div>
                <div className="truncate text-xs text-mute">{timeAgo(c.updated_at)} · {c.message_count} messages</div>
              </button>
              <button title="Épingler" onClick={async () => { await api(`/conversations/${c.id}`, { method: 'PATCH', body: { pinned: !c.pinned } }); loadConvs(); }} className="p-1 text-dim hover:text-cyan"><Pin className="size-4" /></button>
              <button title="Supprimer" onClick={() => deleteConv(c)} className="p-1 text-dim hover:text-danger"><Trash2 className="size-4" /></button>
            </li>
          ))}
        </ul>
      </Modal>
    </div>
  );
}
