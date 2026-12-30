// A small, safe Markdown renderer for Claude's replies: React elements only, never HTML strings.
// Images (![alt](path)) load through the daemon so a reply can show screenshots and plots inline;
// links to files in the agent's folder open in the Files tab.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import { api } from '../api.ts';
import { go } from '../util.ts';
import { getState, useStore } from '../store.ts';
import { openArtifact } from './Artifacts.tsx';
import { CodeBlock } from './Code.tsx';
import { langOf } from '../highlight.ts';
import { openImage } from '../ui/image-viewer.tsx';
import { openPath, pathIn } from '../open-path.ts';

const TALL = new Map<string, boolean>(); // per image: remembered so a redraw doesn't flash the wrong preview shape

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
    else if (m[4]) out.push(<PathCode key={k++} text={m[4].slice(1, -1)} base={base} />);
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
  if (base && /\.html?$/i.test(href) && !/^https?:/i.test(href)) return <ArtLink text={text} href={href.replace(/^file:\/\//, '')} base={base} />;
  if (/^https?:\/\//i.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer nofollow" title={href}>{text}</a>;
  if (/^(mailto:|#)/i.test(href) || !base) return <span>{text}</span>;
  // A file or folder path: open it in the file browser.
  const path = href.replace(/^file:\/\//, '').replace(/#L?\d+.*$/, '');
  return (
    <a href={`#/agent/${base}/files`} title={path} onClick={(e) => { e.preventDefault(); void openPath(path, base); }}>{text}</a>
  );
}

/** `code`; when it is a full path on the machine, a tap opens that file or folder. */
export function PathCode({ text, base, className }: { text: string; base?: string; className?: string }) {
  const path = base ? pathIn(text, base) : null;
  if (!path) return <code className={className}>{text}</code>;
  return <a className="path-link" href={`#/agent/${base}/files`} title={`Open ${path}`} onClick={(e) => { e.preventDefault(); void openPath(path, base); }}><code>{text}</code></a>;
}

const base_ = (p: string) => p.split(/[\\/]/).pop() ?? p;
function ArtLink({ text, href, base }: { text: ReactNode; href: string; base: string }) {
  return (
    <a href={href} title="Preview in Work" onClick={(e) => {
      e.preventDefault();
      try { sessionStorage.setItem(`ccc.art.${base}`, href); } catch { /* ignore */ }
      go(`agent/${base}/work`);
    }}>{text}</a>
  );
}

function FileChip({ kind, name, path, base }: { kind: string; name: string; path: string; base?: string }) {
  const open = (e: React.MouseEvent) => {
    if (!base) return;
    e.preventDefault();
    void openPath(path, base);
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
      blocks.push(<CodeBlock key={k++} code={body.join('\n')} lang={langOf(fence[1])} />);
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

/** Waits before a picture that didn't arrive is asked for again. */
const IMG_WAITS = [1500, 5000, 15000];
/** An image in a reply. Local paths load through the daemon (owner-only); remote URLs are never fetched
 *  automatically (a reply could use them to track you) and show as a link instead. Tap to view full size. */
export function Img({ alt, src, base }: { alt: string; src: string; base?: string }) {
  // 'gone': the box says there is no such file. 'failed': it didn't arrive (a dropped connection, a restart), so it is
  // tried again: a few times by itself, whenever the connection comes back, and on a tap.
  const [st, setSt] = useState<'' | 'failed' | 'gone'>('');
  const [tries, setTries] = useState(0);
  const conn = useStore((s) => s.conn);
  const again = () => { setSt(''); setTries((n) => n + 1); };
  useEffect(() => {
    if (st !== 'failed' || tries >= IMG_WAITS.length) return;
    const t = setTimeout(again, IMG_WAITS[tries]);
    return () => clearTimeout(t);
  }, [st, tries]);
  useEffect(() => {
    if (st !== 'failed') return;
    window.addEventListener('online', again);
    return () => window.removeEventListener('online', again);
  }, [st]);
  const was = useRef(conn);
  useEffect(() => { if (conn === 'live' && was.current !== 'live' && st === 'failed') again(); was.current = conn; }, [conn, st]);
  const [tall, setTall] = useState(() => TALL.get(src) ?? false);
  if (/^https?:\/\//i.test(src)) return <a href={src} target="_blank" rel="noopener noreferrer nofollow">{alt || src}</a>;
  if (!base || st === 'gone') return <span className="img-missing" title={src}>Image not found: {alt || src} <span className="faint">({src})</span></span>;
  const file = src.replace(/^file:\/\//, '');
  const url = api.fileUrl(base, file);
  // Chat preview: ~2 device pixels per CSS pixel is sharp on a phone at a fraction of 3x's bytes. The viewer gets a
  // full-size WebP (up to 2400 px wide, never upscaled) instead of the original, often a multi-MB PNG.
  const thumb = api.thumbUrl(base, file, Math.min(900, Math.min(innerWidth, 450) * Math.min(devicePixelRatio || 1, 2)));
  const large = /\.(png|jpe?g|webp|bmp|avif)$/i.test(file) ? api.thumbUrl(base, file, 2400) : url;
  const failed = () => {
    setSt('failed');
    void fetch(thumb, { credentials: 'same-origin' }).then((x) => { void x.body?.cancel(); if (x.status === 404 || x.status === 403) setSt('gone'); }).catch(() => {});
  };
  if (st === 'failed') return <button type="button" className="img-retry" onClick={again}>Picture didn’t load. Try again<span className="faint">{alt}</span></button>;
  return (
    <>
      <button type="button" className={tall ? 'md-img tall' : 'md-img'} onClick={() => openImage({ src: large, preview: thumb, alt })} aria-label={`View ${alt || 'image'} full size`}>
        <img src={thumb} alt={alt} loading="lazy" decoding="async" onError={failed}
          onLoad={(e) => { const i = e.currentTarget; const t = i.naturalHeight > i.naturalWidth * 1.6; TALL.set(src, t); setTall(t); window.dispatchEvent(new Event('ccc:grew')); }} />
        {alt ? <span className="md-img-cap">{alt}</span> : null}
      </button>
    </>
  );
}
