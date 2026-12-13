// Rendu Markdown minimal et sûr (pas de HTML injecté) pour les réponses de Jarvis.
import type { ReactNode } from 'react';

function inline(text: string, key: string): ReactNode[] {
  const out: ReactNode[] = [];
  const re = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\s][^*]*\*|\[[^\]]+\]\(https?:\/\/[^)\s]+\))/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push(text.slice(last, m.index));
    const t = m[0];
    const k = `${key}-${i++}`;
    if (t.startsWith('`')) out.push(<code key={k}>{t.slice(1, -1)}</code>);
    else if (t.startsWith('**')) out.push(<strong key={k}>{t.slice(2, -2)}</strong>);
    else if (t.startsWith('[')) {
      const mm = t.match(/^\[([^\]]+)\]\(([^)]+)\)$/)!;
      out.push(<a key={k} href={mm[2]} target="_blank" rel="noreferrer noopener">{mm[1]}</a>);
    } else out.push(<em key={k}>{t.slice(1, -1)}</em>);
    last = m.index + t.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

export function Markdown({ text }: { text: string }) {
  const blocks: ReactNode[] = [];
  const parts = text.split(/```/);
  parts.forEach((part, pi) => {
    if (pi % 2 === 1) {
      const code = part.replace(/^[a-z0-9]*\n/i, '');
      blocks.push(<pre key={`c${pi}`}><code>{code.replace(/\n$/, '')}</code></pre>);
      return;
    }
    const lines = part.split('\n');
    let list: { ordered: boolean; items: string[] } | null = null;
    let para: string[] = [];
    const flushPara = () => {
      if (para.length) blocks.push(<p key={`p${pi}-${blocks.length}`}>{para.flatMap((l, i) => (i ? [<br key={i} />, ...inline(l, `${pi}-${blocks.length}-${i}`)] : inline(l, `${pi}-${blocks.length}-${i}`)))}</p>);
      para = [];
    };
    const flushList = () => {
      if (list) {
        const items = list.items.map((it, i) => <li key={i}>{inline(it, `l${pi}-${blocks.length}-${i}`)}</li>);
        blocks.push(list.ordered ? <ol key={`o${pi}-${blocks.length}`}>{items}</ol> : <ul key={`u${pi}-${blocks.length}`}>{items}</ul>);
      }
      list = null;
    };
    for (const raw of lines) {
      const l = raw.trimEnd();
      const bullet = l.match(/^\s*[-*•]\s+(.*)$/);
      const num = l.match(/^\s*\d+[.)]\s+(.*)$/);
      const head = l.match(/^#{1,4}\s+(.*)$/);
      if (bullet || num) {
        flushPara();
        const ordered = Boolean(num);
        if (!list || list.ordered !== ordered) { flushList(); list = { ordered, items: [] }; }
        list.items.push((bullet || num)![1]);
      } else if (head) {
        flushPara(); flushList();
        blocks.push(<p key={`h${pi}-${blocks.length}`}><strong>{head[1]}</strong></p>);
      } else if (!l.trim()) {
        flushPara(); flushList();
      } else {
        flushList();
        para.push(l);
      }
    }
    flushPara(); flushList();
  });
  return <div className="prose-jarvis">{blocks}</div>;
}
