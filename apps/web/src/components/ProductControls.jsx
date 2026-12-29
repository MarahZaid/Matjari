import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { apiRequest } from '../services/api.js';
import { CategoryIcon } from '../ui/categoryIcons.js';
import { defaultProductPhoto } from './productGallery.js';
import { mediaUrl } from './productPhotos.js';

export function CursorPager({ page, previous, next, pending, onPrevious, onNext }) {
  if (!previous && !next) return null;
  return <nav className="seller-pager" aria-label="Result pages">
    <button disabled={!previous || pending} onClick={onPrevious}>Previous</button>
    {page && <span>Page {page}</span>}
    <button disabled={!next || pending} onClick={onNext}>Next</button>
  </nav>;
}

export function RequestStatus({ result, onRetry, unavailable = 'This resource is unavailable.' }) {
  if (result.loading) return <p role="status">Loading…</p>;
  if (!result.error) return null;
  const status = result.error.status;
  const message = status === 404 ? unavailable : status === 401 ? 'Your session has expired. Sign in again.'
    : status === 403 ? 'You no longer have access to this workspace.'
      : status === 400 ? 'Check the selected filters and values.' : 'Unable to load the latest data.';
  return <div className="alert"><p role="alert">{message}</p>{onRetry && <button onClick={onRetry}>Retry</button>}</div>;
}

// A missing photo keeps its place in the grid with a quiet tile, never someone else's picture.
export function ImageFallback({ alt, category, compact }) {
  return <div className={`image-fallback ${compact ? 'compact' : ''}`} role="img" aria-label={`${alt}, no photo available`}>{category ? <CategoryIcon category={category} strokeWidth={1.5} aria-hidden="true" /> : <ImageOff strokeWidth={1.5} aria-hidden="true" />}<span>No photo yet</span></div>;
}

function Image({ src, alt, eager, compact }) {
  const [failed, setFailed] = useState(false);
  return src && !failed
    ? <img src={src} alt={alt} loading={eager ? 'eager' : 'lazy'} decoding="async" onError={() => setFailed(true)} />
    : <ImageFallback alt={alt} compact={compact} />;
}

// A stock photo of the same kind of product, always labelled so it is not taken for the merchant's own.
export function DefaultProductImage({ photo, alt, eager, compact, label = !compact, sizes = '140px' }) {
  const [failed, setFailed] = useState(false);
  if (failed) return <ImageFallback alt={alt} compact={compact} />;
  return <>
    <img className="default-photo" src={photo.src} srcSet={photo.srcSet} sizes={sizes} width={800} height={600} alt={alt && `Illustrative photo of ${photo.type}, not supplied by the store`}
      title={label ? undefined : 'Illustrative photo'} loading={eager ? 'eager' : 'lazy'} decoding="async" onError={() => setFailed(true)} />
    {label && <span className="photo-label" aria-hidden="true">Illustrative photo</span>}
  </>;
}

// Pass `product` where a missing photo may be replaced by a default one. An uploaded photo always wins.
export function PublicProductImage({ path, product, alt, eager, compact, sizes }) {
  const photo = path ? null : defaultProductPhoto(product);
  if (photo) return <DefaultProductImage key={photo.src} photo={photo} alt={alt} eager={eager} compact={compact} sizes={sizes} />;
  const src = mediaUrl(path);
  return <Image key={src} src={src} alt={alt} eager={eager} compact={compact} />;
}

export function SellerProductImage({ path, token, revision, alt, compact }) {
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
  return <Image key={src} src={src} alt={alt} compact={compact} />;
}
