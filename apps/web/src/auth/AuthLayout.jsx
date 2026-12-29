import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Brand } from '../components/Marketplace';
import ThemeToggle from '../theme/ThemeToggle';
import { Awning } from '../ui/kit';

// Photos of the bundled gallery (credits: public/product-images/README.md), as a shop window. They are decoration, so
// they carry no text. Each set has one tall frame, two beside it and a small one that overlaps them.
const windows = {
  login: ['cotton-shirt-2', 'headphones-7', 'ceramic-bowl-4', 'desk-lamp-6'],
  register: ['canvas-bag-6', 'oak-shelf-7', 'watch-strap-10', 'notebook-7'],
};
const base = import.meta.env.BASE_URL;
const file = (name, width) => `${base}product-images/${name}-${width}.webp`;
// Lazy images in a hidden block are never downloaded: a phone fetches only its strip, a desktop only its window.
const Photo = ({ name, sizes }) => <img src={file(name, 400)} srcSet={`${file(name, 400)} 400w, ${file(name, 800)} 800w`} sizes={sizes} alt="" loading="lazy" decoding="async" />;

export default function AuthLayout({ view, headline, text, children }) {
  const photos = windows[view];
  return <div className={`auth-layout auth-${view}`}>
    <aside className="auth-story">
      <Awning />
      <div className="auth-story-inner">
        <Brand />
        <div className="auth-window" aria-hidden="true">{photos.map(name => <span key={name}><Photo name={name} sizes="(max-width: 1440px) 480px, 640px" /></span>)}</div>
        <div className="auth-words"><h2>{headline}</h2><p>{text}</p></div>
      </div>
    </aside>
    <section className="auth-panel">
      <div className="auth-band"><Awning /><Brand /><div className="auth-strip" aria-hidden="true">{photos.map(name => <span key={name}><Photo name={name} sizes="200px" /></span>)}</div></div>
      <div className="auth-top"><Link to="/" className="auth-back"><ArrowLeft size={17} aria-hidden="true" /> Back to marketplace</Link><ThemeToggle /></div>
      <div className="auth-main">{children}</div>
    </section>
  </div>;
}
