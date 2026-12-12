// Boucle d'observation : capturer → analyser → décider → (confirmer) → vérifier que l'écran
// n'a pas changé → agir → recapturer → vérifier le résultat, jusqu'à l'objectif ou une limite.
import { getAgents, parseCombo, isBlockedCombo } from '../platform/agent.js';
import { VisionError } from './service.js';

const RISKY_LABEL = /supprim|delete|effac|erase|remove|retirer|format|désinstall|uninstall|payer|pay\b|achat|buy|purchase|commander|envoy|send|publier|post\b|valider|confirm|installer|install|autoriser|allow|quitter sans|ne pas enregistrer|don't save|réinitialis|reset|déconnect|log ?out|sign ?out|vider|empty|fermer|close/i;
const SECRET_LABEL = /mot de passe|password|code pin|pin\b|cvv|carte|card number|iban|secret|token|clé api|api key/i;
const sleep = (ms, signal) => new Promise((res, rej) => {
  const t = setTimeout(res, ms);
  signal?.addEventListener('abort', () => { clearTimeout(t); rej(Object.assign(new Error('Interrompu'), { name: 'AbortError' })); }, { once: true });
});

export function actionSummary(a) {
  const target = a.label ? ` « ${a.label} »` : '';
  switch (a.type) {
    case 'click': return `Cliquer sur${target}`;
    case 'double_click': return `Double-cliquer sur${target}`;
    case 'right_click': return `Clic droit sur${target}`;
    case 'move': return `Déplacer la souris sur${target}`;
    case 'scroll': return `Défiler vers le ${a.direction === 'up' ? 'haut' : 'bas'}`;
    case 'type': return `Saisir : « ${a.text.slice(0, 60)}${a.text.length > 60 ? '…' : ''} »`;
    case 'key': return `Raccourci ${a.keys}`;
    case 'window': return `Fenêtre « ${a.window?.title || ''} » : ${a.window?.action}`;
    case 'wait': return `Attendre ${a.ms} ms`;
    default: return a.type;
  }
}

/** Politique de confirmation : toute action jugée sensible par le modèle ou par nos règles. */
export function needsConfirmation(a, decision, mode) {
  if (mode === 'all') return !['wait', 'move'].includes(a.type);
  if (decision.sensitive) return true;
  if (a.type === 'window' && a.window?.action === 'close') return true;
  if (a.type === 'key' && /alt\+f4|ctrl\+w|delete|shift\+delete|win\+l/i.test(a.keys)) return true;
  if (['click', 'double_click', 'right_click'].includes(a.type) && RISKY_LABEL.test(a.label)) return true;
  if (a.type === 'type' && (SECRET_LABEL.test(a.label) || SECRET_LABEL.test(decision.observation))) return true;
  return false;
}

/** Centre de la boîte [ymin,xmin,ymax,xmax] (0-1000) → pixels écran réels de la zone capturée. */
export function boxToScreen(box, region) {
  const [ymin, xmin, ymax, xmax] = box;
  const cx = ((xmin + xmax) / 2) / 1000;
  const cy = ((ymin + ymax) / 2) / 1000;
  return { x: region.x + Math.round(cx * (region.w - 1)), y: region.y + Math.round(cy * (region.h - 1)) };
}

export class VisionAgent {
  constructor({ service, confirmations, audit }) { this.service = service; this.confirmations = confirmations; this.audit = audit; }

  async execute(a, region, { signal }) {
    const input = getAgents().input;
    const pt = a.box ? boxToScreen(a.box, region) : null;
    const clickAt = async (button, times) => {
      await input.send('moveAbs', pt);
      for (let i = 0; i < times; i++) { await input.send('button', { button, action: 'click' }); if (i < times - 1) await sleep(70, signal); }
    };
    switch (a.type) {
      case 'click': if (!pt) throw new Error('Cible manquante'); return clickAt('left', 1);
      case 'double_click': if (!pt) throw new Error('Cible manquante'); return clickAt('left', 2);
      case 'right_click': if (!pt) throw new Error('Cible manquante'); return clickAt('right', 1);
      case 'move': if (!pt) throw new Error('Cible manquante'); return input.send('moveAbs', pt);
      case 'scroll':
        if (pt) await input.send('moveAbs', pt);
        return input.send('scroll', { dy: (a.direction === 'up' ? 1 : -1) * 120 * a.amount, dx: 0 });
      case 'type': if (!a.text || a.text.length > 500) throw new Error('Texte à saisir invalide'); return input.send('type', { text: a.text }, 30_000);
      case 'key':
        if (isBlockedCombo(a.keys)) throw new Error('Combinaison bloquée');
        return input.send('combo', { keys: parseCombo(a.keys) });
      case 'window': {
        const w = a.window;
        if (!w?.title || !['focus', 'minimize', 'maximize', 'restore', 'close'].includes(w.action)) throw new Error('Action de fenêtre invalide');
        return this.service.windowAction(w.title, w.action);
      }
      case 'wait': return sleep(a.ms, signal);
      default: throw new Error(`Action inconnue : ${a.type}`);
    }
  }

