// Voix : reconnaissance (Web Speech API du navigateur, ou enregistrement + Whisper via Groq),
// synthèse vocale interruptible, et interface de mot d'activation (« Hey Jarvis »).
import { api } from './api';

type SR = any;
const SpeechRecognitionCtor: SR = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;

export const voiceSupport = {
  browserStt: Boolean(SpeechRecognitionCtor),
  recorder: typeof MediaRecorder !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia),
  tts: 'speechSynthesis' in window,
  secureContext: window.isSecureContext,
};

export type Listener = {
  stop: () => void; // termine et envoie le résultat
  cancel: () => void; // abandonne
};

/** Écoute une phrase. onPartial reçoit la transcription en cours (navigateur uniquement). */
export function listen(opts: {
  engine: 'browser' | 'groq';
  lang: string;
  onPartial?: (t: string) => void;
  onResult: (t: string) => void;
  onError: (msg: string) => void;
  onEnd: () => void;
  onLevel?: (v: number) => void;
}): Listener {
  if (!window.isSecureContext) {
    opts.onError('Le micro exige une connexion sécurisée (HTTPS). Installez le certificat DEKU JARVIS ou ouvrez le dashboard en https.');
    opts.onEnd();
    return { stop() {}, cancel() {} };
  }
  if (opts.engine === 'browser' && SpeechRecognitionCtor) return listenBrowser(opts);
  if (voiceSupport.recorder) return listenRecorder(opts);
  opts.onError('Reconnaissance vocale non disponible sur ce navigateur');
  opts.onEnd();
  return { stop() {}, cancel() {} };
}

function listenBrowser(opts: Parameters<typeof listen>[0]): Listener {
  const rec = new SpeechRecognitionCtor();
  rec.lang = opts.lang;
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = '';
  let cancelled = false;
  rec.onresult = (e: any) => {
    let interim = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript; else interim += r[0].transcript;
    }
    opts.onPartial?.((finalText + interim).trim());
  };
  rec.onerror = (e: any) => {
    if (e.error === 'no-speech' || e.error === 'aborted') return;
    const msg = e.error === 'not-allowed' ? 'Accès au micro refusé' : e.error === 'network' ? 'Reconnaissance vocale : réseau indisponible (essayez le moteur Whisper dans Paramètres → Voix)' : `Micro : ${e.error}`;
    opts.onError(msg);
  };
  rec.onend = () => {
    if (!cancelled && finalText.trim()) opts.onResult(finalText.trim());
    opts.onEnd();
  };
  rec.start();
  return { stop: () => rec.stop(), cancel: () => { cancelled = true; rec.abort(); } };
}

function listenRecorder(opts: Parameters<typeof listen>[0]): Listener {
  let cancelled = false;
  let recorder: MediaRecorder | null = null;
  let stream: MediaStream | null = null;
  let raf = 0;
  let silenceSince = 0;
  const chunks: Blob[] = [];
  const cleanup = () => { cancelAnimationFrame(raf); stream?.getTracks().forEach((t) => t.stop()); };
  navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }).then((s) => {
    stream = s;
    const mime = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg', 'audio/mp4'].find((m) => MediaRecorder.isTypeSupported(m)) || '';
    recorder = new MediaRecorder(s, mime ? { mimeType: mime } : undefined);
    recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    recorder.onstop = async () => {
      cleanup();
      if (cancelled || !chunks.length) { opts.onEnd(); return; }
      const blob = new Blob(chunks, { type: recorder?.mimeType || 'audio/webm' });
      try {
        opts.onPartial?.('Transcription…');
        const { text } = await api<{ text: string }>('/voice/transcribe', { raw: blob, contentType: blob.type.split(';')[0] });
        if (text) opts.onResult(text); else opts.onError('Rien entendu');
      } catch (e: any) { opts.onError(e.message); }
      opts.onEnd();
    };
    recorder.start();
    // Détection de silence : arrêt automatique après 1,6 s sans voix
    const ctx = new AudioContext();
    const an = ctx.createAnalyser();
    an.fftSize = 512;
    ctx.createMediaStreamSource(s).connect(an);
    const data = new Uint8Array(an.fftSize);
    const started = Date.now();
    const loop = () => {
      an.getByteTimeDomainData(data);
      let sum = 0;
      for (const v of data) sum += (v - 128) ** 2;
      const level = Math.sqrt(sum / data.length) / 128;
      opts.onLevel?.(level);
      if (level < 0.02) { if (!silenceSince) silenceSince = Date.now(); } else silenceSince = 0;
      if ((silenceSince && Date.now() - silenceSince > 1600 && Date.now() - started > 1500) || Date.now() - started > 30000) {
        ctx.close();
        if (recorder?.state === 'recording') recorder.stop();
        return;
      }
      raf = requestAnimationFrame(loop);
    };
    loop();
  }).catch(() => { opts.onError('Accès au micro refusé'); opts.onEnd(); });
  return {
    stop: () => { if (recorder?.state === 'recording') recorder.stop(); },
    cancel: () => { cancelled = true; if (recorder?.state === 'recording') recorder.stop(); else cleanup(); },
  };
}

