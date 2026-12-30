import { useEffect, useRef } from 'react';
import { swallowAfterHold } from '@/ui/guard';

/**
 * Press and hold (touch) or right-click (mouse) for an item's menu; a plain tap still does what it did. Moving a few
 * pixels or scrolling cancels it. The menu opens under the finger, so letting go must not tap what is there now.
 */
export function useHold(onHold: () => void, ms = 450) {
  const t = useRef<ReturnType<typeof setTimeout> | undefined>(undefined), from = useRef<{ x: number; y: number } | null>(null);
  const stop = () => { clearTimeout(t.current); from.current = null; };
  useEffect(() => stop, []);
  return {
    onPointerDown: (e: React.PointerEvent) => {
      if (e.pointerType === 'mouse' || !e.isPrimary) return;
      from.current = { x: e.clientX, y: e.clientY };
      clearTimeout(t.current);
      t.current = setTimeout(() => { stop(); navigator.vibrate?.(15); swallowAfterHold(); onHold(); }, ms);
    },
    onPointerMove: (e: React.PointerEvent) => { const o = from.current; if (o && Math.hypot(e.clientX - o.x, e.clientY - o.y) > 10) stop(); },
    onPointerUp: stop, onPointerCancel: stop, onPointerLeave: stop,
    // A phone's own long-press menu ("open link", "copy") would cover ours; a mouse's right-click opens ours. The menu
    // key on a keyboard arrives here too.
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      if ((e.nativeEvent as PointerEvent).pointerType !== 'touch' && !from.current) onHold();
    },
  };
}
