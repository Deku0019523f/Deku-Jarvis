import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Folder, FileText, FileImage, FileVideo, FileAudio, FileArchive, File as FileIcon, FileCode2, Cpu, ArrowLeft, Home as HomeIcon, Search, FolderPlus, FilePlus2,
  Upload, Download, Pencil, Copy, Scissors, Trash2, ExternalLink, ClipboardPaste, X, RefreshCw, Eye, ChevronRight, HardDrive,
} from 'lucide-react';
import { PageHeader, Card, Button, IconButton, Spinner, Empty, Modal, Field } from '../components/ui';
import { api, fileUrl, formatBytes, timeAgo } from '../services/api';
import { useApp, useTool } from '../hooks/useApp';

type Entry = { name: string; path: string; kind: string; size: number | null; modified: number };
type Root = { name: string; path: string };
type Clip = { mode: 'copy' | 'move'; entry: Entry } | null;

const ICONS: Record<string, any> = { folder: Folder, image: FileImage, video: FileVideo, audio: FileAudio, archive: FileArchive, document: FileText, text: FileCode2, executable: Cpu, file: FileIcon };
const COLORS: Record<string, string> = { folder: 'text-volt-2', image: 'text-cyan', video: 'text-[#b072ff]', audio: 'text-ok', archive: 'text-warn', document: 'text-[#ff8a65]', text: 'text-cyan', executable: 'text-danger', file: 'text-mute' };

const sepOf = (p: string) => (p.includes('\\') ? '\\' : '/');
const joinPath = (dir: string, name: string) => { const s = sepOf(dir); return dir.endsWith(s) ? dir + name : dir + s + name; };

