import { useEffect, useRef, useState } from 'react';

// True once the element comes near the screen, so sections further down ask the server only when a shopper gets there.
export function useNearView(margin = '400px') {
  const ref = useRef(null), [near, setNear] = useState(() => !('IntersectionObserver' in window));
  useEffect(() => {
    if (near || !ref.current) return;
    const observer = new IntersectionObserver(entries => { if (entries.some(entry => entry.isIntersecting)) setNear(true); }, { rootMargin: margin });
    observer.observe(ref.current);
    return () => observer.disconnect();
  }, [near, margin]);
  return [ref, near];
}
