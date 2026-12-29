import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { apiMode } from '../../services/api.js';
import { collage, kindLink, productPhoto } from './content.js';

// With a mouse, the photos lean a few pixels towards the pointer, the nearer ones more. CSS eases the movement.
function useLean() {
  const stage = useRef(null);
  useEffect(() => {
    const node = stage.current;
    if (!window.matchMedia('(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)').matches) return;
    let frame = 0, x = 0, y = 0;
    const draw = () => { frame = 0; node.style.setProperty('--lean-x', x.toFixed(3)); node.style.setProperty('--lean-y', y.toFixed(3)); };
    const aim = (toX, toY) => { x = toX; y = toY; frame ||= requestAnimationFrame(draw); };
    const move = event => event.buttons || aim(event.clientX / window.innerWidth * 2 - 1, event.clientY / window.innerHeight * 2 - 1), rest = () => aim(0, 0);
    const stop = () => { cancelAnimationFrame(frame); frame = 0; }; // a pressed photo stays under the pointer
    node.addEventListener('pointermove', move, { passive: true });
    node.addEventListener('pointerleave', rest);
    node.addEventListener('pointerdown', stop);
    return () => { stop(); node.removeEventListener('pointerdown', stop); node.removeEventListener('pointermove', move); node.removeEventListener('pointerleave', rest); };
  }, []);
  return stage;
}

export default function Hero() {
  return <section className="hero" ref={useLean()}>
    <div className="container hero-inner">
      <div className="hero-copy">
        <h1>Many Stores. <span className="hero-one"><span className="hero-word">One<svg viewBox="0 0 200 16" preserveAspectRatio="none" aria-hidden="true"><path pathLength="1" d="M3 10.5C38 5.5 92 3.5 131 5.2c24 1 46 3 66 5.3" /></svg></span> Marketplace.</span></h1>
        <p>Independent shops for home, fashion, tech and more, with one cart and one place to follow every order.</p>
        <div className="hero-links">
          <Link className="button" to="/products">Shop all products <ArrowRight size={18} aria-hidden="true" /></Link>
          <Link className="button secondary" to="/stores">Explore the stores</Link>
        </div>
      </div>
      <ul className="collage" aria-label="Shop by kind of product">{collage.map(({ photo, kind, sizes }, i) => {
        const { label, to } = kindLink(kind, apiMode);
        return <li key={photo}><Link to={to}><img {...productPhoto(photo)} sizes={sizes} alt="" decoding="async" fetchPriority={i ? undefined : 'high'} /><span>{label}</span></Link></li>;
      })}</ul>
    </div>
  </section>;
}
