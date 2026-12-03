// Parts shared by what waits on you: diffs, tool input, Claude's mirrored menus and held messages, the key pad.
// Approvals and Claude's question form are answered by src/ui/decision.tsx.
import { useState } from 'react';
import { api } from '../api.ts';
import type { AgentView, Dialog } from '../types.ts';
import { ago, type DiffLine, useSyncing } from '../util.ts';
import { Icon } from './Icon.tsx';
import { Avatar } from './Avatar.tsx';

/** The approval the number keys act on: only one whose full card is on screen right now. */
/** The approval number keys answer, and when it took the spot (keys wait ARRIVE_MS after that, see ui/guard.ts). */
export const hotkeyTarget: { id: string | null; at: number } = { id: null, at: 0 };

export function Diff({ lines, max = 40 }: { lines: DiffLine[]; max?: number }) {
  const [all, setAll] = useState(false);
  const shown = all ? lines : lines.slice(0, max);
  return (
    <div className="diff" role="figure" aria-label="Changes">
      {shown.map((l, i) => (
        <div key={i} className={`dl ${l.t === '+' ? 'add' : l.t === '-' ? 'del' : ''}`}><span className="dl-sign">{l.t}</span>{l.s || ' '}</div>
      ))}
      {lines.length > max && !all ? <button className="link small diff-more" onClick={() => setAll(true)}>{lines.length - max} more lines</button> : null}
    </div>
  );
}

export const mcpServer = (tool: string) => /^mcp__(.+?)__/.exec(tool)?.[1]?.replace(/[-_]/g, ' ') ?? null;

/** Fields that hold code or a long text: shown as a block, in full. */
const CODEY = /^(text|code|script|javascript|js|query|sql|command|content|body|message|prompt|expression)$/i;

/** Any other tool's input, readable: code-like fields in full, the rest as name / value lines. */
export function InputView({ input }: { input: any }) {
  if (input == null) return null;
  if (typeof input !== 'object') return <pre className="cmd"><code>{String(input)}</code></pre>;
  const entries = Object.entries(input);
  const code = entries.filter(([k, v]) => typeof v === 'string' && (CODEY.test(k) || (v as string).includes('\n') || (v as string).length > 80));
  const rest = entries.filter((e) => !code.includes(e));
  return (
    <div className="input-view">
      {rest.length ? (
        <dl className="kv">{rest.map(([k, v]) => (
          <div key={k}><dt>{k}</dt><dd>{typeof v === 'string' ? v : JSON.stringify(v)}</dd></div>
        ))}</dl>
      ) : null}
      {code.map(([k, v]) => (
        <div key={k}><p className="faint small kv-label">{k}</p><pre className="cmd"><code>{String(v)}</code></pre></div>
      ))}
    </div>
  );
}

/** The menu's text without the title repeated, wrapped lines joined back into sentences. */
function bodyLines(d: Dialog): string[] {
  const out: string[] = [];
  for (const raw of d.body) {
    const l = raw.trim();
    if (!l || l === d.title.trim()) continue;
    const prev = out[out.length - 1];
    if (prev && !/[.:?!]$/.test(prev) && /^[a-z]/.test(l)) out[out.length - 1] = `${prev} ${l}`;
    else out.push(l);
  }
  return out.slice(0, 4);
}

/** "Esc to reject all" → "Reject all"; otherwise "Cancel". */
function escLabel(footer: string) {
  const m = /Esc to ([a-z ]+?)(?:\s*[·|]|$)/i.exec(footer ?? '');
  return m ? m[1].trim().replace(/^./, (c) => c.toUpperCase()) : 'Cancel';
}

