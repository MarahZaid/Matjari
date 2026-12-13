import { CursorPager } from '../components/ProductControls.jsx';

export function ActionError({ error }) {
  if (!error) return null;
  return <p role="alert" className="seller-error">{error.status >= 500 ? 'The server could not confirm this request.'
    : error.message || 'The request failed.'}</p>;
}

export function SellerPager({ page, result }) {
  return <CursorPager previous={page.previous} next={result.data?.nextCursor} pending={result.loading}
    onPrevious={() => page.move('previous')} onNext={() => page.move('next', result.data.nextCursor)} />;
}
