// The Artifacts tab: everything the agent made that you'd want to look at, gathered from the conversation —
// claude.ai artifact links, and the HTML, Markdown, SVG and image files it wrote — with a preview.
// Local HTML renders in a sandboxed frame (served under CSP sandbox, so it can't touch CCC).
// claude.ai pages refuse to be embedded, so those open on claude.ai in a new tab.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import type { ChatItem } from '../types.ts';
import { ago, base, shortPath } from '../util.ts';
import { Icon } from './Icon.tsx';
import { Md } from './Md.tsx';

export interface Artifact { key: string; kind: 'link' | 'html' | 'md' | 'image' | 'svg'; title: string; ref: string; ts: string }

const LINK = /https?:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/g;
const FILE = /\.(html?|md|markdown|svg|png|jpe?g|gif|webp)$/i;
const kindOf = (p: string): Artifact['kind'] => (/\.html?$/i.test(p) ? 'html' : /\.(md|markdown)$/i.test(p) ? 'md' : /\.svg$/i.test(p) ? 'svg' : 'image');

export function collectArtifacts(items: ChatItem[]): Artifact[] {
  const out = new Map<string, Artifact>();
  const add = (a: Artifact) => { out.delete(a.key); out.set(a.key, a); };
  for (const it of items) {
    const texts: string[] = [];
    if (it.kind === 'assistant') texts.push(it.text);
    if (it.kind === 'tool' && it.result) texts.push(it.result);
    for (const t of texts) {
      for (const m of t.matchAll(LINK)) {
        const label = new RegExp(`\\[([^\\]]+)\\]\\(${m[0].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}\\)`).exec(t)?.[1];
        add({ key: m[0], kind: 'link', title: label ?? 'Artifact', ref: m[0], ts: it.ts });
      }
      if (it.kind === 'assistant') for (const m of t.matchAll(/!\[([^\]]*)\]\(([^)\s]+)\)/g)) {
        if (/^https?:/i.test(m[2])) continue;
        add({ key: m[2], kind: kindOf(m[2]), title: m[1] || base(m[2]), ref: m[2], ts: it.ts });
      }
    }
    if (it.kind === 'tool' && !it.error && (it.name === 'Write' || it.name === 'Edit') && typeof it.input?.file_path === 'string' && FILE.test(it.input.file_path)) {
      add({ key: it.input.file_path, kind: kindOf(it.input.file_path), title: base(it.input.file_path), ref: it.input.file_path, ts: it.ts });
    }
  }
  return [...out.values()].reverse();
}

const ICON: Record<Artifact['kind'], string> = { link: 'link', html: 'globe', md: 'files', svg: 'image', image: 'image' };
const LABEL: Record<Artifact['kind'], string> = { link: 'claude.ai', html: 'Web page', md: 'Document', svg: 'Image', image: 'Image' };

export function Artifacts({ agentId, cwd, items, desktop }: { agentId: string; cwd: string; items: ChatItem[] | undefined; desktop: boolean }) {
  const list = useMemo(() => collectArtifacts(items ?? []), [items]);
  const key = `ccc.art.${agentId}`;
  const [sel, setSel] = useState<string | null>(() => sessionStorage.getItem(key));
  const pick = (k: string | null) => { setSel(k); try { if (k) sessionStorage.setItem(key, k); else sessionStorage.removeItem(key); } catch { /* ignore */ } };
  const cur = list.find((a) => a.key === sel) ?? (desktop ? list[0] : undefined);

  if (!items) return <div className="arts"><p className="faint center pad">Loading…</p></div>;
  if (!list.length) {
    return (
      <div className="arts empty-state">
        <Icon name="image" size={30} />
        <p className="quiet-big">Nothing to preview yet</p>
        <p className="muted">Web pages, documents, images and claude.ai artifacts this agent makes show up here.</p>
      </div>
    );
  }
  const listView = (
    <div className="arts-list" role="list">
      {list.map((a) => (
        <button key={a.key} role="listitem" className={`art-row ${cur?.key === a.key ? 'sel' : ''}`} onClick={() => pick(a.key)}>
          <span className={`art-icon k-${a.kind}`}><Icon name={ICON[a.kind]} size={18} /></span>
          <span className="art-text"><span className="art-title trunc">{a.title}</span><span className="faint small trunc">{LABEL[a.kind]} · {a.kind === 'link' ? a.ref.replace(/^https?:\/\//, '') : shortPath(a.ref, cwd)}</span></span>
          <span className="faint small">{ago(a.ts)}</span>
        </button>
      ))}
    </div>
  );
  if (!desktop && cur) {
    return <div className="arts"><Preview a={cur} agentId={agentId} onBack={() => pick(null)} /></div>;
  }
  return (
    <div className={`arts ${desktop ? 'desk' : ''}`}>
      {listView}
      {desktop && cur ? <div className="arts-view"><Preview a={cur} agentId={agentId} /></div> : null}
    </div>
  );
}

function Preview({ a, agentId, onBack }: { a: Artifact; agentId: string; onBack?: () => void }) {
  const [md, setMd] = useState<string | null>(null);
  useEffect(() => {
    setMd(null);
    if (a.kind === 'md') void api.readText(agentId, a.ref).then((d) => setMd(d.text)).catch(() => setMd('*Could not open this file.*'));
  }, [a.key, a.kind, a.ref, agentId]);
  return (
    <div className="art-preview">
      <header className="fx-head">
        {onBack ? <button className="icon-btn" onClick={onBack} aria-label="Back to the list"><Icon name="back" size={20} /></button> : null}
        <span className="fx-title trunc" title={a.ref}>{a.title}</span>
        <div className="fx-actions">
          {a.kind === 'link' ? <a className="btn small primary" href={a.ref} target="_blank" rel="noopener noreferrer">Open</a>
            : a.kind === 'html' ? <a className="btn small" href={api.fileViewUrl(agentId, a.ref)} target="_blank" rel="noopener noreferrer">Full screen</a> : null}
        </div>
      </header>
      <div className="art-body">
        {a.kind === 'html' ? <iframe className="art-frame" src={api.fileViewUrl(agentId, a.ref)} sandbox="allow-scripts" title={a.title} />
          : a.kind === 'md' ? (md === null ? <p className="faint center pad">Opening…</p> : <div className="fx-md"><Md text={md} fileBase={agentId} /></div>)
          : a.kind === 'image' || a.kind === 'svg' ? <div className="fx-img"><img src={api.fileUrl(agentId, a.ref)} alt={a.title} /></div>
          : (
            <div className="art-link">
              <Icon name="link" size={28} />
              <p className="quiet-big">Opens on claude.ai</p>
              <p className="muted">claude.ai pages can’t be shown inside another site. Open it in a new tab; you’ll need to be signed in to claude.ai.</p>
              <div className="actions center">
                <a className="btn primary" href={a.ref} target="_blank" rel="noopener noreferrer">Open artifact</a>
                <button className="btn" onClick={() => void navigator.clipboard?.writeText(a.ref)}>Copy link</button>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}
