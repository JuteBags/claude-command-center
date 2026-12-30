// Video and sound in the file viewers. Where you were is kept for this visit, so turning the phone, changing tab or
// coming back from the chat doesn't start a long film again.
import { useRef } from 'react';

const AT = new Map<string, number>();

export function Player({ kind, src }: { kind: 'video' | 'audio'; src: string }) {
  const ready = useRef(false);
  const props = {
    controls: true, preload: 'metadata', src,
    onLoadedMetadata: (e: React.SyntheticEvent<HTMLMediaElement>) => {
      const el = e.currentTarget, at = AT.get(src) ?? 0;
      if (!ready.current && at > 0.5 && at < el.duration - 1) el.currentTime = at;
      ready.current = true;
    },
    onTimeUpdate: (e: React.SyntheticEvent<HTMLMediaElement>) => { if (ready.current) AT.set(src, e.currentTarget.currentTime); },
    onEnded: () => { AT.delete(src); },
  } as const;
  return <div className={`fx-media${kind === 'audio' ? ' audio' : ''}`}>{kind === 'video' ? <video key={src} playsInline {...props} /> : <audio key={src} {...props} />}</div>;
}
