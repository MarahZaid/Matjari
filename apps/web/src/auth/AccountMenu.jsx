import { useEffect, useRef } from 'react';
import { ChevronDown } from 'lucide-react';

// A native disclosure that also closes on Escape and on a click elsewhere.
export default function AccountMenu({ initials, label, children }) {
  const ref = useRef(null);
  useEffect(() => {
    const close = event => {
      const menu = ref.current;
      if (!menu?.open) return;
      if (event.type === 'keydown') { if (event.key === 'Escape') { menu.open = false; menu.querySelector('summary').focus(); } }
      else if (!menu.contains(event.target)) menu.open = false;
    };
    document.addEventListener('keydown', close);
    document.addEventListener('pointerdown', close);
    return () => { document.removeEventListener('keydown', close); document.removeEventListener('pointerdown', close); };
  }, []);
  return <details className="account-menu" ref={ref}><summary aria-label="Account menu"><span className="avatar">{initials}</span>{label && <span className="word">{label}</span>}<ChevronDown size={14} aria-hidden="true" /></summary>{children}</details>;
}
