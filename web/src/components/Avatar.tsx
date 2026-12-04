// An agent's face: its own pictogram on its own coloured tile, handed out in creation order so agents
// rarely look alike, and kept across renames. The ring around it says its state:
// amber pulse = needs you, blue arc = working, green dot = new result, dimmed = asleep.
import { getState } from '../store.ts';
import type { AgentView } from '../types.ts';

function hash(s: string) { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; }

// Outline pictograms on a 24 grid.
const ICONS: Record<string, string> = {
  rocket: 'M12 3c3 2 4.5 5.5 4 10l-2 3h-4l-2-3c-.5-4.5 1-8 4-10zM12 9.5a1.5 1.5 0 100 .01M8 13l-3 2 1 3 3-1M16 13l3 2-1 3-3-1M11 19.5l1 1.5 1-1.5',
  leaf: 'M5 19c0-8 5-13 14-14 0 9-5 14-13 14zM5 19l8-8',
  bolt: 'M13 3L5 13h6l-1 8 8-10h-6z',
  cube: 'M12 3l8 4.5v9L12 21l-8-4.5v-9zM4 7.5l8 4.5 8-4.5M12 12v9',
  flask: 'M9 3h6M10 3v6l-5 9a2 2 0 002 3h10a2 2 0 002-3l-5-9V3M7.5 15h9',
  compass: 'M12 21a9 9 0 100-18 9 9 0 000 18zM15.5 8.5l-2 5-5 2 2-5z',
  anchor: 'M12 7a2 2 0 100-4 2 2 0 000 4zM12 7v14M8 11h8M4 13a8 8 0 0016 0',
  feather: 'M19 5c-6 0-11 4-12 12l-2 3M7 17h6c3 0 6-4 6-12M10 13h6',
  flame: 'M12 21c-4 0-6.5-2.5-6.5-6 0-4 3.5-6 4-10 2.5 1.5 4 4 4 6 1-1 1.5-2 1.5-3 2 1.5 3.5 4 3.5 7 0 3.5-2.5 6-6.5 6zM12 21c-1.5 0-2.5-1-2.5-2.5S12 15 12 15s2.5 2 2.5 3.5S13.5 21 12 21z',
  gem: 'M7 4h10l4 5-9 11L3 9zM3 9h18M9.5 4L8 9l4 11 4-11-1.5-5',
  planet: 'M12 17a5 5 0 100-10 5 5 0 000 10zM4 15.5c-1.5 1.5-1.5 2.5-.5 3 1.5.8 6-1 10.5-4.5S20.5 7 20 5.5c-.3-.9-1.5-.9-3 0',
  wave: 'M3 10c2 0 2-2 4.5-2S10 10 12 10s2-2 4.5-2S19 10 21 10M3 15c2 0 2-2 4.5-2S10 15 12 15s2-2 4.5-2S19 15 21 15',
  mountain: 'M3 19l6-10 4 6 2-3 6 7zM9 9l1.5 2.5',
  bird: 'M4 12c3 0 5-2 6-5 1 3 3 5 6 5l4-2-1.5 4c-1 3-4 5-8 5-3 0-5.5-2-6.5-4M16 9.5h.01',
  key: 'M8 15a4 4 0 110-8 4 4 0 010 8zM12 11h9M18 11v3M21 11v2',
  sun: 'M12 16a4 4 0 100-8 4 4 0 000 8zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4',
  cloud: 'M7 18a4 4 0 01-.5-8 6 6 0 0111.4 1.5A3.5 3.5 0 0117.5 18z',
  crown: 'M4 18h16M5 15l-1-8 5 4 3-6 3 6 5-4-1 8z',
  fish: 'M3 12c3-4 7-6 11-5 3 .8 5 3 6 5-1 2-3 4.2-6 5-4 1-8-1-11-5zM3 12l-1-3M3 12l-1 3M15.5 10.5h.01',
  shell: 'M12 20a8 8 0 01-8-8 8 8 0 0116 0M12 20V9M12 20l-5-8M12 20l5-8',
  chip: 'M7 7h10v10H7zM10 10h4v4h-4zM10 4v3M14 4v3M10 17v3M14 17v3M4 10h3M4 14h3M17 10h3M17 14h3',
  owl: 'M6 5l2 2a6 6 0 018 0l2-2v9a6 6 0 01-12 0zM9.5 11.5h.01M14.5 11.5h.01M11 15l1 1 1-1',
  tree: 'M12 3l6 8h-3l4 6H5l4-6H6zM12 17v4',
  moon: 'M19 14.5A8 8 0 019.5 5 7 7 0 1019 14.5z',
};
// The 14 most distinct silhouettes, in the order the server assigns them (look.icon 0–13). With 12 hues,
// two agents never look alike at a glance.
const NAMES = ['rocket', 'leaf', 'bolt', 'cube', 'flask', 'planet', 'anchor', 'flame', 'gem', 'bird', 'key', 'crown', 'fish', 'sun'];
// Hues picked to stay apart from each other and from the state colours' meaning (tile is muted, ring is bright).
const HUES = [12, 32, 48, 95, 145, 172, 195, 215, 262, 290, 320, 345];

