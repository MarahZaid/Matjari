import { useEffect, useState } from 'react';
import { apiRequest, base } from '../services/api.js';

export function CursorPager({ previous, next, pending, onPrevious, onNext }) {
  return <nav className="seller-pager" aria-label="Result pages">
    <button className="button secondary" disabled={!previous || pending} onClick={onPrevious}>Previous</button>
    <button className="button secondary" disabled={!next || pending} onClick={onNext}>Next</button>
  </nav>;
}

export function RequestStatus({ result, onRetry, unavailable = 'This resource is unavailable.' }) {
  if (result.loading) return <p role="status">Loading…</p>;
  if (!result.error) return null;
  const status = result.error.status;
  const message = status === 404 ? unavailable : status === 401 ? 'Your session has expired. Sign in again.'
    : status === 403 ? 'You no longer have access to this workspace.'
      : status === 400 ? 'Check the selected filters and values.' : 'Unable to load the latest data.';
  return <div><p role="alert">{message}</p>{onRetry && <button className="button secondary" onClick={onRetry}>Retry</button>}</div>;
}

function Image({ src, alt, eager }) {
  const [failed, setFailed] = useState(false);
  return src && !failed
    ? <img src={src} alt={alt} loading={eager ? 'eager' : 'lazy'} onError={() => setFailed(true)} />
    : <div className="image-fallback" role="img" aria-label={`${alt} · No image available`}>No image available</div>;
}

export function PublicProductImage({ path, alt, eager }) {
  const src = /^\/api\/products\/\d+\/media\/\d+$/.test(path || '') ? `${base}${path}` : '';
  return <Image key={src} src={src} alt={alt} eager={eager} />;
}

export function SellerProductImage({ path, token, revision, alt }) {
  const [result, setResult] = useState(null);
  const key = JSON.stringify([path, token, revision]);
  useEffect(() => {
    const controller = new AbortController();
    let url;
    apiRequest(path, { token, binary: true, signal: controller.signal }).then(blob => {
      if (controller.signal.aborted) return;
      url = URL.createObjectURL(blob);
      setResult({ key, url });
    }).catch(() => {});
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, path, token]);
  const src = result?.key === key ? result.url : '';
  return <Image key={src} src={src} alt={alt} />;
}
