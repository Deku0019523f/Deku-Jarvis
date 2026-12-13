import { AnimatePresence, motion } from 'framer-motion';
import { Loader2, X } from 'lucide-react';
import type { ButtonHTMLAttributes, ReactNode } from 'react';

type Variant = 'primary' | 'ghost' | 'danger' | 'outline' | 'subtle';

export function Button({ variant = 'primary', loading, icon, className = '', children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; loading?: boolean; icon?: ReactNode }) {
  const styles: Record<Variant, string> = {
    primary: 'bg-volt text-white hover:bg-volt-2 shadow-[0_0_24px_-8px_rgba(29,107,255,.9)]',
    outline: 'border border-line-2 text-ink hover:border-volt hover:text-white',
    ghost: 'text-mute hover:text-ink hover:bg-white/5',
    subtle: 'bg-panel-2 border border-line text-ink hover:border-line-2',
    danger: 'bg-danger/15 text-danger border border-danger/40 hover:bg-danger/25',
  };
  return (
    <button
      {...rest}
      disabled={rest.disabled || loading}
      className={`inline-flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium transition-colors disabled:opacity-45 disabled:pointer-events-none select-none ${styles[variant]} ${className}`}
    >
      {loading ? <Loader2 className="size-4 animate-spin" /> : icon}
      {children}
    </button>
  );
}

export function IconButton({ label, children, active, className = '', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; active?: boolean }) {
  return (
    <button
      aria-label={label}
      title={label}
      {...rest}
      className={`inline-flex size-10 items-center justify-center rounded-xl border transition-colors disabled:opacity-40 ${active ? 'border-volt bg-volt/15 text-cyan' : 'border-line bg-panel-2 text-mute hover:text-ink hover:border-line-2'} ${className}`}
    >
      {children}
    </button>
  );
}

export function Card({ title, action, children, className = '', glow }: { title?: ReactNode; action?: ReactNode; children: ReactNode; className?: string; glow?: boolean }) {
  return (
    <section className={`panel ${glow ? 'panel-glow' : ''} p-4 sm:p-5 ${className}`}>
      {(title || action) && (
        <header className="mb-3 flex items-center justify-between gap-3">
          {title && <h2 className="label">{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="font-display text-2xl font-semibold tracking-wide text-white sm:text-[28px]">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-mute">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Spinner({ className = '' }: { className?: string }) {
  return <Loader2 className={`size-5 animate-spin text-cyan ${className}`} />;
}

export function Empty({ icon, title, children }: { icon?: ReactNode; title: string; children?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 py-10 text-center">
      {icon && <div className="text-dim">{icon}</div>}
      <p className="font-display text-ink">{title}</p>
      {children && <div className="max-w-sm text-sm text-mute">{children}</div>}
    </div>
  );
}

export function Toggle({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <label className={`flex cursor-pointer items-start justify-between gap-4 py-2 ${disabled ? 'opacity-50' : ''}`}>
      <span>
        <span className="block text-sm text-ink">{label}</span>
        {hint && <span className="block text-xs text-mute">{hint}</span>}
      </span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={`relative mt-0.5 h-6 w-11 shrink-0 rounded-full border transition-colors ${checked ? 'border-volt bg-volt' : 'border-line-2 bg-abyss'}`}
      >
        <span className={`absolute top-0.5 size-[18px] rounded-full bg-white transition-all ${checked ? 'left-[22px]' : 'left-0.5'}`} />
      </button>
    </label>
  );
}

export function Field({ label, hint, children }: { label: ReactNode; hint?: ReactNode; children: ReactNode }) {
  return (
    <label className="block">
      <span className="label mb-1.5 block">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-xs text-mute">{hint}</span>}
    </label>
  );
}

export function Modal({ open, onClose, title, children, footer, wide }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; footer?: ReactNode; wide?: boolean }) {
  return (
    <AnimatePresence>
      {open && (
        <motion.div className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 p-0 backdrop-blur-sm sm:items-center sm:p-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
          <motion.div
            initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} transition={{ type: 'spring', damping: 28, stiffness: 320 }}
            className={`panel panel-glow safe-bottom flex max-h-[92vh] w-full flex-col rounded-b-none sm:rounded-2xl ${wide ? 'sm:max-w-2xl' : 'sm:max-w-md'}`}
          >
            <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
              <h3 className="font-display text-lg text-white">{title}</h3>
              <button onClick={onClose} className="rounded-lg p-1 text-mute hover:text-ink" aria-label="Fermer"><X className="size-5" /></button>
            </div>
            <div className="scroll-thin overflow-y-auto px-5 py-4">{children}</div>
            {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3.5">{footer}</div>}
          </motion.div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

export function Badge({ tone = 'mute', children }: { tone?: 'ok' | 'warn' | 'danger' | 'volt' | 'mute' | 'cyan'; children: ReactNode }) {
  const t = {
    ok: 'text-ok border-ok/30 bg-ok/10', warn: 'text-warn border-warn/30 bg-warn/10', danger: 'text-danger border-danger/30 bg-danger/10',
    volt: 'text-volt-2 border-volt/40 bg-volt/10', mute: 'text-mute border-line-2 bg-white/[.02]', cyan: 'text-cyan border-cyan/30 bg-cyan/10',
  }[tone];
  return <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${t}`}>{children}</span>;
}

export function Tabs<T extends string>({ value, onChange, items }: { value: T; onChange: (v: T) => void; items: { id: T; label: string; icon?: ReactNode }[] }) {
  return (
    <div className="scroll-thin -mx-1 mb-4 flex gap-1 overflow-x-auto px-1 pb-1">
      {items.map((it) => (
        <button key={it.id} onClick={() => onChange(it.id)}
          className={`flex shrink-0 items-center gap-2 rounded-xl border px-3.5 py-2 text-sm transition-colors ${value === it.id ? 'border-volt bg-volt/15 text-white' : 'border-line text-mute hover:text-ink'}`}>
          {it.icon}{it.label}
        </button>
      ))}
    </div>
  );
}
