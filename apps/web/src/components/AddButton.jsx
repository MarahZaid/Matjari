import { useEffect, useState } from 'react';
import { Check, Plus } from 'lucide-react';

// The Add button of a product card. It confirms on the spot; the cart's own message is announced to screen readers.
export default function AddButton({ name, disabled, onAdd }) {
  const [added, setAdded] = useState(false);
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(false), 1800);
    return () => clearTimeout(timer);
  }, [added]);
  return <button className={`add-button ${added ? 'added' : ''}`} disabled={disabled} aria-label={`Add ${name} to cart`} onClick={async () => { if (await onAdd()) setAdded(true); }}>
    {added ? <><Check size={17} aria-hidden="true" /><span>Added</span></> : <><Plus size={17} aria-hidden="true" /><span>Add</span></>}
  </button>;
}
