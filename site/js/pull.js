// pull.js — pull to refresh for the home-screen app. iOS gives installed web apps no pull to
// refresh of its own (browsers have one, so there this stays off).

const TRIGGER = 70; // px of indicator travel that arms the refresh
const MAX = 110;

/** Pure: indicator travel for a finger that moved down dy px (it lags behind the finger). */
export function pullDistance(dy) {
  return dy <= 0 ? 0 : Math.min(MAX, dy * 0.5);
}

/** True when nothing under the finger can still scroll up. */
function atTop(el) {
  for (let e = el; e && e !== document.body; e = e.parentElement) if (e.scrollTop > 0) return false;
  return window.scrollY <= 0;
}

export function installPullToRefresh(onRefresh, { enabled = navigator.standalone === true } = {}) {
  if (!enabled) return;
  const el = document.createElement('div');
  el.className = 'pull';
  el.setAttribute('aria-hidden', 'true');
  el.dataset.testid = 'pull';
  el.innerHTML = '<svg viewBox="0 0 24 24"><path d="M19 12a7 7 0 1 1-2.05-4.95L19 9.1M19 4.5v4.6h-4.6"/></svg>';
  document.body.append(el);

  let start = null; let dist = 0; let busy = false;
  const show = (d) => {
    dist = d;
    el.style.setProperty('--pull', `${d}px`);
    el.style.setProperty('--turn', `${d * 3}deg`);
    el.classList.toggle('visible', d > 0);
    el.classList.toggle('armed', d >= TRIGGER);
  };
  const reset = () => { start = null; el.classList.remove('dragging'); if (!busy) show(0); };

  document.addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    start = !busy && e.touches.length === 1 && atTop(e.target) ? { x: t.clientX, y: t.clientY, pulling: false } : null;
  }, { passive: true });
  document.addEventListener('touchmove', (e) => {
    if (!start) return;
    const dx = e.touches[0].clientX - start.x; const dy = e.touches[0].clientY - start.y;
    if (!start.pulling) {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      if (dy <= Math.abs(dx) || e.touches.length > 1) { start = null; return; } // a swipe or a normal scroll
      start.pulling = true;
      el.classList.add('dragging');
    }
    if (e.cancelable) e.preventDefault(); // no rubber band underneath
    show(pullDistance(dy));
  }, { passive: false });
  document.addEventListener('touchend', async () => {
    if (!start) return;
    if (dist < TRIGGER) { reset(); return; }
    busy = true;
    el.classList.add('busy');
    reset();
    show(TRIGGER);
    try { await onRefresh(); } finally { busy = false; el.classList.remove('busy'); show(0); }
  });
  document.addEventListener('touchcancel', reset);
}
