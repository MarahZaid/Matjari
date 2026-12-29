import { useEffect, useRef, useState } from 'react';
import { ArrowUp } from 'lucide-react';

// Appears after about a screen and a half. A marker at that height is observed, so nothing runs while scrolling.
export default function BackToTop() {
  const marker = useRef(null), [away, setAway] = useState(false);
  useEffect(() => {
    if (!('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(([entry]) => setAway(!entry.isIntersecting && entry.boundingClientRect.bottom < 0));
    observer.observe(marker.current);
    return () => observer.disconnect();
  }, []);
  function top() {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    window.scrollTo({ top: 0, behavior: calm ? 'auto' : 'smooth' });
    // The button is about to disappear, so focus continues from the page heading.
    const heading = document.querySelector('h1');
    if (heading) { heading.tabIndex = -1; heading.focus({ preventScroll: true }); }
  }
  return <><span className="to-top-marker" ref={marker} aria-hidden="true" />
    <button type="button" className={`to-top ${away ? 'visible' : ''}`} aria-label="Back to top" onClick={top}><ArrowUp size={20} aria-hidden="true" /></button></>;
}
