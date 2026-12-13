import { useEffect, useMemo, useState } from 'react';
import { AppWindow, Search, RefreshCw, Play, X, FolderGit2, Plus, Pencil, Trash2, Rocket, Code2, Star } from 'lucide-react';
import { PageHeader, Card, Button, IconButton, Spinner, Empty, Tabs, Modal, Field, Badge } from '../components/ui';
import { api } from '../services/api';
import { useApp, useTool } from '../hooks/useApp';

type InstalledApp = { name: string; appId: string };
type RunningApp = { pid: number; name: string; title: string; description: string; memoryMB: number; cpu: number };
type Project = { id: number; name: string; path: string; editor: string; start_command: string | null; port: number | null; url: string | null; notes: string | null };
type Favorite = { id: number; key: string; value: string };

function InstalledTab() {
  const { toast, can } = useApp();
  const tool = useTool();
  const [apps, setApps] = useState<InstalledApp[] | null>(null);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState('');
  const [favs, setFavs] = useState<Favorite[]>([]);

  const load = async (refresh = false) => {
    setApps(null);
    try { const r = await tool<{ apps: InstalledApp[] }>('list_installed_apps', { refresh }); setApps(r?.apps || []); }
    catch (e: any) { toast(e.message, 'error'); setApps([]); }
  };
  const loadFavs = () => api<{ memories: Favorite[] }>('/memory?category=favorite_app').then((r) => setFavs(r.memories)).catch(() => {});
  useEffect(() => { load(); loadFavs(); }, []); // eslint-disable-line

  const open = async (name: string) => {
    setBusy(name);
    try {
      const r = await tool('open_app', { name }, { title: 'Ouvrir l\'application', message: `Ouvrir « ${name} » sur le PC ?` });
      if (r) toast(r.ok === false ? (r.message || r.error) : `${r.opened || name} ouvert`, r.ok === false ? 'error' : 'ok');
    } catch (e: any) { toast(e.message, 'error'); }
    setBusy('');
  };

  const toggleFav = async (name: string) => {
    const f = favs.find((x) => x.value === name);
    try {
      if (f) await api(`/memory/${f.id}`, { method: 'DELETE' });
      else await api('/memory', { body: { category: 'favorite_app', key: name.toLowerCase().slice(0, 80), value: name } });
      loadFavs();
    } catch (e: any) { toast(e.message, 'error'); }
  };

  const list = useMemo(() => {
    const n = (s: string) => s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
    const all = (apps || []).filter((a) => n(a.name).includes(n(q)));
    const favNames = new Set(favs.map((f) => f.value));
    return [...all.filter((a) => favNames.has(a.name)), ...all.filter((a) => !favNames.has(a.name))];
  }, [apps, q, favs]);
  const favNames = new Set(favs.map((f) => f.value));

  return (
    <Card>
      <div className="mb-3 flex gap-2">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-dim" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher une application…" className="input pl-9" />
        </div>
        <IconButton label="Actualiser la liste" onClick={() => load(true)}><RefreshCw className="size-[18px]" /></IconButton>
      </div>
      {!apps ? <div className="flex justify-center py-10"><Spinner /></div> : list.length === 0 ? (
        <Empty icon={<AppWindow className="size-8" />} title="Aucune application">{q ? 'Aucun résultat pour cette recherche.' : 'La liste est vide.'}</Empty>
      ) : (
        <ul className="scroll-thin grid max-h-[62vh] gap-1.5 overflow-y-auto sm:grid-cols-2 xl:grid-cols-3">
          {list.slice(0, 300).map((a) => (
            <li key={a.appId} className="flex items-center gap-2 rounded-xl border border-line bg-abyss/60 px-3 py-2">
              <AppWindow className="size-4 shrink-0 text-cyan" />
              <span className="min-w-0 flex-1 truncate text-sm">{a.name}</span>
              {can('settings') || can('chat') ? (
                <button title={favNames.has(a.name) ? 'Retirer des favoris' : 'Ajouter aux favoris'} onClick={() => toggleFav(a.name)} className="p-1">
                  <Star className={`size-4 ${favNames.has(a.name) ? 'fill-warn text-warn' : 'text-dim hover:text-warn'}`} />
                </button>
              ) : null}
              <Button variant="ghost" className="!px-2.5 !py-1.5 text-xs" loading={busy === a.name} icon={<Play className="size-3.5" />} onClick={() => open(a.name)}>Ouvrir</Button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function RunningTab() {
  const { toast } = useApp();
  const tool = useTool();
  const [apps, setApps] = useState<RunningApp[] | null>(null);
  const [busy, setBusy] = useState(0);

  const load = async () => {
    try { const r = await tool<{ apps: RunningApp[] }>('list_running_apps', {}); setApps((r?.apps || []).sort((a, b) => b.memoryMB - a.memoryMB)); }
    catch (e: any) { toast(e.message, 'error'); setApps([]); }
  };
  useEffect(() => { load(); const t = setInterval(load, 10000); return () => clearInterval(t); }, []); // eslint-disable-line

  const close = async (a: RunningApp, force = false) => {
    setBusy(a.pid);
    try {
      const r = await tool('close_app', { pid: a.pid, force }, {
        title: force ? 'Forcer la fermeture' : 'Fermer l\'application',
        message: force ? `« ${a.title || a.name} » sera arrêtée immédiatement. Les données non enregistrées seront perdues.` : `Fermer « ${a.title || a.name} » ?`,
        danger: true, confirmLabel: force ? 'Forcer' : 'Fermer',
      });
      if (r) {
        if (r.ok) toast('Application fermée', 'ok');
        else toast(r.hint || r.message || 'L\'application est toujours ouverte', 'error');
        load();
      }
    } catch (e: any) { toast(e.message, 'error'); }
    setBusy(0);
  };

  return (
    <Card action={<IconButton label="Actualiser" onClick={load}><RefreshCw className="size-[18px]" /></IconButton>} title="Fenêtres ouvertes">
      {!apps ? <div className="flex justify-center py-10"><Spinner /></div> : apps.length === 0 ? (
        <Empty icon={<AppWindow className="size-8" />} title="Aucune fenêtre ouverte" />
      ) : (
        <ul className="space-y-1.5">
          {apps.map((a) => (
            <li key={a.pid} className="flex items-center gap-3 rounded-xl border border-line bg-abyss/60 px-3 py-2.5">
              <div className="min-w-0 flex-1">
                <div className="truncate text-sm text-ink">{a.title || a.description || a.name}</div>
                <div className="truncate font-mono text-[11px] text-dim">{a.name}.exe · PID {a.pid} · {a.memoryMB} Mo</div>
              </div>
              <Button variant="ghost" className="!px-2.5 !py-1.5 text-xs" loading={busy === a.pid} icon={<X className="size-3.5" />} onClick={() => close(a)}>Fermer</Button>
              <button className="text-[11px] text-dim underline-offset-2 hover:text-danger hover:underline" onClick={() => close(a, true)}>forcer</button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

const EMPTY_PROJECT = { name: '', path: '', editor: 'vscode', start_command: '', port: '', url: '', notes: '' };

function ProjectsTab() {
  const { toast, confirm } = useApp();
  const tool = useTool();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [edit, setEdit] = useState<(typeof EMPTY_PROJECT & { id?: number }) | null>(null);
  const [busy, setBusy] = useState('');

  const load = () => api<{ projects: Project[] }>('/projects').then((r) => setProjects(r.projects)).catch((e) => { toast(e.message, 'error'); setProjects([]); });
  useEffect(() => { load(); }, []); // eslint-disable-line

  const save = async () => {
    if (!edit) return;
    if (edit.start_command && !(await confirm({ title: 'Commande de démarrage', message: <>Jarvis exécutera <code className="text-cyan">{edit.start_command}</code> dans le dossier du projet à chaque lancement. Confirmer ?</> }))) return;
    setBusy('save');
    try {
      const body: Record<string, unknown> = { name: edit.name.trim(), path: edit.path.trim(), editor: edit.editor, start_command: edit.start_command.trim() || null, url: edit.url.trim() || null, notes: edit.notes.trim() || null, port: edit.port ? Number(edit.port) : null };
      await api(edit.id ? `/projects/${edit.id}` : '/projects', { method: edit.id ? 'PUT' : 'POST', body });
      toast('Projet enregistré', 'ok');
      setEdit(null);
      load();
    } catch (e: any) { toast(e.message, 'error'); }
    setBusy('');
  };

  const del = async (p: Project) => {
    if (!(await confirm({ title: 'Supprimer le projet', message: `« ${p.name} » sera retiré de Jarvis (le dossier n'est pas supprimé).`, danger: true, confirmLabel: 'Retirer' }))) return;
    try { await api(`/projects/${p.id}`, { method: 'DELETE' }); load(); } catch (e: any) { toast(e.message, 'error'); }
  };

  const open = async (p: Project, run: boolean) => {
    setBusy(`${p.id}-${run}`);
    try {
      const r = await tool('open_project', { name: p.name, run }, { title: 'Ouvrir le projet', message: `Ouvrir ${p.name}${run && p.start_command ? ` et lancer « ${p.start_command} »` : ''} ?` });
      if (r) toast(r.server?.running === false ? `Projet ouvert, mais le serveur ne répond pas encore sur le port ${p.port}` : `Projet ${p.name} ouvert`, r.server?.running === false ? 'info' : 'ok');
    } catch (e: any) { toast(e.message, 'error'); }
    setBusy('');
  };

  return (
    <Card title="Projets" action={<Button icon={<Plus className="size-4" />} onClick={() => setEdit({ ...EMPTY_PROJECT })}>Ajouter</Button>}>
      <p className="-mt-1 mb-3 text-xs text-mute">Dites « Jarvis, ouvre mon projet Premium225 » : il ouvre l'éditeur, lance la commande et vérifie le serveur.</p>
      {!projects ? <div className="flex justify-center py-10"><Spinner /></div> : projects.length === 0 ? (
        <Empty icon={<FolderGit2 className="size-8" />} title="Aucun projet enregistré">Ajoutez le dossier d'un projet et sa commande de démarrage (ex. <code>npm run dev</code>).</Empty>
      ) : (
        <ul className="grid gap-2 md:grid-cols-2">
          {projects.map((p) => (
            <li key={p.id} className="rounded-xl border border-line bg-abyss/60 p-3">
              <div className="flex items-start gap-2">
                <FolderGit2 className="mt-0.5 size-5 shrink-0 text-volt-2" />
                <div className="min-w-0 flex-1">
                  <div className="font-display text-white">{p.name}</div>
                  <div className="truncate font-mono text-[11px] text-dim" title={p.path}>{p.path}</div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    <Badge tone="volt">{p.editor === 'vscode' ? 'VS Code' : p.editor === 'cursor' ? 'Cursor' : 'Explorateur'}</Badge>
                    {p.start_command && <Badge tone="cyan">{p.start_command}</Badge>}
                    {p.port && <Badge>port {p.port}</Badge>}
                  </div>
                </div>
                <IconButton label="Modifier" onClick={() => setEdit({ id: p.id, name: p.name, path: p.path, editor: p.editor, start_command: p.start_command || '', port: p.port ? String(p.port) : '', url: p.url || '', notes: p.notes || '' })}><Pencil className="size-4" /></IconButton>
                <IconButton label="Supprimer" onClick={() => del(p)}><Trash2 className="size-4" /></IconButton>
              </div>
              <div className="mt-3 flex gap-2">
                <Button className="flex-1" loading={busy === `${p.id}-true`} icon={<Rocket className="size-4" />} onClick={() => open(p, true)}>{p.start_command ? 'Ouvrir et lancer' : 'Ouvrir'}</Button>
                {p.start_command && <Button variant="ghost" loading={busy === `${p.id}-false`} icon={<Code2 className="size-4" />} onClick={() => open(p, false)}>Éditeur seul</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}

      <Modal open={Boolean(edit)} onClose={() => setEdit(null)} title={edit?.id ? 'Modifier le projet' : 'Nouveau projet'}
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Annuler</Button><Button loading={busy === 'save'} disabled={!edit?.name.trim() || !edit?.path.trim()} onClick={save}>Enregistrer</Button></>}>
        {edit && (
          <div className="space-y-3">
            <Field label="Nom"><input className="input" value={edit.name} maxLength={80} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="Premium225" /></Field>
            <Field label="Dossier sur le PC" hint="Chemin complet, ex. C:\Users\Deku\Projets\premium225"><input className="input font-mono text-sm" value={edit.path} onChange={(e) => setEdit({ ...edit, path: e.target.value })} /></Field>
            <Field label="Éditeur">
              <select className="input" value={edit.editor} onChange={(e) => setEdit({ ...edit, editor: e.target.value })}>
                <option value="vscode">VS Code</option><option value="cursor">Cursor</option><option value="explorer">Explorateur de fichiers</option>
              </select>
            </Field>
            <Field label="Commande de démarrage (optionnel)" hint="Lancée dans une fenêtre PowerShell visible, ex. npm run dev"><input className="input font-mono text-sm" value={edit.start_command} onChange={(e) => setEdit({ ...edit, start_command: e.target.value })} /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Port (optionnel)"><input className="input" inputMode="numeric" value={edit.port} onChange={(e) => setEdit({ ...edit, port: e.target.value.replace(/\D/g, '').slice(0, 5) })} placeholder="3000" /></Field>
              <Field label="URL (optionnel)"><input className="input" value={edit.url} onChange={(e) => setEdit({ ...edit, url: e.target.value })} placeholder="http://localhost:3000" /></Field>
            </div>
            <Field label="Notes"><textarea className="input min-h-16" value={edit.notes} onChange={(e) => setEdit({ ...edit, notes: e.target.value })} /></Field>
          </div>
        )}
      </Modal>
    </Card>
  );
}

export default function Apps() {
  const [tab, setTab] = useState<'installed' | 'running' | 'projects'>('installed');
  return (
    <div className="mx-auto max-w-6xl p-4 sm:p-6">
      <PageHeader title="Applications" subtitle="Ouvrir, surveiller et fermer les applications du PC" />
      <div className="mb-4">
        <Tabs value={tab} onChange={setTab} items={[{ id: 'installed', label: 'Installées' }, { id: 'running', label: 'Ouvertes' }, { id: 'projects', label: 'Projets' }]} />
      </div>
      {tab === 'installed' && <InstalledTab />}
      {tab === 'running' && <RunningTab />}
      {tab === 'projects' && <ProjectsTab />}
    </div>
  );
}
