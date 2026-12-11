// Groq : API compatible OpenAI + transcription Whisper pour la voix.
import { OpenAICompatibleProvider } from './openai-compatible.js';
import { httpError, ProviderError } from './base.js';

export class GroqProvider extends OpenAICompatibleProvider {
  constructor({ getConfig, getKey }) {
    super({ id: 'groq', label: 'Groq', getConfig, getKey, visionPattern: /llama-4|scout|maverick|vision/i });
  }

  /** Transcription audio (Whisper) — utilisée quand la reconnaissance du navigateur n'est pas disponible. */
  async transcribe(buffer, { mime = 'audio/webm', language = 'fr', model = 'whisper-large-v3-turbo', signal } = {}) {
    const key = this.getKey();
    if (!key) throw new ProviderError('Groq : clé API requise pour la transcription vocale', { status: 401, provider: 'groq' });
    const ext = mime.includes('ogg') ? 'ogg' : mime.includes('mp4') || mime.includes('m4a') ? 'm4a' : mime.includes('wav') ? 'wav' : 'webm';
    const form = new FormData();
    form.append('file', new Blob([buffer], { type: mime }), `audio.${ext}`);
    form.append('model', model);
    form.append('language', language);
    form.append('response_format', 'json');
    const res = await fetch(`${this.base()}/audio/transcriptions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}` }, body: form, signal: signal || AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw await httpError(res, 'Groq Whisper');
    const j = await res.json();
    return (j.text || '').trim();
  }
}
