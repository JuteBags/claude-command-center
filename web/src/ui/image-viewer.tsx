// Full-screen image viewer: pinch or double-tap to zoom, drag to pan, all inside the viewer. The page itself never
// zooms (touch-action: none on the stage), so closing the viewer leaves CCC exactly as it was.
// Opening: a tall image (a long screenshot or report) starts at screen width from the top, so it is readable straight
// away and you drag down through it; anything else starts fitted to the screen. Double-tap toggles zoom.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { TransformWrapper, TransformComponent, type ReactZoomPanPinchRef } from 'react-zoom-pan-pinch';
import { X } from 'lucide-react';

export function ImageViewer({ src, preview, alt, onClose }: { src: string; preview?: string; alt: string; onClose: () => void }) {
  // Show the chat's preview (already loaded) at once, then swap in the full picture when it has arrived.
  const [shown, setShown] = useState(preview || src);
  useEffect(() => {
    if (!preview || preview === src) return;
    const full = new Image(); full.decoding = 'async';
    full.onload = () => setShown(src); full.src = src;
    return () => { full.onload = null; };
  }, [src, preview]);
  const placed = useRef(false);
  const zp = useRef<ReactZoomPanPinchRef | null>(null);
  const [fit, setFit] = useState(1); // scale at which the whole image fits the screen
  const close = useRef(onClose); close.current = onClose;

  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); close.current(); } };
    window.addEventListener('keydown', key, true);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { window.removeEventListener('keydown', key, true); document.body.style.overflow = prev; };
  }, []);

  // The image is laid out at screen width; scale 1 = fit width. Work out the "whole image" scale once it has loaded.
  const loaded = (img: HTMLImageElement) => {
    if (placed.current) return; // the full picture replacing the preview keeps the current zoom
    placed.current = true;
    const vw = innerWidth, vh = innerHeight;
    const h = img.naturalHeight * (vw / img.naturalWidth);
    const whole = Math.min(1, vh / h);
    setFit(whole);
    const tall = whole < 0.85; // fitted whole, it would be narrower than the screen: start readable instead
    requestAnimationFrame(() => {
      const r = zp.current; if (!r) return;
      if (tall) r.setTransform(0, 0, 1, 0);
      else r.setTransform((vw - vw * whole) / 2, (vh - h * whole) / 2, whole, 0);
    });
  };

  // A tap on the dark area (not the picture) closes, as before.
  const tapOutside = (e: React.MouseEvent) => { if (!(e.target instanceof HTMLImageElement) && !(e.target as Element).closest?.('.iv-cap')) onClose(); };

  return createPortal(
    <div className="iv" onClick={tapOutside} role="dialog" aria-modal="true" aria-label={alt || 'Image'} data-noswipe>
      <TransformWrapper ref={zp} minScale={fit} maxScale={8} initialScale={1} limitToBounds centerZoomedOut
        doubleClick={{ mode: 'toggle', step: 1.2 }} panning={{ velocityDisabled: false }} wheel={{ step: 0.15 }}>
        <TransformComponent wrapperClass="iv-stage" contentClass="iv-content">
          <img src={shown} alt={alt} draggable={false} onLoad={(e) => loaded(e.currentTarget)} />
        </TransformComponent>
      </TransformWrapper>
      <button type="button" className="iv-close" onClick={(e) => { e.stopPropagation(); onClose(); }} aria-label="Close image"><X size={22} /></button>
      {alt ? <p className="iv-cap">{alt}</p> : null}
    </div>, document.body);
}

// One viewer for the whole app, held outside the chat: a message redrawing or remounting underneath can't close it.
type Shown = { src: string; preview?: string; alt: string };
let current: Shown | null = null;
const subs = new Set<() => void>();
const set = (v: Shown | null) => { current = v; subs.forEach((f) => f()); };
export const openImage = (v: Shown) => set(v);
export function ImageViewerHost() {
  const v = useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => current);
  return v ? <ImageViewer key={v.src} src={v.src} preview={v.preview} alt={v.alt} onClose={() => set(null)} /> : null;
}
