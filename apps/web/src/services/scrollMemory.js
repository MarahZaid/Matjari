// Where each visited page was scrolled to, so Back returns there. The browser does this alone only while the page is
// already long enough, and here the content arrives after the navigation.
const KEY = 'matjari-scroll', limit = 50;
const read = () => { try { return new Map(JSON.parse(sessionStorage.getItem(KEY)) || []); } catch { return new Map(); } };
export const pageId = ({ key, pathname }) => `${key}:${pathname}`;

export function createScrollMemory(positions = read()) {
  return {
    set(id, y) {
      positions.delete(id);
      positions.set(id, Math.round(y));
      if (positions.size > limit) positions.delete(positions.keys().next().value);
    },
    get: id => positions.get(id) ?? 0,
    save() { try { sessionStorage.setItem(KEY, JSON.stringify([...positions])); } catch { /* Back then starts at the top. */ } },
  };
}

// Goes to `y`, and again while the page grows, until its content is there, the visitor takes over or time is up. The
// browser's own scroll anchoring would follow whatever stood below a placeholder, so it rests meanwhile.
export function restoreScroll(y, patience = 5000) {
  const inputs = ['wheel', 'touchstart', 'keydown', 'pointerdown'], root = document.getElementById('root'), page = document.documentElement;
  let growth, timer;
  const stop = () => { growth?.disconnect(); clearTimeout(timer); page.style.overflowAnchor = ''; for (const name of inputs) window.removeEventListener(name, stop); };
  const attempt = () => {
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) < 2 && !root.querySelector('main .skeleton, main .page-pending')) stop();
  };
  if (y > 0 && 'ResizeObserver' in window) {
    growth = new ResizeObserver(attempt);
    growth.observe(root);
    timer = setTimeout(stop, patience);
    page.style.overflowAnchor = 'none';
    for (const name of inputs) window.addEventListener(name, stop, { passive: true });
  }
  attempt();
  return stop;
}
