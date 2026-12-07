// Artifacts, previewed inside CCC.
//  • Published claude.ai artifacts: CCC keeps the page the agent published from; it renders in a sandboxed
//    frame (signed, same-origin, no cookies, no allow-same-origin). "Open in Claude" is a small link.
//  • Local files the agent made this session: .html (sandboxed), .md, .pdf, .svg, images. The box finds them
//    (written, made by a script, or moved since), so the list covers the whole session, not just the chat on screen.
//  • Only artifacts no agent here published (typed decks/docs) open in Claude.
// A claude.ai artifact link anywhere in a reply opens the full-screen viewer (openArtifact).
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, WORKSPACE, type LocalArtifact, type PublishedArtifact } from '../api.ts';
import { toast } from '../store.ts';
import type { ChatItem } from '../types.ts';
import { ago, base, shortPath } from '../util.ts';
import { AgentProcs } from './Procs.tsx';
import { Icon } from './Icon.tsx';
import { Md } from './Md.tsx';
import { Sheet } from './Sheet.tsx';
import { ListSkeleton } from '@/ui/skeleton';

export interface Artifact { key: string; kind: 'link' | 'html' | 'md' | 'pdf' | 'image' | 'svg' | 'published'; title: string; ref: string; ts: string | number; pub?: PublishedArtifact; /** Whose files: the agent's, or the work folder's (a file outside the agent's folder). */ root?: string }

const LINK = /https?:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/g;
const FILE = /\.(html?|md|markdown|svg|png|jpe?g|gif|webp)$/i;
const kindOf = (p: string): Artifact['kind'] => (/\.html?$/i.test(p) ? 'html' : /\.(md|markdown)$/i.test(p) ? 'md' : /\.svg$/i.test(p) ? 'svg' : 'image');
const sameLink = (a: string, b: string) => a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

export function collectArtifacts(items: ChatItem[], files = true): Artifact[] {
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
    if (files && it.kind === 'tool' && !it.error && (it.name === 'Write' || it.name === 'Edit') && typeof it.input?.file_path === 'string' && FILE.test(it.input.file_path)) {
      add({ key: it.input.file_path, kind: kindOf(it.input.file_path), title: base(it.input.file_path), ref: it.input.file_path, ts: it.ts });
    }
  }
  return [...out.values()].reverse();
}

/** The box's list of local files the agent made (null until it answers, or if it can't): refreshed as the chat grows. */
function useLocal(agentId: string, n: number) {
  const [list, setList] = useState<LocalArtifact[] | null>(null);
  useEffect(() => {
    let live = true;
    if (!agentId) return;
    const t = setTimeout(() => { void api.localArtifacts(agentId).then((l) => { if (live) setList(l); }).catch(() => {}); }, list ? 1500 : 0);
    return () => { live = false; clearTimeout(t); };
  }, [agentId, n]); // eslint-disable-line react-hooks/exhaustive-deps
  return list;
}

/** Published artifacts for an agent, kept fresh when a new one is published. */
function usePublished(agentId: string) {
  const [list, setList] = useState<PublishedArtifact[]>([]);
  const load = useCallback(() => { if (agentId) void api.artifacts(agentId).then(setList).catch(() => {}); }, [agentId]);
  useEffect(() => {
    load();
    const f = (e: Event) => { const id = (e as CustomEvent).detail; if (!id || id === agentId) load(); };
    window.addEventListener('ccc:artifacts', f);
    return () => window.removeEventListener('ccc:artifacts', f);
  }, [agentId, load]);
  return { list, reload: load };
}

const ICON: Record<Artifact['kind'], string> = { link: 'link', published: 'globe', html: 'globe', md: 'files', pdf: 'files', svg: 'image', image: 'image' };
const LABEL: Record<Artifact['kind'], string> = { link: 'Opens in Claude', published: 'Artifact', html: 'Web page', md: 'Document', pdf: 'PDF', svg: 'Image', image: 'Image' };
const tsOf = (t: string | number) => (typeof t === 'number' ? t : Date.parse(t));

/**
 * An agent's artifacts: the box's local files, published ones and claude.ai links in the chat, newest first. The
 * tab and its count share it. `refresh`: a value that changes when the box's list may have (the chat growing in
 * the tab; a turn ending for the count, so a closed tab doesn't ask on every message).
 */
