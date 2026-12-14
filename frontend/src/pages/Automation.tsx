import { useEffect, useMemo, useState } from 'react';
import { Workflow, Plus, Play, Pencil, Trash2, Clock, TerminalSquare, History, ArrowUp, ArrowDown, X, ShieldCheck, ShieldAlert, Loader2 } from 'lucide-react';
import { PageHeader, Card, Button, IconButton, Spinner, Empty, Tabs, Modal, Field, Badge, Toggle } from '../components/ui';
import { api, timeAgo, ApiError } from '../services/api';
import { getSocket } from '../services/socket';
import { useApp, useTool } from '../hooks/useApp';

type ToolInfo = { name: string; description: string; permission: string; risk: string; parameters?: { properties?: Record<string, any>; required?: string[] } };
type Step = { type: 'tool' | 'script' | 'ai' | 'delay'; tool?: string; args?: Record<string, any>; script?: string; params?: Record<string, any>; prompt?: string; seconds?: number; continueOnError?: boolean };
type Schedule = { type: 'manual' | 'once' | 'interval' | 'daily' | 'weekly'; datetime?: string; minutes?: number; time?: string; days?: number[] } | null;
type Automation = { id: number; name: string; description: string; steps: Step[]; schedule: Schedule; enabled: boolean; running: boolean; last_run_at: number | null; next_run_at: number | null };
type Run = { id: number; automation_id: number; trigger: string; status: string; output: string | null; started_at: number; finished_at: number | null };
type ScriptParam = { name: string; type: 'string' | 'number' | 'boolean' | 'path'; required?: boolean; description?: string };
type Script = { id: number; name: string; description: string; body: string; params: ScriptParam[]; auto_approve: boolean };

const DAYS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const STATUS: Record<string, { tone: any; label: string }> = { success: { tone: 'ok', label: 'réussie' }, failed: { tone: 'danger', label: 'échec' }, partial: { tone: 'warn', label: 'partielle' }, running: { tone: 'cyan', label: 'en cours' } };

function scheduleText(s: Schedule) {
  if (!s || s.type === 'manual') return 'Manuelle';
  if (s.type === 'once') return `Une fois, le ${new Date(s.datetime || '').toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}`;
  if (s.type === 'interval') return `Toutes les ${s.minutes} min`;
  if (s.type === 'daily') return `Chaque jour à ${s.time}`;
  return `${(s.days || []).map((d) => DAYS[d]).join(', ')} à ${s.time}`;
}

/** Formulaire généré à partir du schéma de paramètres d'un outil. */
function ArgsForm({ schema, value, onChange }: { schema?: ToolInfo['parameters']; value: Record<string, any>; onChange: (v: Record<string, any>) => void }) {
  const props = Object.entries(schema?.properties || {});
  if (!props.length) return <p className="text-xs text-dim">Aucun paramètre.</p>;
  return (
    <div className="grid gap-2 sm:grid-cols-2">
      {props.map(([k, p]) => {
        const label = `${k}${schema?.required?.includes(k) ? ' *' : ''}`;
        const set = (v: any) => { const n = { ...value }; if (v === '' || v === undefined) delete n[k]; else n[k] = v; onChange(n); };
        if (p.enum) return <Field key={k} label={label} hint={p.description}><select className="input" value={value[k] ?? ''} onChange={(e) => set(e.target.value)}><option value="">—</option>{p.enum.map((o: string) => <option key={o}>{o}</option>)}</select></Field>;
        if (p.type === 'boolean') return <div key={k} className="pt-5"><Toggle label={k} hint={p.description} checked={Boolean(value[k])} onChange={set} /></div>;
        if (p.type === 'integer' || p.type === 'number') return <Field key={k} label={label} hint={p.description}><input className="input" inputMode="numeric" value={value[k] ?? ''} onChange={(e) => set(e.target.value === '' ? '' : Number(e.target.value))} /></Field>;
        if (p.type === 'array') return <Field key={k} label={label} hint={`${p.description || ''} (séparés par des virgules)`}><input className="input" value={(value[k] || []).join(', ')} onChange={(e) => set(e.target.value ? e.target.value.split(',').map((x) => x.trim()).filter(Boolean) : '')} /></Field>;
        if (p.type === 'object') return <Field key={k} label={label} hint="JSON"><input className="input font-mono text-xs" defaultValue={value[k] ? JSON.stringify(value[k]) : ''} onBlur={(e) => { try { set(e.target.value ? JSON.parse(e.target.value) : ''); } catch { /* ignoré */ } }} /></Field>;
        return <Field key={k} label={label} hint={p.description}><input className="input" value={value[k] ?? ''} onChange={(e) => set(e.target.value)} /></Field>;
      })}
    </div>
  );
}

