// Fournisseur générique compatible OpenAI (/models, /chat/completions en streaming + tools).
// Utilisé par Groq et FreeModel.
import { readSSE, httpError, ProviderError, timeoutSignal } from './base.js';

export class OpenAICompatibleProvider {
  /**
   * @param {{id:string, label:string, getConfig:()=>{baseUrl:string, model:string}, getKey:()=>string|null, visionPattern?:RegExp, extraHeaders?:object}} opts
   */
  constructor(opts) {
    this.id = opts.id;
    this.label = opts.label;
    this.getConfig = opts.getConfig;
    this.getKey = opts.getKey;
    this.visionPattern = opts.visionPattern || /vision|llama-4|scout|maverick|gpt-4o|gpt-4\.1|gpt-5|vl\b|qwen.*vl|gemini|claude|pixtral/i;
    this.extraHeaders = opts.extraHeaders || {};
  }

  headers() {
    const key = this.getKey();
    if (!key) throw new ProviderError(`${this.label} : clé API non configurée`, { status: 401, provider: this.id });
    return { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...this.extraHeaders };
  }

  base() { return this.getConfig().baseUrl.replace(/\/+$/, ''); }

  supportsVision(model) { return this.visionPattern.test(model || ''); }

  async listModels(signal) {
    const res = await fetch(`${this.base()}/models`, { headers: this.headers(), signal: timeoutSignal(signal, 15_000) });
    if (!res.ok) throw await httpError(res, this.label);
    const j = await res.json();
    const list = Array.isArray(j) ? j : j.data || j.models || [];
    return list
      .filter((m) => m && (m.id || m.name))
      .filter((m) => m.active !== false)
      .filter((m) => !/whisper|tts|guard|embed|moderation|orpheus|playai/i.test(m.id || m.name))
      .map((m) => ({ id: m.id || m.name, name: m.name || m.id, owner: m.owned_by, contextWindow: m.context_window || m.context_length || null }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async test(signal) {
    const t = Date.now();
    const models = await this.listModels(signal);
    return { ok: true, latencyMs: Date.now() - t, models: models.length };
  }

  /** Convertit nos messages internes (format OpenAI + pièces jointes) pour l'API. */
  toApiMessages(messages, model) {
    const vision = this.supportsVision(model);
    return messages.map((m) => {
      if (m.role === 'tool') return { role: 'tool', tool_call_id: m.tool_call_id, content: m.content ?? '' };
      if (m.role === 'assistant') {
        const out = { role: 'assistant', content: m.content || (m.tool_calls?.length ? null : '') };
        if (m.tool_calls?.length) {
          out.tool_calls = m.tool_calls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.arguments ?? {}) } }));
        }
        return out;
      }
      if (m.role === 'user' && m.images?.length) {
        if (!vision) return { role: 'user', content: `${m.content || ''}\n[${m.images.length} image(s) jointe(s) — ce modèle ne lit pas les images]` };
        return {
          role: 'user',
          content: [
            ...(m.content ? [{ type: 'text', text: m.content }] : []),
            ...m.images.map((img) => ({ type: 'image_url', image_url: { url: `data:${img.mime};base64,${img.base64}` } })),
          ],
        };
      }
      return { role: m.role, content: m.content ?? '' };
    });
  }

  /**
   * Streaming : produit {type:'text', text} puis {type:'tool_calls', calls} et {type:'done', usage}.
   */
  async *stream({ model, messages, tools, temperature = 0.4, signal }) {
    const body = {
      model,
      messages: this.toApiMessages(messages, model),
      stream: true,
      temperature,
    };
    if (tools?.length) { body.tools = tools; body.tool_choice = 'auto'; }
    const res = await fetch(`${this.base()}/chat/completions`, {
      method: 'POST', headers: this.headers(), body: JSON.stringify(body), signal: timeoutSignal(signal, 120_000),
    });
    if (!res.ok) throw await httpError(res, this.label);

    const calls = new Map();
    let usage = null;
    let finish = null;
    const ct = res.headers.get('content-type') || '';
    if (!ct.includes('event-stream')) {
      // Certains modèles ignorent stream=true : réponse JSON complète
      const j = await res.json();
      const msg = j.choices?.[0]?.message || {};
      if (msg.content) yield { type: 'text', text: msg.content };
      (msg.tool_calls || []).forEach((c, i) => calls.set(i, { id: c.id, name: c.function?.name, args: c.function?.arguments || '' }));
      usage = j.usage;
      finish = j.choices?.[0]?.finish_reason;
    } else {
      for await (const data of readSSE(res, signal)) {
        if (data === '[DONE]') break;
        let j;
        try { j = JSON.parse(data); } catch { continue; }
        if (j.error) throw new ProviderError(`${this.label} : ${j.error.message || JSON.stringify(j.error)}`, { provider: this.id });
        const choice = j.choices?.[0];
        if (j.usage || j.x_groq?.usage) usage = j.usage || j.x_groq.usage;
        if (!choice) continue;
        const d = choice.delta || {};
        if (d.content) yield { type: 'text', text: d.content };
        for (const tc of d.tool_calls || []) {
          const idx = tc.index ?? calls.size;
          const cur = calls.get(idx) || { id: null, name: '', args: '' };
          if (tc.id) cur.id = tc.id;
          if (tc.function?.name) cur.name += tc.function.name;
          if (tc.function?.arguments) cur.args += tc.function.arguments;
          calls.set(idx, cur);
        }
        if (choice.finish_reason) finish = choice.finish_reason;
      }
    }

    if (calls.size) {
      yield {
        type: 'tool_calls',
        calls: [...calls.values()].filter((c) => c.name).map((c, i) => {
          let args = {};
          let parseError = null;
          if (c.args.trim()) {
            try { args = JSON.parse(c.args); } catch (e) { parseError = `Arguments JSON invalides : ${e.message}`; }
          }
          return { id: c.id || `call_${Date.now()}_${i}`, name: c.name, arguments: args, parseError };
        }),
      };
    }
    yield { type: 'done', usage, finishReason: finish };
  }
}