export function useArtifactList(agentId: string, cwd: string, items: ChatItem[] | undefined, refresh: number) {
  const { list: pubs, reload } = usePublished(agentId);
  const files = useLocal(agentId, refresh);
  const list = useMemo(() => {
    // The box's list, when it has answered, covers the files (and only ones still there); the chat adds links.
    const local = collectArtifacts(items ?? [], !files);
    const inAgent = (p: string) => p === cwd || p.startsWith(cwd.replace(/\/+$/, '') + '/');
    const boxFiles: Artifact[] = (files ?? []).map((f) => ({ key: f.path, kind: f.kind, title: f.title, ref: f.path, ts: f.mtime, root: inAgent(f.path) ? agentId : WORKSPACE }));
    const published: Artifact[] = pubs.map((p) => ({ key: p.url, kind: 'published', title: p.title || 'Artifact', ref: p.url, ts: p.updatedAt, pub: p }));
    const rest = local.filter((l) => !(l.kind === 'link' && pubs.some((p) => sameLink(p.url, l.ref))) && !boxFiles.some((f) => f.key === l.key));
    return [...published, ...boxFiles, ...rest].sort((a, b) => tsOf(b.ts) - tsOf(a.ts));
  }, [items, pubs, files, cwd, agentId]);
  return { list, pubs, files, reload };
}

export function Artifacts({ agentId, cwd, items, desktop }: { agentId: string; cwd: string; items: ChatItem[] | undefined; desktop: boolean }) {
  const { list, pubs, files, reload } = useArtifactList(agentId, cwd, items, items?.length ?? 0);
  const key = `ccc.art.${agentId}`;
  const [sel, setSel] = useState<string | null>(() => sessionStorage.getItem(key));
  const pick = (k: string | null) => { setSel(k); try { if (k) sessionStorage.setItem(key, k); else sessionStorage.removeItem(key); } catch { /* ignore */ } };
  const cur = list.find((a) => a.key === sel || (a.kind === 'published' && sel && sameLink(a.ref, sel))) ?? (desktop ? list[0] : undefined);

  if (!items && !pubs.length && !files?.length) return <div className="arts"><ListSkeleton rows={3} label="Loading the artifacts" /></div>;
  if (!list.length) {
    return (
      <div className="arts empty-state">
        <AgentProcs agentId={agentId} />
        <Icon name="image" size={30} />
        <p className="quiet-big">Nothing to preview yet</p>
        <p className="muted">Artifacts, web pages, documents and images this agent makes show up here.</p>
      </div>
    );
  }
  const listView = (
    <div className="arts-list">
      <AgentProcs agentId={agentId} />
      <div role="list">
      {list.map((a) => (
        <button key={a.key} role="listitem" className={`art-row ${cur?.key === a.key ? 'sel' : ''}`} onClick={() => pick(a.key)}>
          <span className={`art-icon k-${a.kind}`}><Icon name={ICON[a.kind]} size={18} /></span>
          <span className="art-text"><span className="art-title trunc">{a.title}</span><span className="faint small trunc">{LABEL[a.kind]}{a.kind === 'published' || a.kind === 'link' ? '' : ` · ${shortPath(a.ref, cwd)}`}</span></span>
          <span className="faint small">{ago(tsOf(a.ts))}</span>
        </button>
      ))}
      </div>
    </div>
  );
  if (!desktop && cur) return <div className="arts"><Preview a={cur} agentId={agentId} onBack={() => pick(null)} onReload={reload} /></div>;
  return (
    <div className={`arts ${desktop ? 'desk' : ''}`}>
      {listView}
      {desktop && cur ? <div className="arts-view"><Preview a={cur} agentId={agentId} onReload={reload} /></div> : null}
    </div>
  );
}

/** The published page itself: a sandboxed frame (html) or rendered Markdown. */
export function PublishedFrame({ pub }: { pub: PublishedArtifact }) {
  const [md, setMd] = useState<string | null>(null);
  useEffect(() => {
    if (pub.kind !== 'markdown') return;
    setMd(null);
    void fetch(pub.viewUrl).then((r) => (r.ok ? r.text() : Promise.reject(r.status))).then(setMd).catch(() => setMd('*This preview has expired. Tap Reload.*'));
  }, [pub.viewUrl, pub.kind]);
  if (!pub.available) return <div className="art-link"><p className="muted">The page this was published from is gone from the machine.</p><a className="btn primary" href={pub.url} target="_blank" rel="noopener noreferrer">Open in Claude</a></div>;
  if (pub.kind === 'markdown') return md === null ? <p className="faint center pad">Opening…</p> : <div className="fx-md"><Md text={md} /></div>;
  return <div className="art-zoom"><iframe key={pub.viewUrl} className="art-frame" src={pub.viewUrl} sandbox="allow-scripts allow-popups allow-forms" title={pub.title} /></div>;
}