function ScriptParamsForm({ script, value, onChange }: { script?: Script; value: Record<string, any>; onChange: (v: Record<string, any>) => void }) {
  if (!script?.params.length) return null;
  const schema = { properties: Object.fromEntries(script.params.map((p) => [p.name, { type: p.type === 'path' ? 'string' : p.type, description: p.description }])), required: script.params.filter((p) => p.required).map((p) => p.name) };
  return <ArgsForm schema={schema} value={value} onChange={onChange} />;
}

// ======================= Automatisations =======================
function AutomationsTab({ tools, scripts }: { tools: ToolInfo[]; scripts: Script[] }) {
  const { toast, confirm } = useApp();
  const [items, setItems] = useState<Automation[] | null>(null);
  const [edit, setEdit] = useState<Partial<Automation> & { steps: Step[] } | null>(null);
  const [runsOf, setRunsOf] = useState<Automation | null>(null);
  const [runs, setRuns] = useState<Run[]>([]);
  const [saving, setSaving] = useState(false);

  const load = () => api<{ automations: Automation[] }>('/automations').then((r) => setItems(r.automations)).catch((e) => { toast(e.message, 'error'); setItems([]); });
  useEffect(() => {
    load();
    const s = getSocket();
    const on = () => load();
    s.on('automation:changed', on); s.on('automation:run', on);
    return () => { s.off('automation:changed', on); s.off('automation:run', on); };
  }, []); // eslint-disable-line

  const loadRuns = (a: Automation) => api<{ runs: Run[] }>(`/automations/runs?id=${a.id}`).then((r) => setRuns(r.runs)).catch(() => setRuns([]));
  useEffect(() => { if (runsOf) loadRuns(runsOf); }, [runsOf, items]); // eslint-disable-line

  const save = async () => {
    if (!edit) return;
    const sensitive = edit.steps.filter((s) => s.type === 'script' || (s.type === 'tool' && tools.find((t) => t.name === s.tool)?.risk !== 'read'));
    const ok = await confirm({
      title: 'Autoriser cette automatisation',
      message: <>Ces étapes s'exécuteront <b>sans nouvelle confirmation</b> à chaque déclenchement{sensitive.length ? <> (dont {sensitive.length} action(s) qui modifient le PC)</> : null}. Continuer ?</>,
      confirmLabel: 'Autoriser et enregistrer',
    });
    if (!ok) return;
    setSaving(true);
    try {
      const body = { name: edit.name?.trim(), description: edit.description || '', steps: edit.steps, schedule: edit.schedule?.type === 'manual' ? null : edit.schedule, enabled: edit.enabled ?? true, confirmed: true };
      await api(edit.id ? `/automations/${edit.id}` : '/automations', { method: edit.id ? 'PUT' : 'POST', body });
      toast('Automatisation enregistrée', 'ok');
      setEdit(null);
      load();
    } catch (e: any) { toast(e.message, 'error'); }
    setSaving(false);
  };

  const run = async (a: Automation) => {
    try { await api(`/automations/${a.id}/run`, { method: 'POST' }); toast(`« ${a.name} » lancée`, 'ok'); load(); } catch (e: any) { toast(e.message, 'error'); }
  };
  const del = async (a: Automation) => {
    if (!(await confirm({ title: 'Supprimer', message: `Supprimer l'automatisation « ${a.name} » ?`, danger: true, confirmLabel: 'Supprimer' }))) return;
    try { await api(`/automations/${a.id}`, { method: 'DELETE' }); load(); } catch (e: any) { toast(e.message, 'error'); }
  };
  const toggle = async (a: Automation) => {
    try { await api(`/automations/${a.id}`, { method: 'PUT', body: { enabled: !a.enabled } }); load(); } catch (e: any) { toast(e.message, 'error'); }
  };

  const setStep = (i: number, patch: Partial<Step>) => edit && setEdit({ ...edit, steps: edit.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const moveStep = (i: number, d: number) => {
    if (!edit) return;
    const st = edit.steps.slice();
    const j = i + d;
    if (j < 0 || j >= st.length) return;
    [st[i], st[j]] = [st[j], st[i]];
    setEdit({ ...edit, steps: st });
  };
  const usableTools = tools.filter((t) => t.name !== 'run_powershell' && t.permission !== 'automation');
  const sched = edit?.schedule || { type: 'manual' as const };
  const valid = edit && edit.name?.trim() && edit.steps.length > 0 && edit.steps.every((s) =>
    (s.type === 'tool' && s.tool) || (s.type === 'script' && s.script) || (s.type === 'ai' && s.prompt?.trim()) || (s.type === 'delay' && Number(s.seconds) > 0 && Number(s.seconds) <= 3600));

  return (
    <Card title="Automatisations" action={<Button icon={<Plus className="size-4" />} onClick={() => setEdit({ name: '', description: '', steps: [{ type: 'tool', args: {} }], schedule: { type: 'manual' }, enabled: true })}>Créer</Button>}>
      <p className="-mt-1 mb-3 text-xs text-mute">Enchaînez des actions et déclenchez-les à la main, à heure fixe, ou en demandant à Jarvis (« lance ma routine du matin »).</p>
      {!items ? <div className="flex justify-center py-10"><Spinner /></div> : items.length === 0 ? (
        <Empty icon={<Workflow className="size-8" />} title="Aucune automatisation">Exemple : chaque jour à 8 h, ouvrir VS Code, lancer le projet et afficher l'état du PC.</Empty>
      ) : (
        <ul className="grid gap-2 md:grid-cols-2">
          {items.map((a) => (
            <li key={a.id} className="rounded-xl border border-line bg-abyss/60 p-3">
              <div className="flex items-start gap-2">
                <Workflow className="mt-0.5 size-5 shrink-0 text-cyan" />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 font-display text-white">{a.name}{a.running && <Loader2 className="size-4 animate-spin text-cyan" />}</div>
                  {a.description && <div className="text-xs text-mute">{a.description}</div>}
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <Badge tone={a.enabled ? 'volt' : 'mute'}><Clock className="mr-1 inline size-3" />{scheduleText(a.schedule)}</Badge>
                    <Badge>{a.steps.length} étape(s)</Badge>
                  </div>
                  <div className="mt-1.5 text-[11px] text-dim">Dernière : {timeAgo(a.last_run_at)}{a.next_run_at && a.enabled ? ` · Prochaine : ${new Date(a.next_run_at).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</div>
                </div>
                <Toggle label="" checked={a.enabled} onChange={() => toggle(a)} />
              </div>
              <div className="mt-3 flex gap-1.5">
                <Button className="flex-1" disabled={a.running} icon={<Play className="size-4" />} onClick={() => run(a)}>Lancer</Button>
                <IconButton label="Historique" onClick={() => setRunsOf(a)}><History className="size-4" /></IconButton>
                <IconButton label="Modifier" onClick={() => setEdit({ ...a, schedule: a.schedule || { type: 'manual' } })}><Pencil className="size-4" /></IconButton>
                <IconButton label="Supprimer" onClick={() => del(a)}><Trash2 className="size-4" /></IconButton>
              </div>
            </li>
          ))}
        </ul>
      )}

      {/* Éditeur */}
      <Modal wide open={Boolean(edit)} onClose={() => setEdit(null)} title={edit?.id ? 'Modifier l\'automatisation' : 'Nouvelle automatisation'}
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Annuler</Button><Button loading={saving} disabled={!valid} onClick={save}>Enregistrer</Button></>}>
        {edit && (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Nom"><input className="input" maxLength={80} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Routine du matin" /></Field>
              <Field label="Description"><input className="input" maxLength={500} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
            </div>
            <div>
              <div className="label mb-2">Déclenchement</div>
              <div className="flex flex-wrap gap-1.5">
                {(['manual', 'once', 'interval', 'daily', 'weekly'] as const).map((t) => (
                  <button key={t} onClick={() => setEdit({ ...edit, schedule: { type: t, time: sched.time || '08:00', minutes: sched.minutes || 60, days: sched.days || [1, 2, 3, 4, 5], datetime: sched.datetime || '' } })}
                    className={`rounded-lg border px-3 py-1.5 text-xs ${sched.type === t ? 'border-volt bg-volt/15 text-white' : 'border-line text-mute'}`}>
                    {{ manual: 'Manuel', once: 'Une fois', interval: 'Intervalle', daily: 'Quotidien', weekly: 'Hebdomadaire' }[t]}
                  </button>
                ))}
              </div>
              <div className="mt-2 flex flex-wrap items-end gap-3">
                {sched.type === 'once' && <Field label="Date et heure"><input type="datetime-local" className="input" value={sched.datetime} onChange={(e) => setEdit({ ...edit, schedule: { ...sched, datetime: e.target.value } })} /></Field>}
                {sched.type === 'interval' && <Field label="Toutes les (minutes)"><input className="input w-32" inputMode="numeric" value={sched.minutes} onChange={(e) => setEdit({ ...edit, schedule: { ...sched, minutes: Math.max(1, Number(e.target.value.replace(/\D/g, '')) || 1) } })} /></Field>}
                {(sched.type === 'daily' || sched.type === 'weekly') && <Field label="Heure"><input type="time" className="input" value={sched.time} onChange={(e) => setEdit({ ...edit, schedule: { ...sched, time: e.target.value } })} /></Field>}
                {sched.type === 'weekly' && (
                  <div className="flex gap-1">
                    {DAYS.map((d, i) => (
                      <button key={d} onClick={() => setEdit({ ...edit, schedule: { ...sched, days: sched.days?.includes(i) ? sched.days.filter((x) => x !== i) : [...(sched.days || []), i] } })}
                        className={`size-9 rounded-lg border text-xs ${sched.days?.includes(i) ? 'border-volt bg-volt/20 text-white' : 'border-line text-mute'}`}>{d}</button>
                    ))}
                  </div>
                )}
              </div>
              {sched.type !== 'manual' && <p className="mt-1.5 text-[11px] text-dim">Les tâches planifiées s'exécutent tant que DEKU JARVIS tourne sur le PC.</p>}
            </div>

            <div>
              <div className="label mb-2">Étapes</div>
              <ol className="space-y-2">
                {edit.steps.map((s, i) => {
                  const t = tools.find((x) => x.name === s.tool);
                  return (
                    <li key={i} className="rounded-xl border border-line bg-abyss/70 p-3">
                      <div className="flex items-center gap-2">
                        <span className="flex size-6 items-center justify-center rounded-full bg-volt/20 font-mono text-xs text-volt-2">{i + 1}</span>
                        <select className="input !w-auto !py-1.5 text-sm" value={s.type} onChange={(e) => setStep(i, { type: e.target.value as Step['type'] })}>
                          <option value="tool">Action</option><option value="script">Script</option><option value="ai">Consigne à Jarvis</option><option value="delay">Pause</option>
                        </select>
                        <div className="flex-1" />
                        <IconButton label="Monter" onClick={() => moveStep(i, -1)}><ArrowUp className="size-4" /></IconButton>
                        <IconButton label="Descendre" onClick={() => moveStep(i, 1)}><ArrowDown className="size-4" /></IconButton>
                        <IconButton label="Retirer" onClick={() => setEdit({ ...edit, steps: edit.steps.filter((_, j) => j !== i) })}><X className="size-4" /></IconButton>
                      </div>
                      <div className="mt-2 space-y-2">
                        {s.type === 'tool' && (<>
                          <select className="input" value={s.tool || ''} onChange={(e) => setStep(i, { tool: e.target.value, args: {} })}>
                            <option value="">Choisir une action…</option>
                            {usableTools.map((x) => <option key={x.name} value={x.name}>{x.name} — {x.description.slice(0, 70)}</option>)}
                          </select>
                          {t && <ArgsForm schema={t.parameters} value={s.args || {}} onChange={(args) => setStep(i, { args })} />}
                        </>)}
                        {s.type === 'script' && (<>
                          <select className="input" value={s.script || ''} onChange={(e) => setStep(i, { script: e.target.value, params: {} })}>
                            <option value="">Choisir un script…</option>
                            {scripts.map((x) => <option key={x.id} value={x.name}>{x.name} — {x.description}</option>)}
                          </select>
                          <ScriptParamsForm script={scripts.find((x) => x.name === s.script)} value={s.params || {}} onChange={(params) => setStep(i, { params })} />
                        </>)}
                        {s.type === 'ai' && <textarea className="input min-h-20" maxLength={2000} placeholder="Ex. Résume l'état du PC et préviens-moi si le disque est presque plein." value={s.prompt || ''} onChange={(e) => setStep(i, { prompt: e.target.value })} />}
                        {s.type === 'delay' && <Field label="Secondes (1 à 3600)"><input className="input w-32" inputMode="numeric" value={s.seconds ?? ''} onChange={(e) => setStep(i, { seconds: Number(e.target.value.replace(/\D/g, '')) })} /></Field>}
                        <label className="flex items-center gap-2 text-xs text-mute"><input type="checkbox" checked={Boolean(s.continueOnError)} onChange={(e) => setStep(i, { continueOnError: e.target.checked })} />Continuer même si cette étape échoue</label>
                      </div>
                    </li>
                  );
                })}
              </ol>
              {edit.steps.length < 30 && <Button variant="ghost" className="mt-2" icon={<Plus className="size-4" />} onClick={() => setEdit({ ...edit, steps: [...edit.steps, { type: 'tool', args: {} }] })}>Ajouter une étape</Button>}
            </div>
          </div>
        )}
      </Modal>

      {/* Historique */}
      <Modal wide open={Boolean(runsOf)} onClose={() => setRunsOf(null)} title={`Exécutions — ${runsOf?.name || ''}`}>
        {runs.length === 0 ? <p className="py-6 text-center text-sm text-mute">Aucune exécution.</p> : (
          <ul className="space-y-2">
            {runs.map((r) => (
              <li key={r.id} className="rounded-xl border border-line p-3">
                <div className="flex items-center gap-2 text-sm">
                  <Badge tone={STATUS[r.status]?.tone || 'mute'}>{STATUS[r.status]?.label || r.status}</Badge>
                  <span className="text-mute">{new Date(r.started_at).toLocaleString('fr-FR')}</span>
                  <span className="text-dim">· {r.trigger === 'schedule' ? 'planifiée' : r.trigger === 'manual' ? 'manuelle' : r.trigger}</span>
                </div>
                {r.output && <pre className="scroll-thin mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] text-mute">{r.output}</pre>}
              </li>
            ))}
          </ul>
        )}
      </Modal>
    </Card>
  );
}

// ======================= Scripts =======================
const EMPTY_SCRIPT = { name: '', description: '', body: '', params: [] as ScriptParam[], auto_approve: false };

function ScriptsTab({ scripts, reload, rawAvailable }: { scripts: Script[] | null; reload: () => void; rawAvailable: boolean }) {
  const { toast, confirm } = useApp();
  const tool = useTool();
  const [runFor, setRunFor] = useState<Script | null>(null);
  const [params, setParams] = useState<Record<string, any>>({});
  const [output, setOutput] = useState<{ exitCode: number; output: string; error?: string; durationMs: number } | null>(null);
  const [running, setRunning] = useState(false);
  const [edit, setEdit] = useState<(typeof EMPTY_SCRIPT & { id?: number }) | null>(null);
  const [raw, setRaw] = useState('');

  const exec = async (name: string, args: Record<string, unknown>, label: string) => {
    setRunning(true); setOutput(null);
    try {
      const r = await tool(name, args, { title: 'Exécuter sur le PC', message: <>Exécuter <b>{label}</b> sur le PC ?</>, danger: name === 'run_powershell' });
      if (r) setOutput(r);
    } catch (e: any) { toast(e.message, 'error'); }
    setRunning(false);
  };

  const save = async () => {
    if (!edit) return;
    const ok = await confirm({
      title: 'Autoriser ce script',
      message: <>Ce code PowerShell pourra être exécuté par vous, par Jarvis et par les automatisations.{edit.auto_approve ? <> <b className="text-warn">Exécution sans confirmation activée.</b></> : null} Vérifiez son contenu avant de l'autoriser.</>,
      confirmLabel: 'Autoriser', danger: edit.auto_approve,
    });
    if (!ok) return;
    try {
      const body = { name: edit.name.trim(), description: edit.description, body: edit.body, params: edit.params, auto_approve: edit.auto_approve, confirmed: true };
      await api(edit.id ? `/scripts/${edit.id}` : '/scripts', { method: edit.id ? 'PUT' : 'POST', body });
      toast('Script enregistré', 'ok');
      setEdit(null);
      reload();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const del = async (s: Script) => {
    if (!(await confirm({ title: 'Supprimer le script', message: `Supprimer « ${s.name} » ?`, danger: true, confirmLabel: 'Supprimer' }))) return;
    try { await api(`/scripts/${s.id}`, { method: 'DELETE' }); reload(); } catch (e: any) { toast(e.message, 'error'); }
  };

  return (
    <div className="space-y-4">
      <Card title="Scripts autorisés" action={<Button icon={<Plus className="size-4" />} onClick={() => setEdit({ ...EMPTY_SCRIPT, params: [] })}>Nouveau</Button>}>
        <p className="-mt-1 mb-3 text-xs text-mute">Seuls ces scripts peuvent être lancés à distance ou par Jarvis. Les paramètres sont transmis sous forme de données (<code>$Params</code>), jamais insérés dans le code.</p>
        {!scripts ? <div className="flex justify-center py-10"><Spinner /></div> : scripts.length === 0 ? <Empty icon={<TerminalSquare className="size-8" />} title="Aucun script" /> : (
          <ul className="grid gap-2 md:grid-cols-2">
            {scripts.map((s) => (
              <li key={s.id} className="flex items-center gap-2 rounded-xl border border-line bg-abyss/60 px-3 py-2.5">
                {s.auto_approve ? <ShieldCheck className="size-4 shrink-0 text-ok" /> : <ShieldAlert className="size-4 shrink-0 text-warn" />}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-mono text-sm text-ink">{s.name}</div>
                  <div className="truncate text-xs text-mute">{s.description}</div>
                </div>
                <IconButton label="Exécuter" onClick={() => { setRunFor(s); setParams({}); setOutput(null); }}><Play className="size-4" /></IconButton>
                <IconButton label="Modifier" onClick={() => setEdit({ id: s.id, name: s.name, description: s.description, body: s.body, params: s.params, auto_approve: s.auto_approve })}><Pencil className="size-4" /></IconButton>
                <IconButton label="Supprimer" onClick={() => del(s)}><Trash2 className="size-4" /></IconButton>
              </li>
            ))}
          </ul>
        )}
        <p className="mt-3 flex items-center gap-3 text-[11px] text-dim"><span className="flex items-center gap-1"><ShieldCheck className="size-3 text-ok" />lecture seule, sans confirmation</span><span className="flex items-center gap-1"><ShieldAlert className="size-3 text-warn" />confirmation requise</span></p>
      </Card>

      {rawAvailable && (
        <Card title="Commande PowerShell libre">
          <p className="-mt-1 mb-3 text-xs text-warn">Activée dans les paramètres de sécurité. Chaque commande demande une confirmation.</p>
          <div className="flex gap-2">
            <input className="input flex-1 font-mono text-sm" value={raw} onChange={(e) => setRaw(e.target.value)} placeholder="Get-Date" />
            <Button loading={running} disabled={!raw.trim()} onClick={() => { setRunFor(null); exec('run_powershell', { command: raw }, raw); }}>Exécuter</Button>
          </div>
          {!runFor && output && <OutputBox o={output} />}
        </Card>
      )}

      <Modal wide open={Boolean(runFor)} onClose={() => setRunFor(null)} title={`Exécuter « ${runFor?.name || ''} »`}
        footer={<><Button variant="ghost" onClick={() => setRunFor(null)}>Fermer</Button><Button loading={running} icon={<Play className="size-4" />} onClick={() => runFor && exec('run_script', { name: runFor.name, params }, runFor.name)}>Exécuter</Button></>}>
        {runFor && (
          <div className="space-y-3">
            <p className="text-sm text-mute">{runFor.description}</p>
            <ScriptParamsForm script={runFor} value={params} onChange={setParams} />
            {running && <div className="flex items-center gap-2 text-sm text-mute"><Spinner className="size-4" />Exécution sur le PC…</div>}
            {output && <OutputBox o={output} />}
          </div>
        )}
      </Modal>

      <Modal wide open={Boolean(edit)} onClose={() => setEdit(null)} title={edit?.id ? 'Modifier le script' : 'Nouveau script'}
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Annuler</Button><Button disabled={!edit?.name.trim() || !edit?.body.trim()} onClick={save}>Enregistrer</Button></>}>
        {edit && (
          <div className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Nom" hint="minuscules, chiffres et tirets"><input className="input font-mono" maxLength={50} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '-') })} /></Field>
              <Field label="Description"><input className="input" maxLength={300} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
            </div>
            <Field label="Code PowerShell" hint="Paramètres disponibles via $Params.nom">
              <textarea className="input min-h-48 font-mono text-xs" spellCheck={false} value={edit.body} onChange={(e) => setEdit({ ...edit, body: e.target.value })} />
            </Field>
            <div>
              <div className="label mb-2">Paramètres</div>
              {edit.params.map((p, i) => (
                <div key={i} className="mb-2 flex flex-wrap items-center gap-2">
                  <input className="input !w-36 font-mono text-sm" placeholder="nom" maxLength={30} value={p.name} onChange={(e) => setEdit({ ...edit, params: edit.params.map((x, j) => (j === i ? { ...x, name: e.target.value.replace(/[^A-Za-z0-9_]/g, '') } : x)) })} />
                  <select className="input !w-28" value={p.type} onChange={(e) => setEdit({ ...edit, params: edit.params.map((x, j) => (j === i ? { ...x, type: e.target.value as ScriptParam['type'] } : x)) })}>
                    <option value="string">texte</option><option value="number">nombre</option><option value="boolean">oui/non</option><option value="path">chemin</option>
                  </select>
                  <input className="input min-w-0 flex-1" placeholder="description" maxLength={200} value={p.description || ''} onChange={(e) => setEdit({ ...edit, params: edit.params.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })} />
                  <label className="flex items-center gap-1 text-xs text-mute"><input type="checkbox" checked={Boolean(p.required)} onChange={(e) => setEdit({ ...edit, params: edit.params.map((x, j) => (j === i ? { ...x, required: e.target.checked } : x)) })} />requis</label>
                  <IconButton label="Retirer" onClick={() => setEdit({ ...edit, params: edit.params.filter((_, j) => j !== i) })}><X className="size-4" /></IconButton>
                </div>
              ))}
              {edit.params.length < 10 && <Button variant="ghost" icon={<Plus className="size-4" />} onClick={() => setEdit({ ...edit, params: [...edit.params, { name: '', type: 'string' }] })}>Ajouter un paramètre</Button>}
              <p className="mt-1 text-[11px] text-dim">Un paramètre « chemin » est vérifié : il doit se trouver dans un dossier autorisé.</p>
            </div>
            <Toggle label="Exécuter sans confirmation" hint="À réserver aux scripts qui ne font que lire des informations." checked={edit.auto_approve} onChange={(v) => setEdit({ ...edit, auto_approve: v })} />
          </div>
        )}
      </Modal>
    </div>
  );
}

function OutputBox({ o }: { o: { exitCode: number; output: string; error?: string; durationMs: number } }) {
  return (
    <div className="mt-3">
      <div className="mb-1 flex items-center gap-2 text-xs"><Badge tone={o.exitCode === 0 ? 'ok' : 'danger'}>code {o.exitCode}</Badge><span className="text-dim">{o.durationMs} ms</span></div>
      <pre className="scroll-thin max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-[#030810] p-3 font-mono text-[11px] text-ink">{o.output || '(aucune sortie)'}</pre>
      {o.error && <pre className="mt-2 whitespace-pre-wrap rounded-xl border border-danger/40 bg-danger/5 p-3 font-mono text-[11px] text-danger">{o.error}</pre>}
    </div>
  );
}

// ======================= Historique =======================
function HistoryTab() {
  const { toast } = useApp();
  const tool = useTool();
  const [items, setItems] = useState<any[] | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  useEffect(() => { tool('command_history', { limit: 100 }).then((r) => setItems(r?.history || [])).catch((e) => { toast(e.message, 'error'); setItems([]); }); }, []); // eslint-disable-line
  return (
    <Card title="Historique des commandes">
      {!items ? <div className="flex justify-center py-10"><Spinner /></div> : items.length === 0 ? <Empty icon={<History className="size-8" />} title="Aucune commande exécutée" /> : (
        <ul className="divide-y divide-line/60">
          {items.map((h) => (
            <li key={h.id}>
              <button className="w-full py-2.5 text-left" onClick={() => setOpen(open === h.id ? null : h.id)}>
                <div className="flex items-center gap-2">
                  <Badge tone={h.exit_code === 0 ? 'ok' : 'danger'}>{h.exit_code}</Badge>
                  <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink">{h.command}</span>
                  <span className="shrink-0 text-[11px] text-dim">{timeAgo(h.created_at)}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-dim">{h.kind === 'raw' ? 'commande libre' : 'script'} · {h.origin === 'ai' ? 'Jarvis' : h.origin === 'automation' ? 'automatisation' : 'manuel'}{h.device_name ? ` · ${h.device_name}` : ''} · {h.duration_ms} ms</div>
              </button>
              {open === h.id && h.output && <pre className="scroll-thin mb-2 max-h-60 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-[#030810] p-2 font-mono text-[11px] text-mute">{h.output}</pre>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export default function Automation() {
  const { can, toast } = useApp();
  const [tab, setTab] = useState<'auto' | 'scripts' | 'history'>(can('automation') ? 'auto' : 'scripts');
  const [tools, setTools] = useState<ToolInfo[]>([]);
  const [scripts, setScripts] = useState<Script[] | null>(null);

  const loadScripts = () => api<{ scripts: Script[] }>('/scripts').then((r) => setScripts(r.scripts)).catch((e) => { if (!(e instanceof ApiError && e.status === 403)) toast(e.message, 'error'); setScripts([]); });
  useEffect(() => {
    api<{ tools: ToolInfo[] }>('/tools').then((r) => setTools(r.tools)).catch(() => {});
    if (can('terminal')) loadScripts(); else setScripts([]);
  }, []); // eslint-disable-line

  const items = useMemo(() => [
    ...(can('automation') ? [{ id: 'auto' as const, label: 'Automatisations' }] : []),
    ...(can('terminal') ? [{ id: 'scripts' as const, label: 'Scripts' }, { id: 'history' as const, label: 'Historique' }] : []),
  ], [can]);

  return (
    <div className="mx-auto max-w-6xl p-4 sm:p-6">
      <PageHeader title="Automatisation" subtitle="Routines, scripts PowerShell autorisés et historique" />
      {items.length === 0 ? <Empty icon={<Workflow className="size-8" />} title="Accès non autorisé">Cet appareil n'a pas les permissions « automation » ou « terminal ».</Empty> : (
        <>
          <div className="mb-4"><Tabs value={tab} onChange={setTab} items={items} /></div>
          {tab === 'auto' && <AutomationsTab tools={tools} scripts={scripts || []} />}
          {tab === 'scripts' && <ScriptsTab scripts={scripts} reload={loadScripts} rawAvailable={tools.some((t) => t.name === 'run_powershell')} />}
          {tab === 'history' && <HistoryTab />}
        </>
      )}
    </div>
  );
}
