import { storeAccent, storeMonogram } from './storeBrand';
import './store-brand.css';

export default function StoreBrand({ store, heading: Heading = 'h3' }) {
  const length = Array.from(store.name || '').length;
  const sizeClass = length > 110 ? ' store-brand--very-long' : length > 55 ? ' store-brand--long' : '';
  return (
    <div className={`store-brand${sizeClass}`} style={{ '--store-accent': storeAccent(store) }}>
      <div className="store-brand__identity">
        <span className="store-brand__monogram" aria-hidden="true">{storeMonogram(store.name)}</span>
        <Heading className="store-brand__name" title={store.name}>{store.name}</Heading>
      </div>
    </div>
  );
}