export default function Files() {
  const { toast } = useApp();
  const tool = useTool();
  const [roots, setRoots] = useState<Root[]>([]);
  const [cwd, setCwd] = useState<string | null>(() => { try { return sessionStorage.getItem('jarvis.cwd'); } catch { return null; } });
  const [listing, setListing] = useState<{ path: string; parent: string | null; entries: Entry[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<Entry | null>(null);
  const [clip, setClip] = useState<Clip>(null);
  const [prompt, setPrompt] = useState<{ kind: 'folder' | 'file' | 'rename'; value: string; content?: string } | null>(null);
  const [search, setSearch] = useState('');
  const [results, setResults] = useState<Entry[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [preview, setPreview] = useState<{ entry: Entry; text?: string; truncated?: boolean } | null>(null);
  const [filter, setFilter] = useState('');
  const [uploading, setUploading] = useState<string>('');
  const uploadRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    tool<{ roots: Root[] }>('list_allowed_folders', {}).then((r) => setRoots(r?.roots || [])).catch((e) => toast(e.message, 'error'));
  }, []); // eslint-disable-line

  const load = async (p: string | null = cwd) => {
    setResults(null);
    if (!p) { setListing(null); return; }
    setLoading(true); setError('');
    try {
      const r = await tool('list_directory', { path: p });
      if (r) { setListing({ path: r.path, parent: r.parent, entries: r.entries }); setCwd(r.path); try { sessionStorage.setItem('jarvis.cwd', r.path); } catch { /* */ } }
    } catch (e: any) { setError(e.message); }
    setLoading(false);
  };
  useEffect(() => { load(cwd); }, []); // eslint-disable-line

  const go = (p: string | null) => { setCwd(p); setFilter(''); if (!p) { try { sessionStorage.removeItem('jarvis.cwd'); } catch { /* */ } } load(p); };

  const crumbs = useMemo(() => {
    if (!listing) return [];
    const root = [...roots].sort((a, b) => b.path.length - a.path.length).find((r) => listing.path.toLowerCase().startsWith(r.path.toLowerCase()));
    if (!root) return [{ name: listing.path, path: listing.path }];
    const s = sepOf(listing.path);
    const rest = listing.path.slice(root.path.length).split(s).filter(Boolean);
    const out = [{ name: root.name, path: root.path }];
    let acc = root.path;
    for (const part of rest) { acc = joinPath(acc, part); out.push({ name: part, path: acc }); }
    return out;
  }, [listing, roots]);

  const act = async (name: string, args: Record<string, unknown>, ask: Parameters<typeof tool>[2], okMsg: string) => {
    try {
      const r = await tool(name, args, ask);
      if (!r) return false;
      if (r.ok === false) { toast(r.message || r.error || 'Échec', 'error'); return false; }
      toast(okMsg, 'ok');
      load();
      return true;
    } catch (e: any) { toast(e.message, 'error'); return false; }
  };

  const submitPrompt = async () => {
    if (!prompt || !listing) return;
    const v = prompt.value.trim();
    if (!v) return;
    let ok = false;
    if (prompt.kind === 'folder') ok = await act('create_folder', { path: joinPath(listing.path, v) }, undefined, 'Dossier créé');
    if (prompt.kind === 'file') ok = await act('create_file', { path: joinPath(listing.path, v), content: prompt.content || '' }, undefined, 'Fichier créé');
    if (prompt.kind === 'rename' && selected) ok = await act('rename_item', { path: selected.path, newName: v }, undefined, 'Renommé');
    if (ok) { setPrompt(null); setSelected(null); }
  };

  const paste = async () => {
    if (!clip || !listing) return;
    const ok = await act(clip.mode === 'copy' ? 'copy_item' : 'move_item', { source: clip.entry.path, destination: listing.path },
      { title: clip.mode === 'copy' ? 'Copier' : 'Déplacer', message: `${clip.mode === 'copy' ? 'Copier' : 'Déplacer'} « ${clip.entry.name} » ici ?` },
      clip.mode === 'copy' ? 'Copié' : 'Déplacé');
    if (ok) setClip(null);
  };

  const del = async (e: Entry) => {
    const ok = await act('delete_item', { path: e.path }, {
      title: 'Supprimer', danger: true, confirmLabel: 'Mettre à la corbeille',
      message: <>« <b>{e.name}</b> » sera placé dans la Corbeille de Windows.</>,
    }, 'Placé dans la corbeille');
    if (ok) setSelected(null);
  };

  const openPreview = async (e: Entry) => {
    setSelected(null);
    if (e.kind === 'text') {
      try { const r = await tool('read_text_file', { path: e.path }); if (r) setPreview({ entry: e, text: r.content, truncated: r.truncated }); }
      catch (err: any) { toast(err.message, 'error'); }
    } else setPreview({ entry: e });
  };

  const doSearch = async () => {
    if (search.trim().length < 2) return;
    setSearching(true);
    try { const r = await tool('search_files', { query: search.trim(), ...(listing ? { folder: listing.path } : {}), maxResults: 100 }); setResults(r?.results || []); }
    catch (e: any) { toast(e.message, 'error'); }
    setSearching(false);
  };

  const upload = async (files: FileList | null) => {
    if (!files || !listing) return;
    for (const f of Array.from(files)) {
      if (f.size > 100 * 1024 * 1024) { toast(`${f.name} dépasse 100 Mo`, 'error'); continue; }
      setUploading(f.name);
      try {
        await api(`/files/upload?dir=${encodeURIComponent(listing.path)}&name=${encodeURIComponent(f.name)}`, { raw: f, contentType: 'application/octet-stream' });
        toast(`${f.name} envoyé sur le PC`, 'ok');
      } catch (e: any) { toast(e.message, 'error'); }
    }
    setUploading('');
    load();
  };

  const download = (e: Entry) => {
    const a = document.createElement('a');
    a.href = fileUrl(e.path, true);
    a.download = e.name;
    document.body.appendChild(a); a.click(); a.remove();
    setSelected(null);
  };

  const shown = (results ?? listing?.entries ?? []).filter((e) => !filter || e.name.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div className="mx-auto max-w-6xl p-4 sm:p-6">
      <PageHeader title="Fichiers" subtitle="Parcourir et gérer les dossiers autorisés du PC" />

      {/* Racines */}
      <div className="scroll-thin -mx-1 mb-4 flex gap-2 overflow-x-auto px-1 pb-1">
        {roots.map((r) => (
          <button key={r.path} onClick={() => go(r.path)}
            className={`flex shrink-0 items-center gap-2 rounded-xl border px-3 py-2 text-sm transition-colors ${listing?.path.toLowerCase().startsWith(r.path.toLowerCase()) ? 'border-volt bg-volt/10 text-white' : 'border-line bg-panel/70 text-mute hover:text-ink'}`}>
            <HardDrive className="size-4" />{r.name}
          </button>
        ))}
      </div>

      <Card>
        {/* Barre d'outils */}
        <div className="flex flex-wrap items-center gap-2">
          <IconButton label="Dossier parent" disabled={!listing?.parent} onClick={() => go(listing?.parent || null)}><ArrowLeft className="size-[18px]" /></IconButton>
          <IconButton label="Accueil des fichiers" onClick={() => go(null)}><HomeIcon className="size-[18px]" /></IconButton>
          <IconButton label="Actualiser" disabled={!listing} onClick={() => load()}><RefreshCw className="size-[18px]" /></IconButton>
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-sm">
            {crumbs.map((c, i) => (
              <span key={c.path} className="flex shrink-0 items-center gap-0.5">
                {i > 0 && <ChevronRight className="size-3.5 text-dim" />}
                <button onClick={() => go(c.path)} className={`rounded px-1.5 py-0.5 ${i === crumbs.length - 1 ? 'text-white' : 'text-mute hover:text-ink'}`}>{c.name}</button>
              </span>
            ))}
          </div>
          {listing && (
            <div className="flex gap-1.5">
              <IconButton label="Nouveau dossier" onClick={() => setPrompt({ kind: 'folder', value: '' })}><FolderPlus className="size-[18px]" /></IconButton>
              <IconButton label="Nouveau fichier texte" onClick={() => setPrompt({ kind: 'file', value: 'nouveau.txt', content: '' })}><FilePlus2 className="size-[18px]" /></IconButton>
              <IconButton label="Envoyer depuis le téléphone" onClick={() => uploadRef.current?.click()}>{uploading ? <Spinner className="size-4" /> : <Upload className="size-[18px]" />}</IconButton>
              <input ref={uploadRef} type="file" multiple hidden onChange={(e) => { upload(e.target.files); e.target.value = ''; }} />
            </div>
          )}
        </div>

        {/* Recherche */}
        <div className="mt-3 flex gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-dim" />
            <input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') doSearch(); }}
              placeholder={listing ? 'Rechercher dans ce dossier et ses sous-dossiers…' : 'Rechercher dans tous les dossiers autorisés…'} className="input pl-9" />
          </div>
          <Button loading={searching} disabled={search.trim().length < 2} onClick={doSearch}>Chercher</Button>
          {listing && !results && <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filtrer…" className="input hidden w-40 sm:block" />}
        </div>

        {clip && (
          <div className="mt-3 flex items-center gap-2 rounded-xl border border-cyan/40 bg-cyan/5 px-3 py-2 text-sm">
            {clip.mode === 'copy' ? <Copy className="size-4 text-cyan" /> : <Scissors className="size-4 text-cyan" />}
            <span className="min-w-0 flex-1 truncate">{clip.mode === 'copy' ? 'Copier' : 'Déplacer'} « {clip.entry.name} » — ouvrez le dossier de destination</span>
            <Button className="!py-1.5 text-xs" disabled={!listing} icon={<ClipboardPaste className="size-3.5" />} onClick={paste}>Coller ici</Button>
            <button onClick={() => setClip(null)} className="p-1 text-mute"><X className="size-4" /></button>
          </div>
        )}

        {results && (
          <div className="mt-3 flex items-center justify-between text-xs text-mute">
            <span>{results.length} résultat(s) pour « {search} »</span>
            <button onClick={() => setResults(null)} className="text-cyan">Fermer la recherche</button>
          </div>
        )}

        {/* Contenu */}
        <div className="mt-3">
          {loading ? <div className="flex justify-center py-12"><Spinner /></div>
            : error ? <Empty icon={<X className="size-8" />} title="Dossier inaccessible">{error}</Empty>
            : !listing && !results ? (
              <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {roots.map((r) => (
                  <button key={r.path} onClick={() => go(r.path)} className="flex items-center gap-3 rounded-xl border border-line bg-abyss/60 p-4 text-left hover:border-volt">
                    <Folder className="size-7 text-volt-2" />
                    <div className="min-w-0"><div className="text-sm text-white">{r.name}</div><div className="truncate font-mono text-[11px] text-dim">{r.path}</div></div>
                  </button>
                ))}
              </div>
            ) : shown.length === 0 ? <Empty icon={<Folder className="size-8" />} title={results ? 'Aucun résultat' : 'Dossier vide'} />
            : (
              <ul className="divide-y divide-line/60">
                {shown.map((e) => {
                  const Icon = ICONS[e.kind] || FileIcon;
                  return (
                    <li key={e.path}>
                      <button className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-panel-2/60"
                        onClick={() => (e.kind === 'folder' ? go(e.path) : setSelected(e))}
                        onContextMenu={(ev) => { ev.preventDefault(); setSelected(e); }}>
                        {e.kind === 'image' && (e.size ?? 0) < 8 * 1024 * 1024
                          ? <img src={fileUrl(e.path)} loading="lazy" alt="" className="size-8 shrink-0 rounded object-cover" />
                          : <Icon className={`size-6 shrink-0 ${COLORS[e.kind] || 'text-mute'}`} />}
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-sm text-ink">{e.name}</div>
                          <div className="truncate text-[11px] text-dim">{results ? e.path : `${e.kind === 'folder' ? 'Dossier' : formatBytes(e.size)} · ${timeAgo(e.modified)}`}</div>
                        </div>
                        <span onClick={(ev) => { ev.stopPropagation(); setSelected(e); }} className="rounded-lg px-2 py-1 text-lg leading-none text-dim hover:text-ink">⋯</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          {listing && listing.entries.length >= 1000 && !results && <p className="mt-2 text-xs text-dim">Seuls les 1000 premiers éléments sont affichés.</p>}
        </div>
      </Card>

      {/* Actions sur un élément */}
      <Modal open={Boolean(selected)} onClose={() => setSelected(null)} title={selected?.name || ''}>
        {selected && (
          <div className="space-y-1">
            <p className="mb-3 break-all font-mono text-[11px] text-dim">{selected.path}{selected.size != null ? ` · ${formatBytes(selected.size)}` : ''}</p>
            {[
              selected.kind === 'folder' && { icon: Folder, label: 'Ouvrir le dossier ici', fn: () => { const p = selected.path; setSelected(null); go(p); } },
              ['image', 'text', 'video', 'audio'].includes(selected.kind) && { icon: Eye, label: 'Aperçu', fn: () => openPreview(selected) },
              { icon: ExternalLink, label: 'Ouvrir sur le PC', fn: async () => { const s = selected; setSelected(null); await act('open_file', { path: s.path }, { title: 'Ouvrir sur le PC', message: `Ouvrir « ${s.name} » sur le PC ?` }, 'Ouvert sur le PC'); } },
              selected.kind !== 'folder' && { icon: Download, label: 'Télécharger sur cet appareil', fn: () => download(selected) },
              { icon: Pencil, label: 'Renommer', fn: () => setPrompt({ kind: 'rename', value: selected.name }) },
              { icon: Copy, label: 'Copier vers…', fn: () => { setClip({ mode: 'copy', entry: selected }); setSelected(null); } },
              { icon: Scissors, label: 'Déplacer vers…', fn: () => { setClip({ mode: 'move', entry: selected }); setSelected(null); } },
              { icon: Trash2, label: 'Supprimer (corbeille)', fn: () => del(selected), danger: true },
            ].filter(Boolean).map((a: any) => (
              <button key={a.label} onClick={a.fn} className={`flex w-full items-center gap-3 rounded-xl px-3 py-2.5 text-left text-sm hover:bg-panel-2 ${a.danger ? 'text-danger' : 'text-ink'}`}>
                <a.icon className="size-[18px]" />{a.label}
              </button>
            ))}
          </div>
        )}
      </Modal>

      {/* Saisie de nom */}
      <Modal open={Boolean(prompt)} onClose={() => setPrompt(null)}
        title={prompt?.kind === 'folder' ? 'Nouveau dossier' : prompt?.kind === 'file' ? 'Nouveau fichier' : 'Renommer'}
        footer={<><Button variant="ghost" onClick={() => setPrompt(null)}>Annuler</Button><Button disabled={!prompt?.value.trim()} onClick={submitPrompt}>Valider</Button></>}>
        {prompt && (
          <div className="space-y-3">
            <Field label="Nom"><input autoFocus className="input" value={prompt.value} maxLength={255} onChange={(e) => setPrompt({ ...prompt, value: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter' && prompt.kind !== 'file') submitPrompt(); }} /></Field>
            {prompt.kind === 'file' && (
              <Field label="Contenu (optionnel)"><textarea className="input min-h-32 font-mono text-xs" value={prompt.content} onChange={(e) => setPrompt({ ...prompt, content: e.target.value })} /></Field>
            )}
          </div>
        )}
      </Modal>

      {/* Aperçu */}
      <Modal wide open={Boolean(preview)} onClose={() => setPreview(null)} title={preview?.entry.name || ''}
        footer={preview && <Button variant="ghost" icon={<Download className="size-4" />} onClick={() => download(preview.entry)}>Télécharger</Button>}>
        {preview && (
          preview.entry.kind === 'image' ? <img src={fileUrl(preview.entry.path)} alt="" className="mx-auto max-h-[65vh] rounded-lg" />
            : preview.entry.kind === 'video' ? <video src={fileUrl(preview.entry.path)} controls className="max-h-[65vh] w-full rounded-lg" />
            : preview.entry.kind === 'audio' ? <audio src={fileUrl(preview.entry.path)} controls className="w-full" />
            : (
              <>
                {preview.truncated && <p className="mb-2 text-xs text-warn">Fichier volumineux : seuls les 200 premiers Ko sont affichés.</p>}
                <pre className="scroll-thin max-h-[60vh] overflow-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-[#030810] p-3 font-mono text-xs text-ink">{preview.text}</pre>
              </>
            )
        )}
      </Modal>
    </div>
  );
}
