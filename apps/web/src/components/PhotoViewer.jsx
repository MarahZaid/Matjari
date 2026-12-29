import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, RotateCcw, X } from 'lucide-react';
import { clampView, fitSize, maxScale, zoomAround } from './zoom.js';

const start = { scale: 1, x: 0, y: 0 };
const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

// The full-screen photo. A native modal dialog keeps the focus inside, and Escape closes it.
export default function PhotoViewer({ photos, index, name, onIndex, onClose }) {
  const dialog = useRef(null), stage = useRef(null), touches = useRef(new Map()), gesture = useRef(null), lastTap = useRef(null);
  const [space, setSpace] = useState({ width: 0, height: 0 }), [loaded, setLoaded] = useState({}), [view, setView] = useState(start), [dragging, setDragging] = useState(false);
  const photo = photos[index], many = photos.length > 1;
  const natural = photo.width ? { width: photo.width, height: photo.height } : loaded[photo.key] || { width: 0, height: 0 };
  const fit = fitSize(natural, space), max = maxScale(natural.width, fit.width);
  const zoomed = view.scale > 1.001;

  useEffect(() => {
    const node = dialog.current, opener = document.activeElement, page = document.documentElement, overflow = page.style.overflow;
    node.showModal();
    page.style.overflow = 'hidden';
    return () => { page.style.overflow = overflow; node.close(); if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => { setSpace({ width: entry.contentRect.width, height: entry.contentRect.height }); setView(start); });
    observer.observe(stage.current);
    return () => observer.disconnect();
  }, []);

  const point = event => {
    const box = stage.current.getBoundingClientRect();
    return { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 };
  };
  const zoomTo = useCallback((scale, at = { x: 0, y: 0 }) => setView(current => zoomAround(current, typeof scale === 'function' ? scale(current.scale) : scale, at, fit, space, max)),
    [fit.width, fit.height, space, max]); // eslint-disable-line react-hooks/exhaustive-deps
  const pan = (x, y) => setView(current => clampView({ ...current, x: current.x + x, y: current.y + y }, fit, space, max));
  const show = next => { setView(start); onIndex((next + photos.length) % photos.length); };
  const zoomIn = () => zoomTo(scale => scale * 1.4), zoomOut = () => zoomTo(scale => scale / 1.4);

  // React listens to the wheel passively, which would scroll the page behind.
  useEffect(() => {
    const node = stage.current;
    const wheel = event => {
      event.preventDefault();
      const box = node.getBoundingClientRect();
      zoomTo(scale => scale * Math.exp(-event.deltaY * (event.deltaMode ? .05 : .0016)), { x: event.clientX - box.left - box.width / 2, y: event.clientY - box.top - box.height / 2 });
    };
    node.addEventListener('wheel', wheel, { passive: false });
    return () => node.removeEventListener('wheel', wheel);
  }, [zoomTo]);

  function down(event) {
    if (event.button) return;
    stage.current.setPointerCapture(event.pointerId);
    touches.current.set(event.pointerId, point(event));
    const held = [...touches.current.values()];
    gesture.current = held.length === 2
      ? { pinch: distance(...held), scale: view.scale }
      : { from: held[0], moved: 0 };
    setDragging(true);
  }
  function move(event) {
    const before = touches.current.get(event.pointerId);
    if (!before) return;
    const now = point(event);
    touches.current.set(event.pointerId, now);
    const held = [...touches.current.values()], action = gesture.current;
    if (held.length === 2 && action.pinch) zoomTo(action.scale * distance(...held) / action.pinch, { x: (held[0].x + held[1].x) / 2, y: (held[0].y + held[1].y) / 2 });
    else if (action.from) {
      action.moved = Math.max(action.moved, distance(now, action.from));
      if (zoomed) pan(now.x - before.x, now.y - before.y);
    }
  }
  function up(event) {
    if (!touches.current.delete(event.pointerId)) return;
    if (touches.current.size) { gesture.current = { from: [...touches.current.values()][0], moved: 99 }; return; }
    const { from, moved } = gesture.current ?? {};
    gesture.current = null;
    setDragging(false);
    if (!from || event.type === 'pointercancel') return;
    const at = point(event), across = at.x - from.x;
    if (moved > 8) {
      if (!zoomed && many && Math.abs(across) > 48 && Math.abs(across) > Math.abs(at.y - from.y)) show(index + (across < 0 ? 1 : -1));
      return;
    }
    const inside = Math.abs(at.x - view.x) <= fit.width * view.scale / 2 && Math.abs(at.y - view.y) <= fit.height * view.scale / 2;
    if (!inside) return fit.width ? onClose() : undefined;
    const previous = lastTap.current;
    lastTap.current = { time: event.timeStamp, at };
    if (previous && event.timeStamp - previous.time < 320 && distance(previous.at, at) < 30) {
      lastTap.current = null;
      if (zoomed) setView(start); else zoomTo(Math.min(max, 2.5), at);
    }
  }
  function keys(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const step = 80, arrows = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
    if (arrows[event.key]) {
      if (zoomed) pan(...arrows[event.key]);
      else if (many && event.key === 'ArrowLeft') show(index - 1);
      else if (many && event.key === 'ArrowRight') show(index + 1);
      else return;
    } else if (event.key === '+' || event.key === '=') zoomIn();
    else if (event.key === '-') zoomOut();
    else if (event.key === '0') setView(start);
    else return;
    event.preventDefault();
  }

  // The zoom buttons use aria-disabled: a disabled button drops the focus, and the keys would stop working.
  return <dialog ref={dialog} tabIndex={-1} className="photo-viewer" aria-label={`Photos of ${name}`} onKeyDown={keys}
    onCancel={event => { event.preventDefault(); onClose(); }} onClose={() => { if (dialog.current && !dialog.current.open) onClose(); }}>
    <div className="viewer-bar">
      <p className="viewer-title"><span dir="auto">{name}</span>{many && <small aria-live="polite">Photo {index + 1} of {photos.length}</small>}</p>
      <div className="viewer-tools" role="group" aria-label="Zoom">
        <button type="button" aria-label="Zoom out" aria-disabled={!zoomed} onClick={zoomOut}><Minus size={19} /></button>
        <output aria-label="Zoom level">{Math.round(view.scale * 100)}%</output>
        <button type="button" aria-label="Zoom in" aria-disabled={!fit.width || view.scale >= max - .001} onClick={zoomIn}><Plus size={19} /></button>
        <button type="button" aria-label="Reset zoom" aria-disabled={!zoomed} onClick={() => setView(start)}><RotateCcw size={18} /></button>
      </div>
      <button type="button" className="viewer-close" aria-label="Close photo" onClick={onClose}><X size={22} /></button>
    </div>
    <div className="viewer-body">
      <div ref={stage} className={`viewer-stage ${dragging ? 'dragging' : ''} ${zoomed ? 'zoomed' : ''}`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <img key={photo.key} src={photo.full || photo.src} alt={photo.alt} draggable={false} decoding="async"
          style={{ width: fit.width || undefined, height: fit.height || undefined, opacity: fit.width ? 1 : 0, transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          onLoad={event => { const { naturalWidth: width, naturalHeight: height } = event.currentTarget; setLoaded(all => ({ ...all, [photo.key]: { width, height } })); }} />
      </div>
      {many && <><button type="button" className="viewer-arrow previous" aria-label="Previous photo" onClick={() => show(index - 1)}><ChevronLeft size={26} /></button>
        <button type="button" className="viewer-arrow next" aria-label="Next photo" onClick={() => show(index + 1)}><ChevronRight size={26} /></button></>}
    </div>
    {(many || photo.illustrative) && <div className="viewer-foot">
      {photo.illustrative && <p>Illustrative photo, not supplied by the store. The product may look different.</p>}
      {many && <div className="viewer-thumbs" role="group" aria-label="Choose a photo">{photos.map((item, i) =>
        <button type="button" key={item.key} aria-label={`Photo ${i + 1}`} aria-pressed={i === index} onClick={() => show(i)}><img src={item.src} alt="" draggable={false} /></button>)}</div>}
    </div>}
  </dialog>;
}
