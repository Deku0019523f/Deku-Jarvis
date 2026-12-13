import { motion } from 'framer-motion';

/** Emblème animé de Jarvis. state change l'intensité : veille, écoute, réflexion, parole. */
export function Reactor({ size = 120, state = 'idle' }: { size?: number; state?: 'idle' | 'listening' | 'thinking' | 'speaking' | 'offline' }) {
  const color = state === 'offline' ? '#4a6280' : state === 'listening' ? '#00e5ff' : '#1d6bff';
  const speed = state === 'thinking' ? 3 : state === 'listening' ? 6 : 18;
  return (
    <div className="relative" style={{ width: size, height: size }} aria-hidden>
      <div className="absolute inset-[22%] rounded-full blur-xl transition-opacity duration-500" style={{ background: state === 'offline' ? 'transparent' : 'rgba(0,229,255,.35)', opacity: state === 'idle' ? 0.55 : 1 }} />
      <motion.svg viewBox="0 0 100 100" className="absolute inset-0" animate={{ rotate: 360 }} transition={{ duration: speed, repeat: Infinity, ease: 'linear' }}>
        {Array.from({ length: 10 }).map((_, i) => {
          const a0 = (i * 36 + 4) * (Math.PI / 180);
          const a1 = (i * 36 + 30) * (Math.PI / 180);
          const r = 46;
          return <path key={i} d={`M ${50 + r * Math.cos(a0)} ${50 + r * Math.sin(a0)} A ${r} ${r} 0 0 1 ${50 + r * Math.cos(a1)} ${50 + r * Math.sin(a1)}`} stroke={color} strokeWidth="4" fill="none" strokeLinecap="round" />;
        })}
      </motion.svg>
      <motion.svg viewBox="0 0 100 100" className="absolute inset-0" animate={{ rotate: -360 }} transition={{ duration: speed * 1.6, repeat: Infinity, ease: 'linear' }}>
        <circle cx="50" cy="50" r="33" stroke={state === 'offline' ? '#4a6280' : '#00e5ff'} strokeOpacity=".85" strokeWidth="2" fill="none" strokeDasharray="4 6" />
      </motion.svg>
      <svg viewBox="0 0 100 100" className="absolute inset-0">
        <polygon points="50,27 70,61 30,61" stroke={color} strokeWidth="2.5" fill="none" strokeLinejoin="round" />
        <motion.circle cx="50" cy="50" r="9" fill={state === 'offline' ? '#22344d' : '#dcf9ff'}
          animate={state === 'speaking' || state === 'listening' ? { r: [8, 11, 8] } : { r: 9 }}
          transition={{ duration: state === 'listening' ? 0.9 : 0.6, repeat: Infinity }} />
      </svg>
    </div>
  );
}

export function Logo({ compact }: { compact?: boolean }) {
  return (
    <div className="flex items-center gap-3">
      <Reactor size={compact ? 30 : 38} />
      {!compact && (
        <div className="leading-none">
          <div className="font-logo text-[15px] font-bold tracking-[.18em] text-white">DEKU <span className="text-cyan glow-text">JARVIS</span></div>
          <div className="mt-1 text-[10px] tracking-[.3em] text-dim">CENTRE DE CONTRÔLE</div>
        </div>
      )}
    </div>
  );
}
