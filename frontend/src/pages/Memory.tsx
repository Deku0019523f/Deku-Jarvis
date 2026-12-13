import { useEffect, useState } from 'react';
import { Brain, Plus, Pencil, Trash2, Search, Bot, User } from 'lucide-react';
import { PageHeader, Card, Button, IconButton, Spinner, Empty, Modal, Field } from '../components/ui';
import { api, timeAgo } from '../services/api';
import { useApp } from '../hooks/useApp';

type Mem = { id: number; category: string; key: string; value: string; source: string; updated_at: number };

const LABELS: Record<string, string> = {
  preference: 'Préférences', favorite_app: 'Applications favorites', habit: 'Habitudes', note: 'Notes', contact: 'Contacts', conversation: 'Conversations utiles',
};

export default function Memory() {
  const { toast, confirm } = useApp();
  const [items, setItems] = useState<Mem[] | null>(null);
  const [categories, setCategories] = useState<string[]>([]);
  const [cat, setCat] = useState('');
  const [q, setQ] = useState('');
  const [edit, setEdit] = useState<{ id?: number; category: string; key: string; value: string } | null>(null);
  const [saving, setSaving] = useState(false);

  const load = () => {
    const qs = new URLSearchParams();
    if (cat) qs.set('category', cat);
    if (q.trim()) qs.set('q', q.trim());
    api<{ memories: Mem[]; categories: string[] }>(`/memory?${qs}`).then((r) => { setItems(r.memories); setCategories(r.categories); })
      .catch((e) => { toast(e.message, 'error'); setItems([]); });
  };
  useEffect(() => { const t = setTimeout(load, q ? 250 : 0); return () => clearTimeout(t); }, [cat, q]); // eslint-disable-line

  const save = async () => {
    if (!edit) return;
    setSaving(true);
    try {
      const body = { category: edit.category, key: edit.key.trim(), value: edit.value.trim() };
      await api(edit.id ? `/memory/${edit.id}` : '/memory', { method: edit.id ? 'PUT' : 'POST', body });
      toast('Souvenir enregistré', 'ok');
      setEdit(null);
      load();
    } catch (e: any) { toast(e.message, 'error'); }
    setSaving(false);
  };

  const del = async (m: Mem) => {
    if (!(await confirm({ title: 'Oublier', message: `Jarvis oubliera « ${m.key} ».`, danger: true, confirmLabel: 'Oublier' }))) return;
    try { await api(`/memory/${m.id}`, { method: 'DELETE' }); load(); } catch (e: any) { toast(e.message, 'error'); }
  };

  const groups = (items || []).reduce<Record<string, Mem[]>>((acc, m) => { (acc[m.category] ||= []).push(m); return acc; }, {});

  return (
    <div className="mx-auto max-w-5xl p-4 sm:p-6">
      <PageHeader title="Mémoire" subtitle="Ce que Jarvis retient de vous — modifiable à tout moment"
        actions={<Button icon={<Plus className="size-4" />} onClick={() => setEdit({ category: cat || 'preference', key: '', value: '' })}>Ajouter</Button>} />

      <div className="mb-4 flex flex-col gap-3 sm:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-dim" />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Rechercher dans la mémoire…" className="input pl-9" />
        </div>
        <select className="input sm:w-60" value={cat} onChange={(e) => setCat(e.target.value)}>
          <option value="">Toutes les catégories</option>
          {categories.map((c) => <option key={c} value={c}>{LABELS[c] || c}</option>)}
        </select>
      </div>

      {!items ? <div className="flex justify-center py-12"><Spinner /></div> : items.length === 0 ? (
        <Card><Empty icon={<Brain className="size-8" />} title="Mémoire vide">Dites par exemple « Jarvis, retiens que je travaille le soir » ou ajoutez un souvenir ici. Les projets se gèrent dans Applications › Projets.</Empty></Card>
      ) : (
        <div className="space-y-4">
          {Object.entries(groups).map(([c, list]) => (
            <Card key={c} title={LABELS[c] || c}>
              <ul className="divide-y divide-line/60">
                {list.map((m) => (
                  <li key={m.id} className="flex items-start gap-3 py-2.5">
                    {m.source === 'jarvis' ? <Bot className="mt-0.5 size-4 shrink-0 text-cyan" aria-label="Retenu par Jarvis" /> : <User className="mt-0.5 size-4 shrink-0 text-volt-2" aria-label="Ajouté par vous" />}
                    <div className="min-w-0 flex-1">
                      <div className="text-sm font-medium text-white">{m.key}</div>
                      <div className="whitespace-pre-wrap break-words text-sm text-ink/85">{m.value}</div>
                      <div className="mt-0.5 text-[11px] text-dim">{m.source === 'jarvis' ? 'retenu par Jarvis' : 'ajouté par vous'} · {timeAgo(m.updated_at)}</div>
                    </div>
                    <IconButton label="Modifier" onClick={() => setEdit({ id: m.id, category: m.category, key: m.key, value: m.value })}><Pencil className="size-4" /></IconButton>
                    <IconButton label="Oublier" onClick={() => del(m)}><Trash2 className="size-4" /></IconButton>
                  </li>
                ))}
              </ul>
            </Card>
          ))}
        </div>
      )}

      <Modal open={Boolean(edit)} onClose={() => setEdit(null)} title={edit?.id ? 'Modifier le souvenir' : 'Nouveau souvenir'}
        footer={<><Button variant="ghost" onClick={() => setEdit(null)}>Annuler</Button><Button loading={saving} disabled={!edit?.key.trim() || !edit?.value.trim()} onClick={save}>Enregistrer</Button></>}>
        {edit && (
          <div className="space-y-3">
            <Field label="Catégorie">
              <select className="input" value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>
                {categories.map((c) => <option key={c} value={c}>{LABELS[c] || c}</option>)}
              </select>
            </Field>
            <Field label="Sujet"><input className="input" maxLength={120} value={edit.key} onChange={(e) => setEdit({ ...edit, key: e.target.value })} placeholder="Horaires de travail" /></Field>
            <Field label="Ce que Jarvis doit retenir"><textarea className="input min-h-24" maxLength={4000} value={edit.value} onChange={(e) => setEdit({ ...edit, value: e.target.value })} placeholder="Je travaille surtout le soir, de 20 h à 1 h." /></Field>
          </div>
        )}
      </Modal>
    </div>
  );
}
