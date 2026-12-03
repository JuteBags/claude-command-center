// The two things that wait on you: an approval (Allow / Always / Deny) and a mirrored Claude menu.
// Both are answerable where they appear: in the Inbox, and docked above an agent's composer.
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.ts';
import { setState } from '../store.ts';
import { DANGER, RISK_LABEL, type AgentView, type ApprovalView, type Dialog } from '../types.ts';
import { ago, diffCount, shortPath, toolDiff, type DiffLine, useSyncing } from '../util.ts';
import { Icon } from './Icon.tsx';
import { Avatar } from './Avatar.tsx';

/** The approval the number keys act on: only one whose full card is on screen right now. */
export const hotkeyTarget: { id: string | null } = { id: null };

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

const VERB: Record<string, string> = { Bash: 'Run', PowerShell: 'Run', Monitor: 'Watch', Edit: 'Edit', MultiEdit: 'Edit', Write: 'Create', NotebookEdit: 'Edit', WebFetch: 'Fetch', WebSearch: 'Search', Read: 'Read' };
function what(a: ApprovalView) {
  if (VERB[a.tool]) return VERB[a.tool];
  const mcp = /^mcp__(.+?)__(.+)$/.exec(a.tool);
  if (mcp) return `${mcp[2].replace(/_/g, ' ')}`;
  return a.tool;
}
const mcpServer = (tool: string) => /^mcp__(.+?)__/.exec(tool)?.[1]?.replace(/[-_]/g, ' ') ?? null;

/** Fields that hold code or a long text: shown as a block, in full. */
const CODEY = /^(text|code|script|javascript|js|query|sql|command|content|body|message|prompt|expression)$/i;

