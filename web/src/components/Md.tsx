// A small, safe Markdown renderer for Claude's replies: React elements only, never HTML strings.
// Images (![alt](path)) load through the daemon so a reply can show screenshots and plots inline;
// links to files in the agent's folder open in the Files tab.
import { Fragment, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { api } from '../api.ts';
import { go } from '../util.ts';
import { getState } from '../store.ts';
import { openArtifact } from './Artifacts.tsx';

const INLINE = /(!\[([^\]\n]*)\]\(<?([^)>\n]+?)>?\))|(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(\[([^\]\n]+)\]\(<?([^)>\s]+)>?\))|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"])|((?:^|(?<=[\s(]))\*[^*\s][^*\n]*?\*(?=[\s).,;:!?]|$))|((?:^|(?<=[\s(]))@[A-Za-z0-9][\w.-]*)|\[image: ([^\]\n]+)\]|\[(PDF|archive|video|audio|file)(?: \(([^)\n]+)\))?: ([^\]\n]+)\](?: \([^)\n]*\))?/g;

export function inline(s: string, base?: string): ReactNode[] {
  const out: ReactNode[] = [];
  let last = 0, k = 0, m: RegExpExecArray | null;
  INLINE.lastIndex = 0;
  while ((m = INLINE.exec(s))) {
    if (m.index > last) out.push(s.slice(last, m.index));
    if (m[13]) out.push(<FileChip key={k++} kind={m[13]} name={m[14] || base_(m[15])} path={m[15].trim()} base={base} />);
    else if (m[12]) out.push(<Img key={k++} alt={base_(m[12])} src={m[12].trim()} base={base} />);
    else if (m[1]) out.push(<Img key={k++} alt={m[2]} src={m[3].trim()} base={base} />);
    else if (m[4]) out.push(<code key={k++}>{m[4].slice(1, -1)}</code>);
    else if (m[5]) out.push(<strong key={k++}>{m[5].slice(2, -2)}</strong>);
    else if (m[6]) out.push(<Link key={k++} text={m[7]} href={m[8]} base={base} />);
    else if (m[9]) out.push(<a key={k++} href={m[9]} target="_blank" rel="noopener noreferrer nofollow">{m[9]}</a>);
    else if (m[10]) out.push(<em key={k++}>{m[10].slice(1, -1)}</em>);
    else if (m[11]) {
      const name = m[11].slice(1).replace(/[.]+$/, '');
      const a = getState().agents.find((x) => x.name === name);
      out.push(a ? <a key={k++} className="mention" href={`#/agent/${a.id}`}>@{name}</a> : m[11]);
    }
    last = m.index + m[0].length;
  }
  if (last < s.length) out.push(s.slice(last));
  return out;
}

