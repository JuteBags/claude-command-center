// Files (owner, 29 Dec 2026): what the agents made comes first, newest first, each row a link to the thing itself.
// Then the projects, by the agents who work in them. The file browser is one tap in (#/files/all).
import { useEffect, useMemo, useState } from 'react';
import { api, WORKSPACE } from '../api.ts';
import { getState, useStore } from '../store.ts';
import type { AgentView } from '../types.ts';
import { ago, base, go } from '../util.ts';
import { boxArtifact, collectArtifacts, pubArtifact, tsOf, type Artifact } from './Artifacts.tsx';
import { ArtRow, openWork, PicGrid } from './Work.tsx';
import { byKind, madeKind, type MadeKind } from '@/ui/made';
import { Avatar } from './Avatar.tsx';
import { Icon } from './Icon.tsx';
import { ListSkeleton } from '@/ui/skeleton';

/** The agents asked, most recent first; the box reads a transcript for each, so not all of them. */
const ASK = 12, ROWS = 3;
type Group = { id: string; arts: Artifact[] };
let kept: Group[] | null = null; // the last answer, so coming back paints at once

function useMade(): Group[] | null {
  const [groups, setGroups] = useState<Group[] | null>(kept);
  // A turn that ended may have made something.
  const turns = useStore((s) => s.agents.map((a) => `${a.id}${a.status === 'working' ? 1 : 0}`).sort().join());
  useEffect(() => {
    let alive = true;
    const load = async () => {
      const agents = [...getState().agents].sort((a, b) => b.lastActive - a.lastActive).slice(0, ASK);
      if (!agents.length) return;
      const pubs = await api.artifacts().catch(() => []);
      const out: Group[] = [];
      // One at a time: gentle on the box, and quick (it caches each answer).
      for (const a of agents) {
        if (!alive) return;
        let mine: Artifact[];
        if (getState().demo) mine = collectArtifacts(await api.chat(a.id).catch(() => [])).filter((x) => x.kind !== 'link');
        else mine = (await api.localArtifacts(a.id).catch(() => [])).map((f) => boxArtifact(f, a.id, a.cwd));
        const arts = [...pubs.filter((p) => p.agentId === a.id).map(pubArtifact), ...mine].sort((x, y) => tsOf(y.ts) - tsOf(x.ts));
        if (arts.length) out.push({ id: a.id, arts });
      }
      if (!alive) return;
      kept = out.sort((x, y) => tsOf(y.arts[0].ts) - tsOf(x.arts[0].ts));
      setGroups(kept);
    };
    const t = setTimeout(() => void load(), kept ? 600 : 0);
    const now = () => void load();
    window.addEventListener('ccc:artifacts', now);
    return () => { alive = false; clearTimeout(t); window.removeEventListener('ccc:artifacts', now); };
  }, [turns]);
  return groups;
}

/** Open a folder in the file browser: the work folder's when it is inside it, else the agent's own Files. */
function openFolder(a: AgentView | null, workRoot: string) {
  const root = workRoot.replace(/\/+$/, ''), cwd = a?.cwd.replace(/\/+$/, '') ?? root;
  if (a && root && cwd !== root && !cwd.startsWith(`${root}/`)) { go(`agent/${a.id}/files`); return; }
  try {
    sessionStorage.setItem(`ccc.files.${WORKSPACE}`, cwd === root ? '.' : cwd.slice(root.length + 1));
    sessionStorage.removeItem(`ccc.files.${WORKSPACE}.file`);
  } catch { /* private mode */ }
  go('files/all');
}