/** Any other tool's input, readable: code-like fields in full, the rest as name / value lines. */
function InputView({ input }: { input: any }) {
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

export function ApprovalCard({ a, agent, inInbox, hotkeys, timeoutSec, compact }: {
  a: ApprovalView; agent?: AgentView; inInbox?: boolean; hotkeys?: boolean; timeoutSec?: number; compact?: boolean;
}) {
  if (a.tool === 'AskUserQuestion') return <QuestionsCard a={a} agent={agent} inInbox={inInbox} />;
  return <ApprovalBody a={a} agent={agent} inInbox={inInbox} hotkeys={hotkeys} timeoutSec={timeoutSec} compact={compact} />;
}

function ApprovalBody({ a, agent, inInbox, hotkeys, timeoutSec, compact }: {
  a: ApprovalView; agent?: AgentView; inInbox?: boolean; hotkeys?: boolean; timeoutSec?: number; compact?: boolean;
}) {
  const [denying, setDenying] = useState(false);
  const [more, setMore] = useState(!compact);
  const stale = useSyncing();
  const [reason, setReason] = useState('');
  const isCmd = a.tool === 'Bash' || a.tool === 'PowerShell' || a.tool === 'Monitor';
  const diff = toolDiff(a.tool, a.input);
  const danger = a.risk.filter((r) => DANGER.includes(r));
  const path = typeof a.input?.file_path === 'string' ? shortPath(a.input.file_path, agent?.cwd) : null;
  const left = timeoutSec ? Math.max(0, Math.round((a.createdAt + timeoutSec * 1000 - Date.now()) / 60000)) : null;
  const ref = useRef<HTMLTextAreaElement>(null);
  const server = mcpServer(a.tool);
  useEffect(() => { if (denying) ref.current?.focus(); }, [denying]);
  // Keys answer only what you can read: this card must be showing its full detail.
  const keys = !!hotkeys && more && !denying;
  useEffect(() => {
    if (!keys) return;
    hotkeyTarget.id = a.id;
    return () => { if (hotkeyTarget.id === a.id) hotkeyTarget.id = null; };
  }, [keys, a.id]);

  return (
    <article className={`card approval ${danger.length ? 'is-danger' : ''}`} aria-label={`${a.agentName} wants to ${what(a)}`}>
      {inInbox ? (
        <a className="card-who" href={`#/agent/${a.agentId}`}>
          <Avatar agent={{ id: a.agentId, status: 'needs-you', unread: false }} size={30} />
          <span className="who-name">{a.agentName}</span><span className="faint">{ago(a.createdAt)}</span>
        </a>
      ) : null}
      <div className="ap-head">
        <span className="ap-verb">{what(a)}</span>
        {path ? <span className="ap-path">{path}</span> : server ? <span className="ap-path">{server}</span> : null}
        {diff ? <span className="ap-count num"><span className="plus">+{diffCount(diff).add}</span> <span className="minus">−{diffCount(diff).del}</span></span> : null}
      </div>
      {!more ? (
        <button className="ap-line" onClick={() => setMore(true)} title="Show details">
          <code className="trunc">{isCmd ? String(a.input?.command ?? a.summary) : path ?? a.summary}</code><Icon name="down" size={14} />
        </button>
      ) : (<>
        {isCmd ? <pre className="cmd"><code>{String(a.input?.command ?? a.summary)}</code></pre>
          : diff ? <Diff lines={diff} max={14} />
          : !path ? <InputView input={a.input} /> : null}
        {isCmd && a.input?.description ? <p className="ap-desc">{a.input.description}</p> : null}
      </>)}
      {danger.length ? (
        <p className="risk"><Icon name="shield" size={15} />{danger.map((r) => RISK_LABEL[r]).join(' · ')}</p>
      ) : null}

      {denying ? (
        <form className="deny-form" onSubmit={(e) => { e.preventDefault(); void api.decide(a.id, 'deny', reason || undefined); }}>
          <textarea ref={ref} rows={2} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Tell Claude why, or what to do instead" aria-label="Reason" />
          <div className="actions">
            <button type="submit" className="btn">Deny</button>
            <button type="button" className="btn" onClick={() => void api.decide(a.id, 'deny', reason || undefined, true)}>Deny and stop</button>
            <button type="button" className="btn ghost" onClick={() => setDenying(false)}>Back</button>
          </div>
        </form>
      ) : (
        <>
          {stale ? <p className="faint small stale-note"><span className="spin" />Reconnecting… answers unlock in a moment</p> : null}
          <div className="actions decide">
            <button className="btn" disabled={stale} onClick={() => void api.decide(a.id, 'deny')}>Deny{keys ? <kbd>3</kbd> : null}</button>
            <button className="btn primary" disabled={stale} onClick={() => void api.decide(a.id, 'allow')}>Allow{keys && !danger.length ? <kbd>1</kbd> : null}</button>
          </div>
          <div className="ap-more">
            {a.canAlways ? (
              <button className="link-btn" title={`Always allow: ${a.alwaysLabel}`} onClick={() => void api.decide(a.id, 'always')}>
                <span className="trunc">Always allow{a.alwaysLabel ? ` ${a.alwaysLabel}` : ''}</span>{keys && !danger.length ? <kbd>2</kbd> : null}
              </button>
            ) : null}
            <button className="link-btn" onClick={() => setDenying(true)}>Deny with a reason</button>
          </div>
        </>
      )}
      {left !== null && left <= 5 ? <p className="faint small">Falls back to the terminal in {left < 1 ? 'under a minute' : `${left}m`}</p> : null}
    </article>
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

// ---------- Claude's question form (AskUserQuestion), answered natively ----------

interface Q { question: string; header?: string; options?: { label: string; description?: string }[]; multiSelect?: boolean }

export function QuestionsCard({ a, agent, inInbox }: { a: ApprovalView; agent?: AgentView; inInbox?: boolean }) {
  const qs: Q[] = Array.isArray(a.input?.questions) ? a.input.questions : [];
  const [picked, setPicked] = useState<Record<number, string[]>>({});
  const [other, setOther] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const stale = useSyncing();
  const answerOf = (i: number) => (other[i]?.trim() ? other[i].trim() : (picked[i] ?? []).join(', '));
  const ready = qs.length > 0 && qs.every((_, i) => answerOf(i));
  const toggle = (i: number, label: string, multi?: boolean) => {
    setOther((o) => ({ ...o, [i]: '' }));
    setPicked((p) => {
      const cur = p[i] ?? [];
      return { ...p, [i]: multi ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : [label] };
    });
  };
  const send = async () => {
    if (!ready || busy) return;
    setBusy(true);
    const answers = Object.fromEntries(qs.map((q, i) => [q.question, answerOf(i)]));
    setState((s) => ({ answered: { ...s.answered, [a.id]: true } }));
    try { await api.answerQuestions(a.id, answers); navigator.vibrate?.(12); }
    catch { setState((s) => { const x = { ...s.answered }; delete x[a.id]; return { answered: x }; }); }
    finally { setBusy(false); }
  };
  return (
    <article className="card dialog questions" aria-label={`${a.agentName} asks you`}>
      {inInbox ? (
        <a className="card-who" href={`#/agent/${a.agentId}`}>
          <Avatar agent={agent ?? { id: a.agentId, status: 'needs-you', unread: false }} size={30} waiting />
          <span className="who-name">{a.agentName}</span><span className="faint">{ago(a.createdAt)}</span>
        </a>
      ) : null}
      {qs.map((q, i) => (
        <fieldset key={i} className="q">
          {q.header ? <legend className="q-head">{q.header}</legend> : null}
          <p className="dlg-title">{q.question}</p>
          <div className="options">
            {(q.options ?? []).map((o) => {
              const on = (picked[i] ?? []).includes(o.label) && !other[i]?.trim();
              return (
                <button key={o.label} type="button" className={`option ${q.multiSelect ? 'check' : ''} ${on ? 'on' : ''}`} aria-pressed={on} onClick={() => toggle(i, o.label, q.multiSelect)}>
                  {q.multiSelect ? <span className="box">{on ? <Icon name="check" size={14} /> : null}</span> : <span className={`radio ${on ? 'on' : ''}`} />}
                  <span className="opt-text"><span>{o.label}</span>{o.description ? <span className="faint small">{o.description}</span> : null}</span>
                </button>
              );
            })}
            <input className="q-other" value={other[i] ?? ''} onChange={(e) => setOther((o) => ({ ...o, [i]: e.target.value }))} placeholder="Or write your own answer" aria-label={`Your own answer to: ${q.question}`} />
          </div>
        </fieldset>
      ))}
      <div className="actions decide">
        <button className="btn" onClick={() => void api.decide(a.id, 'deny')}>Skip</button>
        <button className="btn primary" disabled={!ready || busy || stale} onClick={() => void send()}>{busy ? <span className="spin" /> : null}{qs.length > 1 ? 'Send answers' : 'Send answer'}</button>
      </div>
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