export function Link({ text, href, base }: { text: ReactNode; href: string; base?: string }) {
  if (/^https?:\/\/claude\.ai\/(code\/)?artifact\//i.test(href)) return <a href={href} title="Preview in CCC" onClick={(e) => { e.preventDefault(); openArtifact(href); }}>{text}</a>;
  if (base?.startsWith('note:') && !/^(https?:|mailto:|#)/i.test(href)) return <NoteFile text={text} href={href} base={base} />;
  if (base && /\.html?$/i.test(href) && !/^https?:/i.test(href)) return <ArtLink text={text} href={href.replace(/^file:\/\//, '')} base={base} />;
  if (/^https?:\/\//i.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer nofollow" title={href}>{text}</a>;
  if (/^(mailto:|#)/i.test(href) || !base) return <span>{text}</span>;
  // A file path: open it in the agent's Files tab.
  const path = href.replace(/^file:\/\//, '').replace(/#L?\d+.*$/, '');
  return (
    <a href={`#/agent/${base}/files`} title={path} onClick={(e) => {
      e.preventDefault();
      try { sessionStorage.setItem(`ccc.files.${base}.file`, path); } catch { /* ignore */ }
      go(`agent/${base}/files`);
    }}>{text}</a>
  );
}

const base_ = (p: string) => p.split(/[\\/]/).pop() ?? p;

/** A file in a note (#21): recordings and clips play right there; anything else opens (or downloads). */
function NoteFile({ text, href, base }: { text: ReactNode; href: string; base: string }) {
  const url = api.fileUrl(base, href);
  if (/\.(mp3|wav|m4a|ogg|opus|flac|aac)$/i.test(href)) return <span className="note-play"><span className="np-label">{text}</span><audio controls preload="none" src={url} /></span>;
  if (/\.(mp4|webm|mov|m4v|3gp)$/i.test(href)) return <span className="note-play"><span className="np-label">{text}</span><video controls playsInline preload="metadata" src={url} /></span>;
  return <a href={url} target="_blank" rel="noopener" className="file-chip"><span className="fc-kind">{(/\.(\w+)$/.exec(href)?.[1] ?? 'file').toLowerCase()}</span>{text}</a>;
}
function ArtLink({ text, href, base }: { text: ReactNode; href: string; base: string }) {
  return (
    <a href={href} title="Preview in Artifacts" onClick={(e) => {
      e.preventDefault();
      try { sessionStorage.setItem(`ccc.art.${base}`, href); } catch { /* ignore */ }
      go(`agent/${base}/artifacts`);
    }}>{text}</a>
  );
}

function FileChip({ kind, name, path, base }: { kind: string; name: string; path: string; base?: string }) {
  const open = (e: React.MouseEvent) => {
    if (!base) return;
    e.preventDefault();
    try { sessionStorage.setItem(`ccc.files.${base}.file`, path); } catch { /* ignore */ }
    go(`agent/${base}/files`);
  };
  return <a className="file-chip" href={base ? `#/agent/${base}/files` : undefined} onClick={open} title={path}><span className="fc-kind">{kind}</span>{name}</a>;
}

const LIST = /^(\s*)([-*+]|\d+\.)\s+/;

export function Md({ text, fileBase }: { text: string; fileBase?: string }) {
  const il = (s: string) => inline(s, fileBase);
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const blocks: ReactNode[] = [];
  let i = 0, k = 0;
  while (i < lines.length) {
    const l = lines[i];
    const fence = /^\s*```(\S*)/.exec(l);
    if (fence) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !/^\s*```/.test(lines[i])) body.push(lines[i++]);
      i++;
      blocks.push(<pre key={k++} className="code"><code>{body.join('\n')}</code></pre>);
      continue;
    }
    if (!l.trim()) { i++; continue; }
    if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(l)) { blocks.push(<hr key={k++} />); i++; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(l);
    if (h) { blocks.push(<p key={k++} className={`md-h md-h${Math.min(h[1].length, 4)}`}>{il(h[2])}</p>); i++; continue; }
    if (/^\s*>\s?/.test(l)) {
      const q: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) q.push(lines[i++].replace(/^\s*>\s?/, ''));
      blocks.push(<blockquote key={k++}>{q.map((t, j) => <Fragment key={j}>{j > 0 ? <br /> : null}{il(t)}</Fragment>)}</blockquote>);
      continue;
    }
    if (LIST.test(l)) {
      const ordered = /^\s*\d+\./.test(l);
      const items: { depth: number; text: string }[] = [];
      const base = (LIST.exec(l)![1] ?? '').length;
      while (i < lines.length && (LIST.test(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
        const m = LIST.exec(lines[i]);
        if (m) items.push({ depth: Math.max(0, Math.floor((m[1].length - base) / 2)), text: lines[i].replace(LIST, '') });
        else items[items.length - 1].text += ' ' + lines[i].trim();
        i++;
      }
      const L = ordered ? 'ol' : 'ul';
      blocks.push(<L key={k++}>{items.map((t, j) => <li key={j} style={t.depth ? { marginLeft: t.depth * 18 } : undefined}>{il(t.text)}</li>)}</L>);
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(l)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        if (!/^\s*\|[\s:|-]+\|\s*$/.test(lines[i])) rows.push(lines[i].trim().slice(1, -1).split('|').map((c) => c.trim()));
        i++;
      }
      blocks.push(
        <div key={k++} className="md-table"><table><tbody>{rows.map((r, ri) => (
          <tr key={ri}>{r.map((c, ci) => (ri === 0 ? <th key={ci}>{il(c)}</th> : <td key={ci}>{il(c)}</td>))}</tr>
        ))}</tbody></table></div>,
      );
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(```|#{1,6}\s|[-*+]\s|\d+\.\s|\||>|(-{3,}|\*{3,}|_{3,})\s*$)/.test(lines[i])) para.push(lines[i++]);
    if (!para.length) para.push(lines[i++]);
    blocks.push(<p key={k++}>{para.map((p, j) => <Fragment key={j}>{j > 0 ? <br /> : null}{il(p)}</Fragment>)}</p>);
  }
  return <div className="md">{blocks}</div>;
}

/** Markdown reduced to plain words, for one-line previews (tiles, rows, notifications). */
export function plain(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '')
    .replace(/[`*_]{1,3}([^`*_]+)[`*_]{1,3}/g, '$1')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** An image in a reply. Local paths load through the daemon (owner-only); remote URLs are never fetched
 *  automatically (a reply could use them to track you) and show as a link instead. Tap to view full size. */
export function Img({ alt, src, base }: { alt: string; src: string; base?: string }) {
  const [big, setBig] = useState(false);
  const [bad, setBad] = useState(false);
  if (/^https?:\/\//i.test(src)) return <a href={src} target="_blank" rel="noopener noreferrer nofollow">{alt || src}</a>;
  if (!base || bad) return <span className="img-missing" title={src}>Image not found: {alt || src} <span className="faint">({src})</span></span>;
  const url = api.fileUrl(base, src.replace(/^file:\/\//, ''));
  return (
    <>
      <button type="button" className="md-img" onClick={() => setBig(true)} aria-label={`View ${alt || 'image'} full size`}>
        <img src={url} alt={alt} loading="lazy" onError={() => setBad(true)}
          onLoad={() => window.dispatchEvent(new Event('ccc:grew'))} />
        {alt ? <span className="md-img-cap">{alt}</span> : null}
      </button>
      {big ? createPortal(
        <div className="lightbox" onClick={() => setBig(false)} role="dialog" aria-label={alt || 'Image'}>
          <img src={url} alt={alt} />
          {alt ? <p>{alt}</p> : null}
        </div>, document.body) : null}
    </>
  );
}