export function Made() {
  const groups = useMade();
  const agents = useStore((s) => s.agents);
  const none = useStore((s) => s.conn === 'live' && !s.agents.length); // no agents: nothing made, not "loading"
  const workRoot = useStore((s) => s.config?.workRoot ?? '');
  const [q, setQ] = useState('');
  const [kind, setKind] = useState<MadeKind | null>(null);
  const kinds = byKind((groups ?? []).flatMap((g) => g.arts));
  const has = (s: string) => s.toLowerCase().includes(q.trim().toLowerCase());
  const projects = useMemo(() => {
    const m = new Map<string, AgentView[]>();
    for (const a of agents) m.set(a.cwd, [...(m.get(a.cwd) ?? []), a]);
    return [...m.values()].map((as) => as.sort((x, y) => y.lastActive - x.lastActive)).sort((x, y) => y[0].lastActive - x[0].lastActive);
  }, [agents]);
  const made = (groups ?? []).flatMap((g) => {
    const a = agents.find((x) => x.id === g.id);
    if (!a) return [];
    const ofKind = kind ? g.arts.filter((x) => madeKind(x.kind) === kind) : g.arts;
    const arts = !q || has(a.name) ? ofKind : ofKind.filter((x) => has(x.title) || has(base(x.ref)));
    return arts.length ? [{ a, arts }] : [];
  });
  const places = projects.filter((as) => !q || has(base(as[0].cwd)) || as.some((a) => has(a.name)));
  return (
    <div className="made-page">
      <label className="search"><Icon name="search" size={18} /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a page, picture or project" aria-label="Find a page, picture or project" /></label>
      <section aria-labelledby="h-made">
        <h2 id="h-made" className="sec-h">Made for you</h2>
        {kinds.length > 1 ? <div className="kind-row" role="group" aria-label="Show only">
          {[null, ...kinds.map((k) => k.id)].map((k) => <button key={k ?? 'all'} type="button" className={`kind-chip ${kind === k ? 'on' : ''}`} aria-pressed={kind === k} onClick={() => setKind(k)}>{!k ? 'All' : k === 'documents' ? 'Docs' : kinds.find((x) => x.id === k)!.title}</button>)}
        </div> : null}
        {!groups && !none ? <ListSkeleton rows={4} label="Loading what your agents made" /> : made.length ? (
          <div className="slips">{made.slice(0, q ? 20 : 6).map(({ a, arts }) => (
            <div key={a.id} className="wk-list made-slip">
              <a className="from-head" href={`#/agent/${a.id}`}><span className="from-who"><span>from</span><Avatar agent={{ id: a.id, status: 'idle', unread: false }} size={26} /><b className="trunc">{a.name}</b></span><span className="from-time num">{ago(tsOf(arts[0].ts))}</span></a>
              {kind === 'pictures' ? <PicGrid arts={arts} agentId={a.id} /> : arts.slice(0, arts.length === ROWS + 1 ? ROWS + 1 : ROWS).map((x) => <ArtRow key={x.key} a={x} agentId={a.id} />)}
              {kind !== 'pictures' && arts.length > ROWS + 1 ? <button type="button" className="wk-row wk-more" onClick={() => openWork(a.id, null)}><span>{arts.length - ROWS} more</span><Icon name="next" size={15} /></button> : null}
            </div>
          ))}</div>
        ) : <p className="muted pad">{q ? `Nothing they made matches “${q}”.` : 'Pages, pictures and documents your agents make show up here.'}</p>}
      </section>
      <section aria-labelledby="h-proj">
        <h2 id="h-proj" className="sec-h">Projects</h2>
        <div className="wk-list">
          {places.map((as) => (
            <button key={as[0].cwd} type="button" className="wk-row" onClick={() => openFolder(as[0], workRoot)} title={as[0].folder ?? as[0].cwd}>
              <span className="wk-icon"><Icon name="folder" size={19} /></span>
              <span className="wk-name"><span className="trunc">{base(as[0].cwd)}</span><span className="wk-sub trunc">{as.map((a) => a.name).join(', ')}</span></span>
              <span className="wk-end">{ago(as[0].lastActive)}</span>
            </button>
          ))}
          {!q ? <button type="button" className="wk-row" onClick={() => openFolder(null, workRoot)} title={workRoot}>
            <span className="wk-icon"><Icon name="files" size={19} /></span><span className="wk-name"><span className="trunc">All files</span><span className="wk-sub trunc">Browse the whole work folder</span></span><Icon name="next" size={16} className="faint" />
          </button> : !places.length ? <p className="muted pad">No project matches.</p> : null}
        </div>
      </section>
    </div>
  );
}