function hashLook(id: string) {
  const h = hash(id);
  return { icon: NAMES[h % NAMES.length], hue: HUES[(h >>> 7) % HUES.length] };
}

// Looks are handed out in creation order, so no two agents share a pictogram (until all 24 are taken)
// and hues spread evenly. An agent keeps its look as long as older agents stay; the id seeds the start.
let seenAgents: unknown = null;
let looks = new Map<string, { icon: string; hue: number }>();
function registry() {
  const agents = getState().agents;
  if (agents === seenAgents) return looks;
  seenAgents = agents;
  looks = new Map();
  const usedIcons = new Set<string>();
  const hueUse = new Map<number, number>();
  for (const a of [...agents].sort((x, y) => x.createdAt - y.createdAt || x.id.localeCompare(y.id))) {
    const h = hash(a.id);
    if (usedIcons.size >= NAMES.length) usedIcons.clear();
    let i = h % NAMES.length;
    while (usedIcons.has(NAMES[i])) i = (i + 1) % NAMES.length;
    usedIcons.add(NAMES[i]);
    const least = Math.min(...HUES.map((x) => hueUse.get(x) ?? 0));
    let j = (h >>> 7) % HUES.length;
    while ((hueUse.get(HUES[j]) ?? 0) > least) j = (j + 1) % HUES.length;
    hueUse.set(HUES[j], (hueUse.get(HUES[j]) ?? 0) + 1);
    looks.set(a.id, { icon: NAMES[i], hue: HUES[j] });
  }
  return looks;
}
/** The server stores each agent's look at creation (stable for life); older daemons fall back to the client's. */
export function agentLook(id: string) {
  const look = getState().agents.find((a) => a.id === id)?.look;
  if (look) return { icon: NAMES[look.icon % NAMES.length], hue: HUES[look.hue % HUES.length] };
  return registry().get(id) ?? hashLook(id);
}

export function Avatar({ agent, size = 40, waiting }: { agent: Pick<AgentView, 'id' | 'status' | 'unread'>; size?: number; waiting?: boolean }) {
  const { icon, hue } = agentLook(agent.id);
  const st = waiting ? 'needs-you' : agent.status;
  const busy = st === 'working' || st === 'starting' || st === 'closing';
  return (
    <span className={`avatar st-${st}`} style={{ width: size, height: size, ['--h' as string]: hue }} aria-hidden="true">
      <svg viewBox="0 0 40 40" width={size} height={size} className="avatar-ring">
        <rect className="ring-base" x="1.1" y="1.1" width="37.8" height="37.8" rx="12.5" pathLength="100" />
        {busy ? <rect className="ring-arc" x="1.1" y="1.1" width="37.8" height="37.8" rx="12.5" pathLength="100" /> : null}
      </svg>
      <span className="avatar-tile">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round">
          <path d={ICONS[icon]} />
        </svg>
      </span>
      {agent.unread && st !== 'needs-you' ? <span className="avatar-dot" /> : null}
    </span>
  );
}
