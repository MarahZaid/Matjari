import { useEffect, useState } from 'react';
import { ChevronDown, SlidersHorizontal, X } from 'lucide-react';

// A column beside the results on wide screens; a collapsed panel above them on small ones.
export default function FilterPanel({ count, onClear, children }) {
  const [open, setOpen] = useState(() => window.matchMedia('(min-width: 900px)').matches);
  useEffect(() => {
    const wide = window.matchMedia('(min-width: 900px)'), change = event => setOpen(event.matches);
    wide.addEventListener('change', change);
    return () => wide.removeEventListener('change', change);
  }, []);
  return <details className="filter-panel" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary><SlidersHorizontal size={18} aria-hidden="true" />Filters{count > 0 && ` (${count})`}<ChevronDown size={16} style={{ marginLeft: 'auto' }} aria-hidden="true" /></summary>
    <div className="filter-content"><div className="filter-title"><h2>Filters</h2>{count > 0 && <button className="plain-button" onClick={onClear}>Clear filters</button>}</div>{children}</div>
  </details>;
}
export function Chips({ items }) {
  return items.length > 0 && <div className="chips" aria-label="Active filters" role="group">{items.map(([label, remove]) => <button key={label} onClick={remove} aria-label={`Remove filter: ${label}`}>{label}<X size={14} aria-hidden="true" /></button>)}</div>;
}
