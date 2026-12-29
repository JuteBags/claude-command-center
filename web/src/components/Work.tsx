// An agent's Work (owner, 29 Dec 2026): what it made, what it changed, what it runs, and its project folder, in one
// place. Replaces the Changes and Artifacts tabs; Files opens from here. The same rows sit under a reply in the chat,
// so a result is a link to the thing itself.
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import type { ChatItem } from '../types.ts';
import { ago, base, changes, go, shortPath } from '../util.ts';
import { ICON, LABEL, Preview, tsOf, type Artifact, type useArtifactList } from './Artifacts.tsx';
import { Diff } from './Cards.tsx';
import { Icon } from './Icon.tsx';
import { AgentProcs } from './Procs.tsx';
import { byKind, madeIn } from '@/ui/made';
import { ListSkeleton } from '@/ui/skeleton';

type Changed = ReturnType<typeof changes>[number];
type Arts = ReturnType<typeof useArtifactList>;
const selKey = (id: string) => `ccc.art.${id}`;
const CHG = 'chg:';

/** Open one thing in an agent's Work: an artifact by its key, or a changed file. */
export function openWork(agentId: string, what: { art: string } | { change: string } | null) {
  try {
    if (what) sessionStorage.setItem(selKey(agentId), 'art' in what ? what.art : CHG + what.change); else sessionStorage.removeItem(selKey(agentId));
  } catch { /* private mode */ }
  go(`agent/${agentId}/work`);
}

function Thumb({ a, agentId }: { a: Artifact; agentId: string }) {
  const [bad, setBad] = useState(false);
  if (a.kind !== 'image' || bad) return <span className="wk-icon"><Icon name={ICON[a.kind]} size={19} /></span>;
  return <img className="wk-icon" src={api.thumbUrl(a.root ?? agentId, a.ref, 96)} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />;
}
const Count = ({ f }: { f: Pick<Changed, 'add' | 'del'> }) => (
  <span className="num wk-end">{f.add ? <span className="plus">+{f.add}</span> : null}{f.del ? <span className="minus"> −{f.del}</span> : null}</span>
);

export function ArtRow({ a, agentId, on, when }: { a: Artifact; agentId: string; on?: boolean; when?: boolean }) {
  return (
    <button type="button" className={`wk-row ${on ? 'sel' : ''}`} onClick={() => openWork(agentId, { art: a.key })} title={a.ref}>
      <Thumb a={a} agentId={agentId} /><span className="wk-name trunc">{a.title}</span>
      <span className="wk-end">{LABEL[a.kind]}{when ? <> · {ago(tsOf(a.ts))}</> : null}</span>
    </button>
  );
}
/** Pictures as pictures: a small grid, each opening the full one. */
export function PicGrid({ arts, agentId, on, cut = 6 }: { arts: Artifact[]; agentId: string; on?: string; cut?: number }) {
  const [all, setAll] = useState(false);
  const shown = all || arts.length <= cut ? arts : arts.slice(0, cut);
  return (
    <>
      <div className="wk-pics">{shown.map((a) => <Pic key={a.key} a={a} agentId={agentId} on={on === a.key} />)}</div>
      {arts.length > cut ? <button type="button" className="wk-row wk-more wk-solo" aria-expanded={all} onClick={() => setAll(!all)}><span>{all ? 'Show fewer' : `Show all ${arts.length}`}</span><Icon name={all ? 'up' : 'down'} size={15} /></button> : null}
    </>
  );
}
function Pic({ a, agentId, on }: { a: Artifact; agentId: string; on: boolean }) {
  const [bad, setBad] = useState(false);
  const id = a.root ?? agentId;
  return (
    <button type="button" className={`wk-pic ${on ? 'sel' : ''}`} onClick={() => openWork(agentId, { art: a.key })} title={a.ref}>
      {bad ? <span className="wk-pic-none"><Icon name="image" size={22} /></span> : <img src={a.kind === 'svg' ? api.fileUrl(id, a.ref) : api.thumbUrl(id, a.ref, 320)} alt="" loading="lazy" decoding="async" onError={() => setBad(true)} />}
      <span className="trunc">{a.title}</span>
    </button>
  );
}
export function ChangeRow({ f, agentId, cwd, on }: { f: Changed; agentId: string; cwd: string; on?: boolean }) {
  const dir = shortPath(f.path, cwd).replace(/[/\\]?[^/\\]*$/, '');
  return (
    <button type="button" className={`wk-row ${on ? 'sel' : ''}`} onClick={() => openWork(agentId, { change: f.path })} title={f.path}>
      <span className="wk-icon"><Icon name="files" size={19} /></span>
      <span className="wk-name"><span className="trunc">{base(f.path)}</span>{dir ? <span className="wk-sub trunc">{dir}</span> : null}</span><Count f={f} />
    </button>
  );
}

/** Under a finished reply: the pages, pictures and files that turn made or changed, each a link. */
export function MadeLinks({ work, from, to, reply, arts, agentId, cwd }: { work: ChatItem[]; from?: string; to?: string; reply: string; arts: Artifact[]; agentId: string; cwd: string }) {
  const { made, changed } = useMemo(() => madeIn(arts, changes(work), { from, to, reply }), [arts, work, from, to, reply]);
  const all = made.length + changed.length;
  if (!all) return null;
  const rows = [...made.map((a) => <ArtRow key={a.key} a={a} agentId={agentId} />), ...changed.map((f) => <ChangeRow key={f.path} f={f} agentId={agentId} cwd={cwd} />)];
  return (
    <div className="made" role="group" aria-label="What this turn made or changed">
      {rows.slice(0, all > 4 ? 3 : 4)}
      {all > 4 ? <button type="button" className="wk-row wk-more" onClick={() => openWork(agentId, null)}><span>{all - 3} more in Work</span><Icon name="next" size={15} /></button> : null}
    </div>
  );
}