export function DialogCard({ agent, dialog, inInbox }: { agent: AgentView; dialog: Dialog; inInbox?: boolean }) {
  const [busy, setBusy] = useState<number | null>(null);
  const stale = useSyncing();
  const choose = async (index: number, action: 'select' | 'toggle' | 'submit' | 'cancel' = 'select') => {
    setBusy(index);
    navigator.vibrate?.(10);
    try { await api.choose(agent.id, dialog.key, index, action, dialog.options.find((o) => o.index === index)?.label); } catch { /* toast shown */ } finally { setBusy(null); }
  };
  // A checkbox menu that draws its own action row ("Enable selected") needs no extra Submit.
  const ownAction = dialog.multi && dialog.options.some((o) => !o.checkbox);
  // Claude Code holding another session's message for a decision (#20): who sent it, what it says, and the answers.
  if (dialog.held) {
    const by = (l: string) => dialog.options.find((o) => o.label === l);
    const order = ['Deliver', 'Deny', 'Always deliver'].map(by).filter((o): o is NonNullable<typeof o> => !!o);
    return (
      <article className="card dialog held" aria-label={`${agent.name}: held message from ${dialog.held.from}`}>
        {inInbox ? (
          <a className="card-who" href={`#/agent/${agent.id}`}>
            <Avatar agent={agent} size={30} waiting />
            <span className="who-name">{agent.name}</span><span className="faint">{ago(agent.needsSince ?? agent.lastActive)}</span>
          </a>
        ) : null}
        <p className="dlg-title">Message from {dialog.held.from} is waiting</p>
        <p className="dlg-body faint small">It runs in another permission mode, so Claude holds it until you decide.</p>
        <blockquote className="held-preview">{dialog.held.preview || '(empty message)'}</blockquote>
        {dialog.held.shortened ? <p className="faint small">Shortened on screen; Claude gets the whole message if you deliver it.</p> : null}
        <div className="actions held-actions">
          {order.map((o) => (
            <button key={o.index} className={`btn ${o.label === 'Deliver' ? 'primary' : o.label === 'Deny' ? '' : 'ghost'}`} disabled={busy !== null || stale}
              onClick={() => void choose(o.index)}>
              {o.label}{busy === o.index ? <span className="spin" /> : null}
            </button>
          ))}
        </div>
      </article>
    );
  }
  return (
    <article className="card dialog" aria-label={`${agent.name} asks: ${dialog.title}`}>
      {inInbox ? (
        <a className="card-who" href={`#/agent/${agent.id}`}>
          <Avatar agent={agent} size={30} waiting />
          <span className="who-name">{agent.name}</span><span className="faint">{ago(agent.needsSince ?? agent.lastActive)}</span>
        </a>
      ) : null}
      <p className="dlg-title">{dialog.title}</p>
      {bodyLines(dialog).map((b, i) => <p key={i} className={`dlg-body ${/^([~/\\]|[A-Z]:\\)/.test(b) ? 'mono' : ''}`}>{b}</p>)}
      <div className="options" role="group">
        {dialog.options.map((o) => (
          <button key={o.index} className={`option ${o.checkbox ? 'check' : ''} ${o.checked ? 'on' : ''}`} disabled={busy !== null || stale}
            aria-pressed={o.checkbox ? o.checked : undefined}
            onClick={() => void choose(o.index, o.checkbox ? 'toggle' : 'select')}>
            {o.checkbox ? <span className="box">{o.checked ? <Icon name="check" size={14} /> : null}</span> : null}
            <span>{o.label}</span>
            {busy === o.index ? <span className="spin" /> : null}
          </button>
        ))}
      </div>
      <div className="actions">
        {dialog.multi && !ownAction ? <button className="btn primary" onClick={() => void choose(-1, 'submit')}>Submit</button> : null}
        <button className="btn ghost" onClick={() => void choose(-1, 'cancel')}>{escLabel(dialog.footer)}</button>
        </div>
      <KeyPad agentId={agent.id} />
    </article>
  );
}

/** Direct keys for any menu: the safety net when the app can't fully read what Claude drew. */
export function KeyPad({ agentId }: { agentId: string }) {
  const [open, setOpen] = useState(false);
  const keys: [string, string][] = [['↑', 'up'], ['↓', 'down'], ['←', 'left'], ['→', 'right'], ['Space', 'space'], ['Tab', 'tab'], ['Enter', 'enter'], ['Esc', 'esc']];
  if (!open) return <button className="link-btn keypad-toggle" onClick={() => setOpen(true)}>Not matching the terminal? Use keys</button>;
  return (
    <div className="keypad" role="toolbar" aria-label="Send keys to Claude">
      {keys.map(([l, k]) => <button key={k} className="chip" onClick={() => { navigator.vibrate?.(6); void api.key(agentId, k); }}>{l}</button>)}
      <a className="chip" href={`#/agent/${agentId}/terminal`}><Icon name="terminal" size={14} />Terminal</a>
    </div>
  );
}
