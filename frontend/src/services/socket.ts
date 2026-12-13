// Connexion Socket.IO unique, authentifiée par le jeton de session.
import { io, Socket } from 'socket.io-client';
import { getSessionToken, refreshSession } from './auth';

let socket: Socket | null = null;

export function getSocket(): Socket {
  if (socket) return socket;
  socket = io({
    path: `${location.pathname.replace(/[^/]*$/, '')}socket.io`.replace(/\/+/g, '/'),
    auth: (cb) => { refreshSession().finally(() => cb({ token: getSessionToken() })); },
    transports: ['websocket', 'polling'],
    reconnectionDelay: 800,
    reconnectionDelayMax: 5000,
  });
  // Un refus d'authentification est définitif pour Socket.IO (pas de reconnexion auto) : on renouvelle la session puis on relance.
  let retry: number | null = null;
  const reconnectLater = (ms: number) => {
    if (retry) return;
    retry = window.setTimeout(() => { retry = null; if (socket && !socket.connected) socket.connect(); }, ms);
  };
  socket.on('connect_error', () => { if (socket && !socket.active) reconnectLater(1500); });
  socket.on('disconnect', (reason) => { if (reason === 'io server disconnect') reconnectLater(1000); });
  const wake = () => { if (document.visibilityState !== 'hidden' && socket && !socket.connected) socket.connect(); };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  return socket;
}

export function closeSocket() {
  socket?.disconnect();
  socket = null;
}

export function emitAck<T = any>(event: string, payload?: unknown, timeoutMs = 15000): Promise<T> {
  return new Promise((resolve, reject) => {
    getSocket().timeout(timeoutMs).emit(event, payload, (err: Error | null, res: any) => {
      if (err) return reject(new Error('Pas de réponse du PC'));
      if (res && res.ok === false) return reject(new Error(res.error || 'Refusé'));
      resolve(res);
    });
  });
}