function Group({ title, rows, end }: { title: string; rows: React.ReactNode[]; end?: React.ReactNode }) {
  const [all, setAll] = useState(false);
  const cut = 6;
  return (
    <section>
      <h2 className="sec-h">{title}{end}</h2>
      <div className="wk-list">{all || rows.length <= cut + 1 ? rows : rows.slice(0, cut)}
        {rows.length > cut + 1 ? <button type="button" className="wk-row wk-more" aria-expanded={all} onClick={() => setAll(!all)}><span>{all ? 'Show fewer' : `Show all ${rows.length}`}</span><Icon name={all ? 'up' : 'down'} size={15} /></button> : null}
      </div>
    </section>
  );
}

function ChangeView({ f, agentId, onBack }: { f: Changed; agentId: string; onBack?: () => void }) {
  return (
    <div className="art-preview">
      <header className="fx-head">
        {onBack ? <button className="icon-btn" onClick={onBack} aria-label="Back to the list"><Icon name="back" size={20} /></button> : null}
        <span className="fx-title trunc" title={f.path}>{base(f.path)}</span><Count f={f} />
        <button className="btn small" onClick={() => { try { sessionStorage.setItem(`ccc.files.${agentId}.file`, f.path); } catch { /* ignore */ } go(`agent/${agentId}/files`); }}>Open file</button>
      </header>
      <div className="art-body wk-diffs">{f.edits.map((e) => <Diff key={e.id} lines={e.diff} />)}</div>
    </div>
  );
}

export function Work({ agentId, cwd, arts, files, loading, desktop, beside, onView }: {
  agentId: string; cwd: string; arts: Arts; files: Changed[]; loading: boolean; desktop: boolean;
  /** Beside the chat on a laptop: the list alone; a row opens in the main pane. */
  beside?: boolean; onView?: (open: boolean) => void;
}) {
  const [sel, setSel] = useState<string | null>(() => (beside ? null : sessionStorage.getItem(selKey(agentId))));
  const list = arts.list;
  const art = sel && !sel.startsWith(CHG) ? list.find((a) => a.key === sel || a.ref.replace(/\/+$/, '') === sel.replace(/\/+$/, '')) : undefined;
  const chg = sel?.startsWith(CHG) ? files.find((f) => f.path === sel.slice(CHG.length)) : undefined;
  const first = desktop && !beside && !art && !chg ? byKind(list)[0]?.arts[0] : undefined;
  const view = art ?? first;
  const close = () => { setSel(null); sessionStorage.removeItem(selKey(agentId)); };
  const viewing = !!(art || chg);
  useEffect(() => { onView?.(viewing); }, [viewing]); // eslint-disable-line react-hooks/exhaustive-deps
  // Rows inside this pane select in place; the ones in the chat or beside it navigate here (openWork).
  const pick = (e: React.MouseEvent) => {
    if (beside || !(e.target as HTMLElement).closest('.wk-pic, .wk-row:not(.wk-more):not(.wk-go)')) return;
    requestAnimationFrame(() => setSel(sessionStorage.getItem(selKey(agentId))));
  };
  if (loading && !list.length) return <div className="work"><ListSkeleton rows={4} label="Loading the work" /></div>;
  const back = desktop ? undefined : close;
  const pane = chg ? <ChangeView key={chg.path} f={chg} agentId={agentId} onBack={back} /> : view ? <Preview key={view.key} a={view} agentId={agentId} onBack={back} onReload={arts.reload} /> : null;
  if (!desktop && (chg || art)) return <div className="arts">{pane}</div>;
  const tot = files.reduce((a, f) => ({ add: a.add + f.add, del: a.del + f.del }), { add: 0, del: 0 });
  const listing = (
    <div className={`work ${beside ? 'beside' : ''}`} onClick={pick}>
      <section>
        <h2 className="sec-h">Files</h2>
        <div className="wk-list"><button type="button" className="wk-row wk-go" onClick={() => go(`agent/${agentId}/files`)} title={cwd}>
          <span className="wk-icon"><Icon name="folder" size={19} /></span><span className="wk-name"><span className="trunc">All files</span><span className="wk-sub trunc">{base(cwd)}</span></span><Icon name="next" size={16} className="faint" />
        </button></div>
      </section>
      {list.length ? byKind(list).map((g) => (g.id === 'pictures'
        ? <section key={g.id}><h2 className="sec-h">{g.title}</h2><PicGrid arts={g.arts} agentId={agentId} on={view?.key} /></section>
        : <Group key={g.id} title={g.title} rows={g.arts.map((a) => <ArtRow key={a.key} a={a} agentId={agentId} on={view?.key === a.key} when />)} />))
        : !files.length ? <p className="wk-empty">Pages, pictures and changed files show up here as {beside ? 'it works' : 'this agent works'}.</p> : null}
      {files.length ? <Group title="Changed" end={<Count f={tot} />} rows={files.map((f) => <ChangeRow key={f.path} f={f} agentId={agentId} cwd={cwd} on={chg?.path === f.path} />)} /> : null}
      <AgentProcs agentId={agentId} />
    </div>
  );
  if (!desktop || beside || !pane) return listing;
  return <div className="arts desk">{listing}<div className="arts-view">{pane}</div></div>;
}
