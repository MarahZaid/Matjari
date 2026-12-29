// Zoom arithmetic. Sizes are CSS pixels; `natural` is the width of the image file, so a small photo is not blown up into a blur.
const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
const sharpness = 2; // the most CSS pixels one image pixel may cover while magnified

// How far the photo on the page grows under the cursor. 1 means the file has nothing more to show.
export function hoverScale(natural, shown) {
  const scale = shown > 0 ? clamp(natural * sharpness / shown, 1, 2.5) : 1;
  return scale < 1.25 ? 1 : scale;
}

// The photo at 100% in the viewer: all of it visible, and at most a third larger than the file.
export function fitSize(natural, stage) {
  if (!natural.width || !natural.height || !stage.width || !stage.height) return { width: 0, height: 0 };
  const scale = Math.min(stage.width / natural.width, stage.height / natural.height, 4 / 3);
  return { width: natural.width * scale, height: natural.height * scale };
}

export const maxScale = (natural, shown) => shown > 0 ? clamp(natural * sharpness * 1.25 / shown, 1.5, 5) : 1;

// Keeps the photo's edges at or beyond the stage's edges, and centres it on an axis where it fits.
export function clampView({ scale, x, y }, fit, stage, max) {
  const next = clamp(scale, 1, max);
  const reach = (size, space) => Math.max(0, (size * next - space) / 2);
  const horizontal = reach(fit.width, stage.width), vertical = reach(fit.height, stage.height);
  return { scale: next, x: clamp(x, -horizontal, horizontal) + 0, y: clamp(y, -vertical, vertical) + 0 };
}

// Zooms around a point given from the centre of the stage, so what is under the cursor or fingers stays there.
export function zoomAround(view, scale, point, fit, stage, max) {
  const next = clamp(scale, 1, max), ratio = next / view.scale;
  return clampView({ scale: next, x: point.x - (point.x - view.x) * ratio, y: point.y - (point.y - view.y) * ratio }, fit, stage, max);
}
