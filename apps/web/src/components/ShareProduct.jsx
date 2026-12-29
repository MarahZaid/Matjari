import { useEffect, useRef, useState } from 'react';
import { Check, Share2 } from 'lucide-react';

// The device's own share sheet where there is one, otherwise the address goes to the clipboard, and if the browser
// refuses that too, it is shown for copying by hand.
export default function ShareProduct({ name, path }) {
  const [state, setState] = useState('idle'), field = useRef(null);
  const url = new URL(path, window.location.origin).href;
  useEffect(() => {
    if (state === 'manual') field.current.select();
    if (state !== 'copied') return;
    const timer = setTimeout(() => setState('idle'), 2500);
    return () => clearTimeout(timer);
  }, [state]);
  async function share() {
    if (navigator.share) {
      try { await navigator.share({ title: name, url }); return; }
      catch (error) { if (error.name === 'AbortError') return; }
    }
    try { await navigator.clipboard.writeText(url); setState('copied'); } catch { setState('manual'); }
  }
  return <div className="share-product">
    <button type="button" onClick={share}>{state === 'copied' ? <Check size={17} aria-hidden="true" /> : <Share2 size={17} aria-hidden="true" />}{state === 'copied' ? 'Link copied' : 'Share'}</button>
    <span className="sr-only" role="status">{state === 'copied' ? 'The product link was copied.' : ''}</span>
    {state === 'manual' && <label className="share-link">Copy this link<input ref={field} readOnly value={url} onFocus={event => event.target.select()} /></label>}
  </div>;
}
