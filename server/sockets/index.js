// Temps réel : conversation en streaming, statistiques, confirmations, appairage,
// flux d'écran et contrôle souris/clavier.
import { liveStats } from '../tools/system.js';
import { ScreenStream, handleInput } from '../tools/remote-control.js';
import { getAgents } from '../platform/agent.js';

export function setupSockets(io, ctx) {
  const { auth, jarvis, confirmations, pairing, audit, tasks, settings, vision } = ctx;

  io.use((socket, next) => {
    try {
      const token = socket.handshake.auth?.token;
      socket.data.session = auth.verify(token, socket.handshake.address);
      next();
    } catch (e) {
      next(new Error(e.message));
    }
  });

  // ---- Statistiques système (uniquement si quelqu'un regarde) ----
  let statsTimer = null;
  const statsRoom = () => io.sockets.adapter.rooms.get('stats')?.size || 0;
  const tickStats = async () => {
    if (!statsRoom()) { clearInterval(statsTimer); statsTimer = null; return; }
    try { io.to('stats').emit('system:stats', await liveStats()); } catch { /* ignore */ }
  };

  // ---- Diffusion des événements serveur ----
  const toPerm = (perm, evt, data) => {
    for (const s of io.sockets.sockets.values()) if (!perm || s.data.session.permissions.includes(perm)) s.emit(evt, data);
  };
  confirmations.on((evt, data) => {
    if (evt === 'request') {
      toPerm(data.permission, 'confirm:request', data);
      ctx.desktop?.notify?.('Confirmation requise', data.summary, { confirmId: data.id });
    } else toPerm(null, 'confirm:resolved', data);
  });
  pairing.on((evt, data) => {
    io.to('pc').emit(`pairing:${evt}`, data);
    if (evt === 'request') ctx.desktop?.notify?.('Demande d\'appairage', `${data.deviceName} — code ${data.verification}`, { pairing: data.id, show: true });
  });
  vision.on('event', (name, data) => {
    if (name === 'frame') {
      const f = data.frame;
      io.to('vision').emit('vision:frame', { image: f.buffer, width: f.width, height: f.height, region: f.region, masked: f.masked, ts: f.ts });
    } else toPerm('remote', `vision:${name}`, data);
  });
  audit.onEntry((entry) => toPerm(null, 'activity', entry));
  tasks.on((evt, data) => toPerm('automation', `automation:${evt}`, data));
  auth.onRevoke((deviceId) => {
    for (const s of io.sockets.sockets.values()) {
      if (s.data.session.deviceId === deviceId) { s.emit('auth:revoked'); s.disconnect(true); }
    }
  });

  io.on('connection', (socket) => {
    const session = socket.data.session;
    session.sockets += 1;
    socket.join('clients');
    if (session.kind === 'pc') socket.join('pc');
    const can = (perm) => session.permissions.includes(perm);
    const deny = (cb, msg = 'Permission refusée') => typeof cb === 'function' && cb({ ok: false, error: msg });
    const emit = (evt, data) => io.to('clients').emit(evt, data); // la conversation est visible sur tous les appareils
    socket.on('vision:subscribe', () => { if (can('remote')) socket.join('vision'); });
    socket.on('vision:unsubscribe', () => socket.leave('vision'));
    socket.emit('hello', { device: { id: session.deviceId, name: session.deviceName, kind: session.kind, permissions: session.permissions }, pendingConfirmations: confirmations.list(), assistant: settings.get('assistant').name });

    // ---- Conversation ----
    socket.on('chat:send', async (payload, cb) => {
      if (!can('chat')) return deny(cb);
      const text = String(payload?.text || '').slice(0, 8000);
      const images = Array.isArray(payload?.images) ? payload.images.slice(0, 4).filter((i) => /^image\/(png|jpe?g|webp|gif)$/.test(i?.mime) && typeof i.base64 === 'string' && i.base64.length < 8_000_000) : [];
      if (!text.trim() && !images.length) return deny(cb, 'Message vide');
      cb?.({ ok: true });
      const voice = payload?.voice === true;
      // Les commandes vocales sont regroupées dans le « Journal vocal » du jour
      const conversationId = voice && payload?.daily !== false ? jarvis.dailyConversation(emit).id : payload?.conversationId;
      await jarvis.handle({ conversationId, text, images, session, emit, voice });
    });
    socket.on('chat:stop', ({ conversationId } = {}, cb) => {
      confirmations.list().forEach((c) => { if (c.origin === 'ai') confirmations.resolve(c.id, false, session.deviceId, 'cancelled'); });
      cb?.({ ok: jarvis.stop(conversationId) });
    });

    // ---- Confirmations ----
    socket.on('confirm:respond', ({ id, approved } = {}, cb) => {
      const pending = confirmations.list().find((c) => c.id === id);
      if (!pending) return deny(cb, 'Demande expirée');
      if (pending.permission && !can(pending.permission)) return deny(cb);
      cb?.({ ok: confirmations.resolve(id, approved === true, session.deviceId) });
    });

    // ---- Statistiques ----
    socket.on('system:subscribe', async () => {
      if (!can('system')) return;
      socket.join('stats');
      if (!statsTimer) { statsTimer = setInterval(tickStats, 2000); }
      try { socket.emit('system:stats', await liveStats()); } catch { /* ignore */ }
    });
    socket.on('system:unsubscribe', () => socket.leave('stats'));

    // ---- Écran distant ----
    let stream = null;
    const stopStream = () => { stream?.stop(); stream = null; socket.emit('screen:stopped'); };
    vision.stopHooks.add(stopStream);
    socket.on('disconnect', () => vision.stopHooks.delete(stopStream));
    socket.on('screen:start', (opts = {}, cb) => {
      if (!can('remote')) return deny(cb);
      if (opts.vision === true && !vision.authorized) return deny(cb, 'Activez d\'abord la vision (autorisation explicite)');
      if (opts.vision === true) { vision.mode = 'stream'; vision.emitEvent('state', vision.status()); }
      const def = settings.get('remote');
      const o = {
        quality: clamp(opts.quality ?? def.quality, 20, 90), maxWidth: clamp(opts.maxWidth ?? def.maxWidth, 480, 2560),
        fps: clamp(opts.fps ?? def.fps, 1, 20), monitor: clamp(opts.monitor ?? def.monitor, 0, 8),
      };
      if (!stream) {
        stream = new ScreenStream(socket, o);
        audit.log({ action: 'remote.screen_start', origin: 'user', deviceId: session.deviceId });
      } else stream.update(o);
      stream.start();
      cb?.({ ok: true, options: o });
    });
    socket.on('screen:update', (opts = {}) => stream?.update({
      ...(opts.quality ? { quality: clamp(opts.quality, 20, 90) } : {}), ...(opts.maxWidth ? { maxWidth: clamp(opts.maxWidth, 480, 2560) } : {}),
      ...(opts.fps ? { fps: clamp(opts.fps, 1, 20) } : {}), ...(opts.monitor !== undefined ? { monitor: clamp(opts.monitor, 0, 8) } : {}),
    }));
    socket.on('screen:monitors', async (_p, cb) => {
      if (!can('remote')) return deny(cb);
      try { cb?.({ ok: true, monitors: await getAgents().capture.send('screens', {}, 10_000) }); } catch (e) { cb?.({ ok: false, error: e.message }); }
    });
    socket.on('screen:ack', () => stream?.ack());
    socket.on('screen:stop', () => { stream?.stop(); stream = null; if (vision.mode === 'stream') { vision.mode = 'off'; vision.emitEvent('state', vision.status()); } });

    // ---- Souris / clavier ----
    let inputCount = 0;
    let inputWindow = Date.now();
    let lastInputLog = 0;
    socket.on('input', async (evt, cb) => {
      if (!can('remote')) return deny(cb);
      if (Date.now() - inputWindow > 1000) { inputWindow = Date.now(); inputCount = 0; }
      if (++inputCount > 120) return deny(cb, 'Trop d\'événements');
      try {
        await handleInput(evt || {});
        if (['type', 'key'].includes(evt.type) || Date.now() - lastInputLog > 60_000) {
          lastInputLog = Date.now();
          audit.log({ action: `remote.${evt.type}`, origin: 'user', deviceId: session.deviceId, details: evt.type === 'key' ? evt.combo : evt.type === 'type' ? `${String(evt.text).length} caractères` : null });
        }
        cb?.({ ok: true });
      } catch (e) {
        cb?.({ ok: false, error: e.message });
      }
    });

    socket.on('disconnect', () => {
      session.sockets = Math.max(0, session.sockets - 1);
      stream?.stop();
    });
  });
}

function clamp(v, min, max) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : min;
}
