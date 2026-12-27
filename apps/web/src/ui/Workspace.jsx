import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { ArrowUpRight, ChevronRight, Menu, X } from 'lucide-react';
import { Brand, TeamCredits } from '../components/Marketplace';

// Frame shared by the merchant and administrator areas: sidebar, top bar and mobile drawer.
export default function Workspace({ root, area, navigation, note, tools, children }) {
  const [open, setOpen] = useState(false), sidebar = useRef(null), { pathname } = useLocation();
  const title = navigation.find(([path]) => pathname.startsWith(`${root}/${path}`))?.[1];
  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement, oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    sidebar.current.querySelector('button').focus();
    function keyboard(event) {
      if (event.key === 'Escape') { setOpen(false); return; }
      if (event.key !== 'Tab') return;
      const controls = [...sidebar.current.querySelectorAll('a,button')], first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
    document.addEventListener('keydown', keyboard);
    return () => { document.body.style.overflow = oldOverflow; document.removeEventListener('keydown', keyboard); previous?.focus(); };
  }, [open]);
  return <div className="seller-shell">
    <aside id="workspace-navigation" ref={sidebar} className={`seller-sidebar ${open ? 'is-open' : ''}`} role={open ? 'dialog' : undefined} aria-modal={open || undefined} aria-label={`${area} navigation`}>
      <div className="seller-brand"><Brand /><button className="seller-mobile" aria-label="Close navigation" onClick={() => setOpen(false)}><X size={20} /></button></div>
      <p className="area">{area}</p>
      <nav aria-label={`${area} pages`}>{navigation.map(([path, label, Icon]) => <NavLink key={path} to={`${root}/${path}`} onClick={() => setOpen(false)}><Icon size={18} aria-hidden="true" />{label}</NavLink>)}</nav>
      <div className="seller-sidebar-bottom"><Link to="/"><ArrowUpRight size={18} aria-hidden="true" />Visit marketplace</Link>{note && <small>{note}</small>}</div>
    </aside>
    {open && <button className="seller-overlay" tabIndex={-1} aria-label="Close navigation" onClick={() => setOpen(false)} />}
    <div className="seller-workspace" inert={open}>
      <header className="seller-topbar seller-workspace-header">
        <div className="seller-crumb"><button className="seller-mobile" aria-label="Open navigation" aria-controls="workspace-navigation" aria-expanded={open} onClick={() => setOpen(true)}><Menu size={20} /></button><span>{area}</span>{title && <><ChevronRight size={14} aria-hidden="true" /><strong>{title}</strong></>}</div>
        <div className="seller-top-right">{tools}</div>
      </header>
      <main id="main" className="seller-main">{children}</main>
      <TeamCredits />
    </div>
  </div>;
}
