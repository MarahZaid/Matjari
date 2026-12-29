// A click needs the press and the release on the same link. While a link or button is pressed, whatever moves it stands
// still, and it moves on once the click has been delivered.
const targets = 'a, button, input, select, textarea, label, summary';
const moves = ['translate', 'transform', 'scale', 'rotate'];
let pressed = null, timer;

export const pressing = () => pressed !== null;

function release() {
  clearTimeout(timer);
  const paused = pressed ?? [];
  pressed = null;
  // One that was cancelled meanwhile is idle and must not start again. The start time is set directly because Chrome can
  // leave play() waiting for ever after a drag, with the card half visible.
  for (const animation of paused) if (animation.playState === 'paused') animation.startTime = document.timeline.currentTime - animation.currentTime;
}
function hold(event) {
  release();
  if (event.button || !event.isPrimary) return;
  const target = event.target.closest?.(targets);
  if (!target) return;
  pressed = [];
  for (let node = target; node; node = node.parentElement) for (const animation of node.getAnimations?.() ?? []) {
    // Movement tied to the scroll position does not run by itself.
    if (animation.playState !== 'running' || animation.timeline !== document.timeline) continue;
    if (!animation.effect.getKeyframes().some(frame => moves.some(name => name in frame))) continue;
    const { currentTime } = animation;
    animation.pause();
    animation.currentTime = currentTime; // at once, not from the next frame
    pressed.push(animation);
  }
}
// The click follows the release; on a touch screen in a later task. Without a click, a drag for example, the timer ends the hold.
function lift() { if (pressed) { clearTimeout(timer); timer = setTimeout(release, 100); } }

export function watchPresses() {
  window.addEventListener('pointerdown', hold, true);
  window.addEventListener('pointerup', lift, true);
  window.addEventListener('pointercancel', release, true);
  window.addEventListener('blur', release);
  window.addEventListener('click', () => { if (pressed) { clearTimeout(timer); timer = setTimeout(release); } }, true);
}
