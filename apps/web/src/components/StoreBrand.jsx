import { Link } from 'react-router-dom';
import { storeAccent, storeMonogram } from './storeBrand';

export function Monogram({ store, className = 'store-brand__monogram' }) {
  return <span className={className} style={{ '--store-accent': storeAccent(store) }} aria-hidden="true">{storeMonogram(store.name)}</span>;
}

export default function StoreBrand({ store, heading: Heading = 'h3', to }) {
  return (
    <div className="store-brand__identity">
      <Monogram store={store} />
      <Heading className="store-brand__name" title={store.name}>{to ? <Link to={to}>{store.name}</Link> : store.name}</Heading>
    </div>
  );
}