  /**
   * @param {{goal:string, monitor?:number, hwnd?:number, origin:string, deviceId?:string, signal?:AbortSignal, onStep?:Function}} p
   */
  async run({ goal, monitor = 0, hwnd = null, origin = 'ai', deviceId = null, signal, onStep }) {
    const svc = this.service;
    svc.requireEnabled();
    if (!svc.canUpload()) throw new VisionError('Les captures ne peuvent pas être envoyées à Gemini : consentement manquant.', 403);
    const { signal: sig, done } = svc.newAbort(signal);
    const cfg = () => svc.cfg();
    const history = [];
    const steps = [];
    let expectation = '';
    let stale = 0;
    let actions = 0;
    const emit = (s) => { steps.push(s); onStep?.(s); svc.emitEvent('step', s); };
    try {
      for (let n = 1; n <= cfg().maxSteps + 4; n++) {
        if (sig.aborted) throw Object.assign(new Error('Interrompu'), { name: 'AbortError' });
        if (actions >= cfg().maxSteps) { return { ok: false, finished: false, reason: `Limite de ${cfg().maxSteps} actions atteinte`, steps }; }
        const frame = await svc.capture({ monitor, hwnd });
        svc.emitEvent('frame', { frame });
        const d = await svc.engine.decide({ frame, goal, history, expectation, signal: sig });
        svc.record({ kind: 'loop', goal, summary: d.observation || '(sans observation)', detail: { decision: d, step: n }, provider: d.provider, model: d.model, width: frame.region.w, height: frame.region.h, origin });
        if (d.previous_ok === false && history.length) history[history.length - 1] += ' → RÉSULTAT NON CONFIRMÉ';
        if (d.goal_reached) { emit({ n, status: 'done', observation: d.observation, message: d.reason }); return { ok: true, finished: true, reason: d.reason || d.observation, steps }; }
        if (d.blocked || !d.action) { emit({ n, status: 'blocked', observation: d.observation, message: d.reason }); return { ok: false, finished: false, reason: d.reason || 'Jarvis ne sait pas quoi faire ensuite', steps }; }
        const a = d.action;
        const summary = actionSummary(a);
        if (['click', 'double_click', 'right_click', 'move'].includes(a.type) && !a.box) { expectation = ''; history.push(`${summary} (ignorée : cible non localisée)`); continue; }
        if (a.box) {
          const p = boxToScreen(a.box, frame.region);
          const hit = frame.maskedTitles?.length && (await svc.windows()).some((w) => frame.maskedTitles.includes(w.title) && p.x >= w.x && p.x < w.x + w.width && p.y >= w.y && p.y < w.y + w.height);
          if (hit) { emit({ n, status: 'blocked', observation: d.observation, message: 'La cible est dans une zone masquée (information sensible).' }); return { ok: false, finished: false, reason: 'Cible dans une zone sensible masquée', steps }; }
        }
        if (needsConfirmation(a, d, cfg().confirmActions)) {
          emit({ n, status: 'awaiting_confirmation', observation: d.observation, action: summary });
          const ok = await this.confirmations.request({ tool: 'vision_action', title: 'Action visuelle', summary: `${summary} — objectif : ${goal.slice(0, 120)}`, args: { action: a.type, label: a.label }, risk: 'sensitive', origin, deviceId, permission: 'remote' });
          if (sig.aborted) throw Object.assign(new Error('Interrompu'), { name: 'AbortError' });
          if (!ok) { emit({ n, status: 'rejected', action: summary }); return { ok: false, finished: false, rejected: true, reason: 'Action refusée par l\'utilisateur', steps }; }
        }
        // L'écran a-t-il changé depuis l'analyse ? Si oui on ne clique pas à l'aveugle : nouvelle observation.
        if (a.box || a.type === 'type') {
          const st = await svc.staleness(frame);
          if (st.stale) {
            stale += 1;
            emit({ n, status: 'stale', observation: 'L\'écran a changé depuis l\'analyse : nouvelle observation.' });
            if (stale > 2) return { ok: false, finished: false, reason: 'L\'écran change trop vite pour agir en sécurité', steps };
            await sleep(600, sig);
            continue;
          }
        }
        stale = 0;
        emit({ n, status: 'acting', observation: d.observation, action: summary });
        await this.execute(a, frame.region, { signal: sig });
        actions += 1;
        this.audit.log({ action: 'vision.action', origin, deviceId, details: summary });
        history.push(summary);
        expectation = d.expectation;
        await sleep(a.type === 'wait' ? 100 : 800, sig); // laisse l'interface réagir avant la recapture
      }
      return { ok: false, finished: false, reason: 'Trop d\'étapes sans résultat', steps };
    } finally { done(); }
  }
}
