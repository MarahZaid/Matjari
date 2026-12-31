import { useEffect, useRef, useState } from 'react';
import { Store } from 'lucide-react';
import { base } from '../services/api';
import { useAuth } from '../auth/context';
import { fallbackStoreCover } from './storeCoverGallery';
import { storeMonogram } from './storeBrand';
import { withoutCover } from '../services/coverFile.js';

// Most stores have no uploaded cover. The API says so with hasCover: false, and then nothing is requested. When it does not
// say (undefined), the cover is requested, and a 404 is remembered in withoutCover and not asked again.
export default function StoreCover({ store, privateAccess = false, revision = 0, useDefault = false, onStatus, className = '' }) {
  const { token } = useAuth(), ref = useRef(null), [visible,setVisible] = useState(false), [result,setResult] = useState(null), [broken,setBroken] = useState('');
  const path = privateAccess ? `/api/tenants/${encodeURIComponent(store.tenantId)}/stores/${encodeURIComponent(store.id)}/cover` : `/api/stores/${encodeURIComponent(store.slug)}/cover`;
  const key = `${path}:${revision}:${privateAccess ? token : ''}`;
  useEffect(() => { const node = ref.current; if (!node) return; if (!('IntersectionObserver' in window)) { const timer = setTimeout(() => setVisible(true),0); return () => clearTimeout(timer); } const observer = new IntersectionObserver(entries => { if (entries.some(e => e.isIntersecting)) { setVisible(true); observer.disconnect(); } },{rootMargin:'200px'}); observer.observe(node); return () => observer.disconnect(); },[]);
  const none = store.hasCover === false;
  useEffect(() => {
    if (none || !visible || withoutCover.has(key)) return;
    let live = true, objectUrl; const controller = new AbortController();
    fetch(`${base}${path}`, { ...(privateAccess ? {headers:{Authorization:`Bearer ${token}`}} : {}), signal:controller.signal })
      .then(async response => {
        // An unread error body keeps the request (and its connection) open in the browser.
        if (!response.ok) await response.arrayBuffer();
        if (response.status === 404) { withoutCover.add(key); return { missing:true }; }
        if (!response.ok) return {};
        return { blob:await response.blob() };
      })
      .then(value => { if (!live) return; if (value.blob) objectUrl = URL.createObjectURL(value.blob); setResult({key, url:objectUrl || '', missing:!!value.missing}); })
      .catch(() => { if (live) setResult({key, url:'', missing:false}); });
    return () => { live = false; controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  },[none,visible,path,privateAccess,token,key]);
  const current = result?.key === key ? result : null;
  const fallback = fallbackStoreCover(store);
  const status = none || withoutCover.has(key) || current?.missing ? 'default' : !current ? 'loading' : current.url && broken !== current.url ? 'custom' : 'error';
  useEffect(() => onStatus?.(status), [status, onStatus]);
  const source = !useDefault && status === 'custom' ? current.url : fallback;
  return <div ref={ref} className={`store-cover ${className}`}>{source && broken !== source ? <img key={source} src={source} alt="" loading="lazy" decoding="async" onError={() => setBroken(source)} /> : <><Store size={36} aria-hidden="true" /><span>{storeMonogram(store.name)}</span></>}</div>;
}
