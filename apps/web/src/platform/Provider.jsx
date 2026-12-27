import { useCallback, useEffect, useRef, useState } from 'react';
import { PlatformContext } from './context';
import { apiMode } from '../services/api';
import { loadDemo, saveDemo, resetDemo, browserStorage } from './persistence';
export default function PlatformProvider({ children }) {
  const [initial] = useState(() => loadDemo(browserStorage));
  const [data, reactSetData] = useState(initial.data);
  const current = useRef(initial.data);
  const setData = useCallback(update => {
    const next = typeof update === 'function' ? update(current.current) : update;
    current.current = next;
    reactSetData(next);
  }, []);
  function transact(action) {
    const result = action(current.current);
    if (!result.error) setData(result.data);
    return result;
  }
  const [writable, setWritable] = useState(initial.writable);
  const [message, setMessage] = useState(initial.message);
  useEffect(() => {
    // The live site never uses the demo records, so it must not write them to the visitor's browser.
    if (apiMode || !writable) return;
    const saved = saveDemo(browserStorage, data);
    const timer = !saved ? setTimeout(() => setMessage('Browser storage is unavailable. Changes remain in memory until this page closes.'), 0) : null;
    return () => clearTimeout(timer);
  }, [data, writable]);
  function reset() {
    if (!window.confirm('Reset all demo products, stores, orders, selections, and cart to the seed?')) return;
    const result = resetDemo(browserStorage);
    setData(result.data);
    setWritable(true);
    setMessage(result.saved ? 'Demo data reset.' : 'Demo reset in memory. Browser storage is unavailable.');
  }
  return <PlatformContext.Provider value={{ data, setData, transact, reset, message }}>{children}</PlatformContext.Provider>;
}
