import { useRef, useState } from 'react';

export function useSellerAction() {
  const busy = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState(null);
  async function run(work) {
    if (busy.current) return;
    busy.current = true;
    setPending(true);
    setError(null);
    try { await work(); }
    catch (failure) { setError(failure); }
    finally { busy.current = false; setPending(false); }
  }
  return { pending, error, run };
}
