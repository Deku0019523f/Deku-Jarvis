// Google Gemini (API native generativelanguage v1beta) : streaming SSE, function calling,
// images (multimodal) et conservation des « thought signatures » exigées par Gemini 3.
import { readSSE, httpError, ProviderError, timeoutSignal } from './base.js';

// Valeur documentée par Google pour des appels de fonction sans signature
// (ex. historique produit par un autre fournisseur après un basculement).
const SKIP_SIGNATURE = 'skip_thought_signature_validator';

const ALLOWED_SCHEMA_KEYS = new Set(['type', 'description', 'properties', 'required', 'enum', 'items', 'minimum', 'maximum', 'nullable', 'format', 'minItems', 'maxItems']);

/** Réduit un JSON Schema au sous-ensemble accepté par Gemini. */
export function toGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (!ALLOWED_SCHEMA_KEYS.has(k)) continue;
    if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    else if (k === 'items') out.items = toGeminiSchema(v);
    else out[k] = v;
  }
  if (out.type === 'object' && out.properties && !Object.keys(out.properties).length) delete out.properties;
  if (out.type === 'object' && !out.properties) {
    // objet libre : Gemini exige des propriétés, on le décrit en texte
    return { type: 'object', description: `${out.description || ''} (objet JSON libre)`.trim(), properties: { value: { type: 'string', description: 'JSON encodé' } } };
  }
  if (Array.isArray(out.required) && out.properties) out.required = out.required.filter((r) => r in out.properties);
  return out;
}

export function toGeminiContents(messages) {
  let system = '';
  const contents = [];
  const push = (role, parts) => {
    if (!parts.length) return;
    const last = contents[contents.length - 1];
    if (last && last.role === role) last.parts.push(...parts); else contents.push({ role, parts });
  };
  for (const m of messages) {
    if (m.role === 'system') { system += `${m.content}\n`; continue; }
    if (m.role === 'user') {
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      for (const img of m.images || []) parts.push({ inlineData: { mimeType: img.mime, data: img.base64 } });
      push('user', parts);
    } else if (m.role === 'assistant') {
      const parts = [];
      if (m.content) parts.push({ text: m.content });
      for (const c of m.tool_calls || []) {
        parts.push({
          functionCall: { name: c.name, args: c.arguments || {}, ...(c.extra?.geminiId ? { id: c.extra.geminiId } : {}) },
          thoughtSignature: c.extra?.thoughtSignature || SKIP_SIGNATURE,
        });
      }
      push('model', parts);
    } else if (m.role === 'tool') {
      let response;
      try { response = JSON.parse(m.content); } catch { response = { result: m.content }; }
      if (typeof response !== 'object' || Array.isArray(response) || response === null) response = { result: response };
      push('user', [{ functionResponse: { name: m.name, response, ...(m.extra?.geminiId ? { id: m.extra.geminiId } : {}) } }]);
    }
  }
  return { system: system.trim(), contents };
}

export class GoogleProvider {
  constructor({ getConfig, getKey }) {
    this.id = 'google';
    this.label = 'Google Gemini';
    this.getConfig = getConfig;
    this.getKey = getKey;
  }

  base() { return (this.getConfig().baseUrl || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, ''); }

  headers() {
    const key = this.getKey();
    if (!key) throw new ProviderError('Google Gemini : clé API non configurée', { status: 401, provider: this.id });
    return { 'x-goog-api-key': key, 'content-type': 'application/json' };
  }

  supportsVision() { return true; }

  async listModels(signal) {
    const out = [];
    let pageToken = '';
    for (let i = 0; i < 5; i++) {
      const res = await fetch(`${this.base()}/models?pageSize=200${pageToken ? `&pageToken=${pageToken}` : ''}`, { headers: this.headers(), signal: timeoutSignal(signal, 15_000) });
      if (!res.ok) throw await httpError(res, this.label);
      const j = await res.json();
      for (const m of j.models || []) {
        if (!(m.supportedGenerationMethods || []).includes('generateContent')) continue;
        if (/embedding|aqa|imagen|tts|image-generation|native-audio/i.test(m.name)) continue;
        out.push({ id: m.name.replace(/^models\//, ''), name: m.displayName || m.name, contextWindow: m.inputTokenLimit || null });
      }
      if (!j.nextPageToken) break;
      pageToken = encodeURIComponent(j.nextPageToken);
    }
    return out.sort((a, b) => a.id.localeCompare(b.id));
  }

  async test(signal) {
    const t = Date.now();
    const models = await this.listModels(signal);
    return { ok: true, latencyMs: Date.now() - t, models: models.length };
  }

  async *stream({ model, messages, tools, temperature = 0.4, signal, json = false }) {
    const { system, contents } = toGeminiContents(messages);
    const body = { contents, generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}) } };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (tools?.length) {
      body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.function.name, description: t.function.description, parameters: toGeminiSchema(t.function.parameters) })) }];
      body.toolConfig = { functionCallingConfig: { mode: 'AUTO' } };
    }
    const url = `${this.base()}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`;
    const res = await fetch(url, { method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal: timeoutSignal(signal, 120_000) });
    if (!res.ok) throw await httpError(res, this.label);

    const calls = [];
    let usage = null;
    let finish = null;
    for await (const data of readSSE(res, signal)) {
      let j;
      try { j = JSON.parse(data); } catch { continue; }
      if (j.error) throw new ProviderError(`Gemini : ${j.error.message}`, { provider: this.id });
      if (j.usageMetadata) usage = j.usageMetadata;
      const cand = j.candidates?.[0];
      if (!cand) {
        if (j.promptFeedback?.blockReason) throw new ProviderError(`Gemini a bloqué la demande (${j.promptFeedback.blockReason})`, { provider: this.id, retryable: false });
        continue;
      }
      if (cand.finishReason) finish = cand.finishReason;
      for (const p of cand.content?.parts || []) {
        if (p.thought) continue;
        if (p.text) yield { type: 'text', text: p.text };
        if (p.functionCall) {
          calls.push({
            id: p.functionCall.id || `gcall_${Date.now()}_${calls.length}`,
            name: p.functionCall.name,
            arguments: p.functionCall.args || {},
            extra: { thoughtSignature: p.thoughtSignature || null, geminiId: p.functionCall.id || null },
          });
        }
      }
    }
    if (finish && /SAFETY|RECITATION|PROHIBITED/.test(finish) && !calls.length) {
      yield { type: 'text', text: `\n[Réponse interrompue par Gemini : ${finish}]` };
    }
    if (calls.length) yield { type: 'tool_calls', calls };
    yield { type: 'done', usage, finishReason: finish };
  }
}
