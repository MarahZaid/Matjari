import { pressing } from './press.js';

// Scroll reveals. Content is visible by default: only this script marks what is still below the fold as waiting, so
// nothing stays hidden when it does not run. Each element is considered once and never animates again.
export const step = 60, most = 5;
export const stagger = order => Math.min(order, most) * step;

const seen = new WeakSet();
let observer, returning = false;

// Going back to a page shows it as it was left, without entrances.
export const setReturning = value => { returning = value; };
const calm = () => returning || !('IntersectionObserver' in window) || window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function play(node, state, order) {
  observer?.unobserve(node);
  node.style.setProperty('--reveal-delay', `${stagger(order)}ms`);
  node.dataset.reveal = state;
  const done = event => {
    if (event.target !== node) return;
    settle(node);
    node.removeEventListener('animationend', done);
  };
  node.addEventListener('animationend', done);
}
export function settle(node) {
  observer?.unobserve(node);
  delete node.dataset.reveal;
  node.style.removeProperty('--reveal-delay');
}
function watch() {
  // Elements that arrive together follow one another; the last never waits longer than `most` steps.
  observer = new IntersectionObserver(entries => {
    const arrived = entries.filter(entry => entry.isIntersecting);
    if (!arrived.length) return;
    // After a quick scroll or a jump, what is already well inside the screen, or was passed, is simply there.
    for (const node of document.querySelectorAll('[data-reveal=wait]')) if (node.getBoundingClientRect().bottom < 0) settle(node);
    const late = entry => entry.boundingClientRect.top < window.innerHeight * .6;
    arrived.filter(late).forEach(entry => settle(entry.target));
    arrived.filter(entry => !late(entry)).forEach((entry, order) => play(entry.target, 'in', order));
  }, { rootMargin: '0px 0px -6% 0px' });
  // Keyboard focus must never land on something invisible. A press also moves the focus, but it must not move the card.
  document.addEventListener('focusin', event => {
    if (pressing()) return;
    for (let node = event.target.closest?.('[data-reveal]'); node; node = node.parentElement?.closest('[data-reveal]')) settle(node);
  });
}

// `enter` also lets elements already on the screen slide into place, for results that replace a placeholder.
export function prepare(nodes, enter = false) {
  const fresh = nodes.filter(node => !seen.has(node));
  if (!fresh.length) return;
  fresh.forEach(node => seen.add(node));
  if (calm()) return;
  if (!observer) watch();
  const tops = fresh.map(node => node.getBoundingClientRect()); // read everything before the first write
  let order = 0;
  fresh.forEach((node, i) => {
    if (!tops[i].height) return;
    if (tops[i].top >= window.innerHeight * .94) { node.dataset.reveal = 'wait'; observer.observe(node); }
    else if (enter && tops[i].bottom > 0) play(node, 'enter', order++);
  });
}
export const release = nodes => nodes.forEach(node => observer?.unobserve(node));
