import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRight, CircleCheck, CircleX, Clock, PackageOpen, PlugZap, Undo2, X } from 'lucide-react';
import { badgeTone, orderSteps, readable } from './labels.js';

export function PageHeading({ title, description, children }) {
  return <div className="seller-heading"><div><h1>{title}</h1>{description && <p>{description}</p>}</div>{children && <div className="seller-heading-actions">{children}</div>}</div>;
}
export function Badge({ children, tone }) {
  return <span className={`seller-badge ${tone ?? badgeTone(children)}`}>{typeof children === 'string' ? readable(children) : children}</span>;
}
export function Stats({ items }) {
  return <div className="seller-stats">{items.map(({ label, value, detail, icon: Icon, tone = '' }) => <article className="seller-stat" key={label}><div><span>{label}</span>{Icon && <span className={`stat-icon ${tone}`} aria-hidden="true"><Icon size={22} /></span>}</div><strong className={value === 'Not measured' ? 'none' : undefined}>{value}</strong>{detail && <small>{detail}</small>}</article>)}</div>;
}
export function Modal({ title, children, onClose, size = '' }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  // Browsers force a dialog shut on a second Escape. Ask again, and reopen it if the owner is still busy.
  function closed() {
    if (!ref.current || ref.current.open) return;
    onClose();
    setTimeout(() => { if (ref.current?.isConnected && !ref.current.open) ref.current.showModal(); });
  }
  return <dialog className={`seller-dialog ${size}`} aria-label={title} ref={ref} onCancel={event => { event.preventDefault(); onClose(); }} onClose={closed} onMouseDown={event => { if (event.target === ref.current) onClose(); }}>
    <div className="seller-dialog-heading"><h2>{title}</h2><button type="button" aria-label="Close form" onClick={onClose}><X size={20} /></button></div>
    <div className="seller-dialog-body">{children}</div>
  </dialog>;
}
export function Field({ label, hint, children }) {
  return <label className="seller-field"><span>{label}</span>{children}{hint && <small>{hint}</small>}</label>;
}
export function Empty({ title = 'Nothing here yet', text = 'No results match your filters.', children }) {
  return <div className="seller-empty"><PackageOpen size={30} strokeWidth={1.6} aria-hidden="true" /><h3>{title}</h3><p>{text}</p>{children}</div>;
}
export function Pager({ page, total, onChange, size = 6 }) {
  const pages = Math.max(1, Math.ceil(total / size));
  return <div className="seller-pager"><span>{total} results, page {page} of {pages}</span><div><button disabled={page <= 1} onClick={() => onChange(page - 1)}>Previous</button><button disabled={page >= pages} onClick={() => onChange(page + 1)}>Next</button></div></div>;
}
export function Breadcrumb({ items }) {
  return <nav className="breadcrumb" aria-label="Breadcrumb">{items.map(([label, to]) => to ? <span key={label}><Link to={to}>{label}</Link> <ChevronRight size={12} aria-hidden="true" /></span> : <span key={label} aria-current="page">{label}</span>)}</nav>;
}
export function Price({ value, currency }) { return <span className="price">{value} <small>{currency}</small></span>; }
// Payment is a separate fact from delivery, so it is drawn differently from an order's status badge.
const paymentIcons = { paid: CircleCheck, succeeded: CircleCheck, unpaid: Clock, pending: Clock, failed: CircleX, refunded: Undo2 };
export function PaymentStatus({ value }) {
  const Icon = paymentIcons[value];
  return <span className={`payment ${badgeTone(value)}`}>{Icon && <Icon size={17} aria-hidden="true" />}{readable(value) || '—'}</span>;
}
export function Awning() { return <span className="awning" aria-hidden="true" />; }
export function OrderTimeline({ status }) {
  const at = orderSteps.indexOf(status);
  if (at < 0) return null;
  return <ol className="timeline" aria-label="Order progress">{orderSteps.map((step, i) => <li key={step} aria-current={i === at ? 'step' : undefined} className={`${i <= at ? 'reached' : ''} ${i < at ? 'passed' : ''}`}>{readable(step)}</li>)}</ol>;
}
// Shown where the interface is finished but the API route does not exist yet.
export function PendingService({ title, children, onRetry }) {
  return <section className="seller-card pending-service"><PlugZap size={24} aria-hidden="true" /><h2>{title}</h2><p>{children}</p>{onRetry && <div className="button-row"><button onClick={onRetry}>Check again</button></div>}</section>;
}
