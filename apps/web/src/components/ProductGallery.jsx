import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Maximize2 } from 'lucide-react';
import { ImageFallback } from './ProductControls.jsx';
import PhotoViewer from './PhotoViewer.jsx';
import { hoverScale } from './zoom.js';

// Magnifies the photo in its frame under a mouse, easing towards the cursor. Touch screens use the viewer instead.
function useMagnifier(photo) {
  const frame = useRef(null), motion = useRef({ x: 50, y: 50, scale: 1, target: null, handle: 0 });
  useEffect(() => { const state = motion.current; return () => cancelAnimationFrame(state.handle); }, []);
  function draw() {
    const state = motion.current, image = frame.current?.querySelector('img');
    state.handle = 0;
    if (!image) return;
    const goal = state.target ?? { x: state.x, y: state.y, scale: 1 };
    const ease = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : .18;
    let moving = false;
    for (const key of ['x', 'y', 'scale']) {
      const rest = goal[key] - state[key];
      if (Math.abs(rest) > (key === 'scale' ? .002 : .05)) { state[key] += rest * ease; moving = true; } else state[key] = goal[key];
    }
    image.style.transformOrigin = `${state.x}% ${state.y}%`;
    image.style.transform = state.scale === 1 ? '' : `scale(${state.scale})`;
    if (moving) state.handle = requestAnimationFrame(draw);
  }
  function aim(target) {
    motion.current.target = target;
    if (!motion.current.handle) motion.current.handle = requestAnimationFrame(draw);
  }
  function move(event) {
    if (event.pointerType !== 'mouse' || !photo) return;
    const box = frame.current.getBoundingClientRect(), image = frame.current.querySelector('img');
    const width = photo.width || image?.naturalWidth || 0, height = photo.height || image?.naturalHeight || 0;
    const scale = event.target.closest('.gallery-step') || !width ? 1 : hoverScale(width, Math.min(box.width, box.height * width / height));
    const at = { x: (event.clientX - box.left) / box.width * 100, y: (event.clientY - box.top) / box.height * 100 };
    if (motion.current.scale === 1) Object.assign(motion.current, at);
    aim(scale > 1 ? { ...at, scale } : null);
  }
  return { ref: frame, onPointerMove: move, onPointerLeave: () => aim(null) };
}

export default function ProductGallery({ photos, name, category }) {
  const [index, setIndex] = useState(0), [open, setOpen] = useState(false), [failed, setFailed] = useState([]);
  const usable = photos.filter(photo => !failed.includes(photo.key));
  const at = Math.min(index, usable.length - 1), photo = usable[at], many = usable.length > 1;
  const magnifier = useMagnifier(photo), swipe = useRef(null);
  const step = by => setIndex((at + by + usable.length) % usable.length);
  const fail = key => setFailed(all => [...all, key]);
  return <div className="product-gallery">
    <div className={`detail-image ${photo ? 'has-photo' : ''}`} {...magnifier}
      onTouchStart={event => { swipe.current = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : null; }}
      onTouchEnd={event => {
        const from = swipe.current, to = event.changedTouches[0];
        swipe.current = null;
        if (many && from && Math.abs(to.clientX - from.x) > 45 && Math.abs(to.clientX - from.x) > 1.5 * Math.abs(to.clientY - from.y)) { event.preventDefault(); step(to.clientX < from.x ? 1 : -1); }
      }}>
      {photo ? <>
        <img key={photo.key} className={photo.illustrative ? 'default-photo' : undefined} src={photo.src} srcSet={photo.srcSet} sizes={photo.srcSet && '(max-width: 899px) 100vw, 800px'}
          width={photo.width} height={photo.height} alt={photo.alt} loading="eager" fetchPriority="high" decoding="async" onError={() => fail(photo.key)} />
        <button type="button" className="gallery-open" aria-label="View photo full screen" onClick={() => setOpen(true)}><span aria-hidden="true"><Maximize2 size={17} /><span>Zoom</span></span></button>
        {photo.illustrative && <span className="photo-label" aria-hidden="true">Illustrative photo</span>}
      </> : <ImageFallback alt={name} category={category} />}
      {many && <>
        <button type="button" className="gallery-step previous" aria-label="Previous photo" onClick={() => step(-1)}><ChevronLeft size={22} /></button>
        <button type="button" className="gallery-step next" aria-label="Next photo" onClick={() => step(1)}><ChevronRight size={22} /></button>
        <span className="gallery-count" aria-hidden="true">{at + 1} / {usable.length}</span>
      </>}
    </div>
    {many && <div className="product-thumbnails" role="group" aria-label="Product images">
      {usable.map((item, i) => <button type="button" key={item.key} aria-label={`Show image ${i + 1}`} aria-pressed={i === at} onClick={() => setIndex(i)}>
        <img src={item.src} alt="" loading="lazy" decoding="async" onError={() => fail(item.key)} /></button>)}
    </div>}
    {photo?.illustrative && <p className="photo-note">Illustrative photo, not supplied by the store. The product may look different.</p>}
    {open && photo && <PhotoViewer photos={usable} index={at} name={name} onIndex={setIndex} onClose={() => setOpen(false)} />}
  </div>;
}