// ---------------- Synthèse vocale ----------------
export function plainForSpeech(md: string) {
  return md
    .replace(/```[\s\S]*?```/g, ' (bloc de code) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*|__|[*_#>]/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'lien')
    .replace(/\s+/g, ' ')
    .trim();
}

export function listVoices(lang: string) {
  if (!voiceSupport.tts) return [];
  const prefix = lang.slice(0, 2);
  return speechSynthesis.getVoices().filter((v) => v.lang.toLowerCase().startsWith(prefix));
}

export function speak(text: string, opts: { lang: string; voiceName?: string; rate?: number; pitch?: number; onEnd?: () => void }) {
  if (!voiceSupport.tts) return;
  speechSynthesis.cancel();
  const clean = plainForSpeech(text);
  if (!clean) return;
  // Découpage en phrases : évite la coupure des longs textes sur Chrome Android
  const parts = clean.match(/[^.!?…]+[.!?…]*/g) || [clean];
  const voice = listVoices(opts.lang).find((v) => v.name === opts.voiceName) || listVoices(opts.lang)[0];
  parts.forEach((p, i) => {
    const u = new SpeechSynthesisUtterance(p.trim());
    u.lang = opts.lang;
    if (voice) u.voice = voice;
    u.rate = opts.rate ?? 1;
    u.pitch = opts.pitch ?? 1;
    if (i === parts.length - 1) u.onend = () => opts.onEnd?.();
    speechSynthesis.speak(u);
  });
}

export function stopSpeaking() {
  if (voiceSupport.tts) speechSynthesis.cancel();
}

export function isSpeaking() {
  return voiceSupport.tts && speechSynthesis.speaking;
}

// ---------------- Mot d'activation ----------------
/**
 * Interface d'un détecteur de mot d'activation. L'implémentation actuelle utilise la
 * reconnaissance continue du navigateur (expérimentale) ; un moteur dédié hors ligne
 * (ex. modèle de mot-clé local) pourra être branché plus tard avec la même interface.
 */
export interface WakeWordDetector {
  start(): void;
  stop(): void;
  readonly active: boolean;
}

export class WebSpeechWakeWord implements WakeWordDetector {
  private rec: any = null;
  active = false;
  constructor(private phrase: string, private lang: string, private onWake: (rest: string) => void) {}

  start() {
    if (!SpeechRecognitionCtor || this.active) return;
    this.active = true;
    const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
    const target = norm(this.phrase);
    const keyword = target.split(' ').pop() || 'jarvis';
    const run = () => {
      if (!this.active) return;
      this.rec = new SpeechRecognitionCtor();
      this.rec.lang = this.lang;
      this.rec.continuous = true;
      this.rec.interimResults = false;
      this.rec.onresult = (e: any) => {
        const t = norm(e.results[e.results.length - 1][0].transcript);
        const idx = t.indexOf(target) >= 0 ? t.indexOf(target) : t.indexOf(keyword);
        if (idx >= 0) {
          const rest = t.slice(idx + (t.indexOf(target) >= 0 ? target.length : keyword.length)).trim();
          this.rec.stop();
          this.onWake(rest);
        }
      };
      this.rec.onend = () => { if (this.active) setTimeout(run, 400); };
      this.rec.onerror = (e: any) => { if (e.error === 'not-allowed') this.active = false; };
      try { this.rec.start(); } catch { /* déjà démarré */ }
    };
    run();
  }

  stop() {
    this.active = false;
    try { this.rec?.abort(); } catch { /* ignore */ }
  }

  pause() { try { this.rec?.abort(); } catch { /* ignore */ } }
}
