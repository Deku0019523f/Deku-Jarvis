import { useEffect, useState } from 'react';
import { getSocket } from '../services/socket';

export type Stats = {
  ts: number;
  cpu: number;
  memory: { total: number; used: number; percent: number };
  disks: { drive: string; label?: string; total: number; free: number }[];
  battery: { percent: number; charging: boolean; minutesLeft?: number } | null;
  temperature: number | null;
  uptime: number;
};

/** S'abonne aux statistiques temps réel (le serveur n'échantillonne que s'il y a un abonné). */
export function useStats(enabled = true) {
  const [stats, setStats] = useState<Stats | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  useEffect(() => {
    if (!enabled) return;
    const s = getSocket();
    const on = (st: Stats) => {
      setStats(st);
      setHistory((h) => [...h.slice(-39), st.cpu]);
    };
    const sub = () => s.emit('system:subscribe');
    s.on('system:stats', on);
    s.on('connect', sub);
    if (s.connected) sub();
    return () => { s.off('system:stats', on); s.off('connect', sub); s.emit('system:unsubscribe'); };
  }, [enabled]);
  return { stats, history };
}

export function usePhoneBattery() {
  const [b, setB] = useState<{ level: number; charging: boolean } | null>(null);
  useEffect(() => {
    const nav = navigator as any;
    if (!nav.getBattery) return;
    let bat: any;
    const upd = () => setB({ level: Math.round(bat.level * 100), charging: bat.charging });
    nav.getBattery().then((x: any) => { bat = x; upd(); bat.addEventListener('levelchange', upd); bat.addEventListener('chargingchange', upd); }).catch(() => {});
    return () => { bat?.removeEventListener('levelchange', upd); bat?.removeEventListener('chargingchange', upd); };
  }, []);
  return b;
}