function Preview({ a, agentId: chatId, onBack, onReload }: { a: Artifact; agentId: string; onBack?: () => void; onReload: () => void }) {
  const agentId = a.root ?? chatId;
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
          {a.kind === 'published' ? <button className="icon-btn" onClick={onReload} aria-label="Reload" title="Reload"><Icon name="refresh" size={17} /></button> : null}
          {a.kind === 'published' || a.kind === 'link' ? <a className="link-btn small" href={a.ref} target="_blank" rel="noopener noreferrer">Open in Claude</a>
            : a.kind === 'html' || a.kind === 'pdf' ? <a className="btn small" href={api.fileViewUrl(agentId, a.ref)} target="_blank" rel="noopener noreferrer">{a.kind === 'pdf' ? 'Open' : 'Full screen'}</a> : null}
        </div>
      </header>
      <div className="art-body">
        {a.kind === 'published' && a.pub ? <PublishedFrame pub={a.pub} />
          : a.kind === 'html' ? <div className="art-zoom"><iframe className="art-frame" src={api.fileViewUrl(agentId, a.ref)} sandbox="allow-scripts" title={a.title} /></div>
          : a.kind === 'pdf' ? <PdfView url={api.fileViewUrl(agentId, a.ref)} title={a.title} />
          : a.kind === 'md' ? (md === null ? <p className="faint center pad">Opening…</p> : <div className="fx-md"><Md text={md} fileBase={agentId} /></div>)
          : a.kind === 'image' || a.kind === 'svg' ? <div className="fx-img"><img src={api.fileUrl(agentId, a.ref)} alt={a.title} /></div>
          : (
            <div className="art-link">
              <Icon name="link" size={28} />
              <p className="quiet-big">Opens in Claude</p>
              <p className="muted">This one wasn’t published by an agent on this machine (for example a deck or document made from a type), so it can only be viewed on claude.ai.</p>
              <div className="actions center">
                <a className="btn primary" href={a.ref} target="_blank" rel="noopener noreferrer">Open in Claude</a>
                <button className="btn" onClick={() => void navigator.clipboard?.writeText(a.ref)}>Copy link</button>
              </div>
            </div>
          )}
      </div>
    </div>
  );
}

/** A PDF: in a frame where the browser can show one (desktop), else a card that opens it in the browser's viewer. */
function PdfView({ url, title }: { url: string; title: string }) {
  const inline = typeof navigator !== 'undefined' && (navigator as any).pdfViewerEnabled === true && !matchMedia('(pointer: coarse)').matches;
  if (inline) return <iframe className="art-frame pdf" src={url} title={title} />;
  return (
    <div className="art-link">
      <Icon name="files" size={28} />
      <p className="quiet-big trunc">{title}</p>
      <p className="muted">Opens in your browser’s PDF viewer.</p>
      <div className="actions center"><a className="btn primary" href={url} target="_blank" rel="noopener noreferrer">Open PDF</a></div>
    </div>
  );
}

// ---------- full-screen viewer for artifact links in replies ----------

/** Open a claude.ai artifact link: in CCC when an agent here published it, otherwise in Claude. */
export function openArtifact(url: string) { window.dispatchEvent(new CustomEvent('ccc:open-artifact', { detail: url })); }

export function ArtifactViewer() {
  const [pub, setPub] = useState<PublishedArtifact | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const resolve = useCallback(async (u: string) => {
    const r = await api.resolveArtifact(u).catch(() => null);
    if (r && r.available) { setPub(r); setUrl(u); return; }
    setPub(null); setUrl(null);
    window.open(u, '_blank', 'noopener,noreferrer');
    toast('Opens in Claude: this one wasn’t published from this machine');
  }, []);
  useEffect(() => {
    const f = (e: Event) => void resolve((e as CustomEvent).detail as string);
    window.addEventListener('ccc:open-artifact', f);
    return () => window.removeEventListener('ccc:open-artifact', f);
  }, [resolve]);
  if (!pub || !url) return null;
  const close = () => { setPub(null); setUrl(null); };
  return (
    <Sheet title={pub.title || 'Artifact'} onClose={close} wide full>
      <div className="art-viewer">
        <div className="art-viewer-bar">
          <span className="faint small">{ago(pub.updatedAt)} ago</span>
          <button className="btn small ghost" onClick={() => void resolve(url)}><Icon name="refresh" size={15} />Reload</button>
          <a className="btn small" href={pub.url} target="_blank" rel="noopener noreferrer">Open in Claude</a>
        </div>
        <div className="art-body"><PublishedFrame pub={pub} /></div>
      </div>
    </Sheet>
  );
}
