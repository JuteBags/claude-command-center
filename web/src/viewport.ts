// The app always fills exactly what the phone shows (#49). When the soft keyboard opens, iOS (and Android for a
// moment, before the page is resized) leaves the page as tall as before and pans the *visual* viewport up to the
// focused box: the header slides off the top and the composer moves. So the app follows the visual viewport: its
// height is the visible height and it sits at the visible top, and the document itself never scrolls. Only the
// message list scrolls, inside the app.
export function pinToVisualViewport() {
  const vv = window.visualViewport;
  const root = document.documentElement;
  let frame = 0;
  const apply = () => {
    frame = 0;
    // A pinch-zoom also moves the visual viewport: leave the page alone then (scale 1 is the keyboard case).
    if (vv && Math.abs(vv.scale - 1) < 0.01) {
      root.style.setProperty('--vvh', `${Math.round(vv.height)}px`);
      root.style.setProperty('--vvt', `${Math.round(vv.offsetTop)}px`);
    } else { root.style.removeProperty('--vvh'); root.style.removeProperty('--vvt'); }
    // The document scrolled anyway (focus into view): put it back. The app is fixed, so nothing is lost.
    // (Only with the app on screen: the sign-in page is an ordinary page that scrolls.)
    if ((window.scrollY || window.scrollX) && document.querySelector('.app')) window.scrollTo(0, 0);
  };
  const soon = () => { if (!frame) frame = requestAnimationFrame(apply); };
  vv?.addEventListener('resize', soon);
  vv?.addEventListener('scroll', soon);
  window.addEventListener('scroll', soon, { passive: true });
  // Focusing the composer is when the pan starts: catch it before the first character.
  document.addEventListener('focusin', soon);
  document.addEventListener('focusout', () => setTimeout(soon, 50));
  apply();
}
