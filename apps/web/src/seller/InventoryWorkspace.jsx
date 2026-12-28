import { useState } from 'react';
import { apiRequest } from '../services/api.js';
import { sellerProduct, withQuery } from '../services/products.js';
import { useCursor } from '../services/useCursor.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { RequestStatus } from '../components/ProductControls.jsx';
import { Badge, Empty, Field, Modal, PageHeading } from '../ui/kit.jsx';
import { dayTime } from '../ui/labels.js';
import { ActionError, SellerPager } from './ProductFeedback.jsx';
import { ProductThumb } from '../components/ProductThumb.jsx';
import { defaultProductPhoto } from '../components/productGallery.js';
import { useSellerAction } from './useSellerAction.js';
import { adjustmentPayload, readAdjustment, submitAdjustment } from './adjustment-intent.js';

const labels = { IN: 'In stock', LOW: 'Low stock', OUT: 'Out of stock', UNKNOWN: 'Inventory unavailable' };

export default function InventoryWorkspace({ store, scope, token, identity }) {
  const [stockStatus, setFilter] = useState('');
  const [selected, setSelected] = useState(null);
  const [revision, setRevision] = useState(0);
  const page = useCursor(stockStatus);
  const result = useProductRequest(withQuery(`${scope}/inventory`, { stockStatus, cursor: page.cursor }), token, revision);
  const refresh = () => setRevision(value => value + 1);
  return <>
    <PageHeading title="Inventory" description={`Stock of ${store.name}. Reserved units belong to orders that are not delivered yet.`} />
    <section className="seller-card">
      <div className="seller-filters"><Field label="Stock status"><select value={stockStatus} onChange={event => setFilter(event.target.value)}>
        <option value="">All stock statuses</option>{Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></Field></div>
      <RequestStatus result={result} onRetry={refresh} />
      {result.data && (!result.data.items.length ? <Empty text={stockStatus ? 'No products have this stock status.' : 'Add products to start tracking their stock.'} /> : <div className="seller-table-wrap"><table>
        <thead><tr>{['Product', 'On hand', 'Reserved', 'Available', 'Status', 'Actions'].map((label, i) => <th key={label} scope="col" className={i > 0 && i < 4 ? 'num' : undefined}>{label}</th>)}</tr></thead>
        <tbody>{result.data.items.map(({ product, inventory, stockStatus: status }) => <tr key={product.id}>
          <td><div className="seller-product-cell"><ProductThumb image={product.primaryImage} token={token} product={product} /><div><strong dir="auto">{product.name}</strong><small>{product.sku}{!product.primaryImage && defaultProductPhoto(product) && ' · Illustrative photo'}</small></div></div></td>
          <td className="num">{inventory?.quantityOnHand ?? '—'}</td><td className="num">{inventory?.reservedQuantity ?? '—'}</td>
          <td className="num">{inventory?.availableQuantity ?? '—'}</td><td><Badge tone={{ IN: 'good', LOW: 'wait', OUT: 'bad' }[status] || ''}>{labels[status]}</Badge></td>
          <td><button aria-label={`Adjust stock of ${product.name}`} onClick={() => setSelected(product.id)}>Adjust stock</button></td>
        </tr>)}</tbody>
      </table></div>)}
      <SellerPager page={page} result={result} />
    </section>
    {selected && <InventoryDetail key={selected} path={`${sellerProduct(scope, selected)}/inventory`} token={token}
      scope={{ ...identity, productId: selected }} revision={revision} refresh={refresh} close={() => setSelected(null)} />}
  </>;
}

function InventoryDetail({ path, token, scope, revision, refresh, close }) {
  const result = useProductRequest(path, token, revision);
  const historyPage = useCursor(revision);
  const history = useProductRequest(withQuery(`${path}/movements`, { cursor: historyPage.cursor }), token, revision);
  const [notice, setNotice] = useState('');
  const inventory = result.data?.inventory;
  return <Modal title={result.data?.product.name || 'Product inventory'} size="wide" onClose={close}>
    <RequestStatus result={result} onRetry={refresh} />
    {notice && <p role="status" className="seller-feedback">{notice}</p>}
    {result.data && (inventory ? <dl className="inventory-balances">
      <div><dt>On hand</dt><dd>{inventory.quantityOnHand}</dd></div>
      <div><dt>Reserved</dt><dd>{inventory.reservedQuantity}</dd></div>
      <div><dt>Available</dt><dd>{inventory.availableQuantity}</dd></div>
    </dl> : <p>Inventory is unavailable for this product.</p>)}
    {result.data && <AdjustmentForm available={Boolean(inventory)} path={path} scope={scope} token={token} onAttempt={() => setNotice('')} onSuccess={() => {
      setNotice('Stock updated.');
      refresh();
    }} />}
    <h3>Stock history</h3>
    <RequestStatus result={history} onRetry={refresh} />
    {history.data && (!history.data.movements.length ? <Empty text="No stock movements on this page." /> : <div className="seller-table-wrap"><table>
      <thead><tr><th>Type</th><th>Quantity change</th><th>Note</th><th>Date</th></tr></thead>
      <tbody>{history.data.movements.map(move => <tr key={move.id}>
        <td>{move.movementType === 'restock' ? 'Restock' : 'Adjustment'}</td>
        <td>{move.quantityDelta > 0 ? '+' : ''}{move.quantityDelta}</td><td dir="auto">{move.note || '—'}</td>
        <td><time dateTime={move.createdAt}>{dayTime(move.createdAt)}</time></td>
      </tr>)}</tbody>
    </table></div>)}
    <SellerPager page={historyPage} result={history} />
  </Modal>;
}

function load(scope) {
  try { return { saved: readAdjustment(sessionStorage, scope) }; }
  catch (error) { return { error }; }
}

function AdjustmentForm({ available, path, scope, token, onAttempt, onSuccess }) {
  const [recovery, setRecovery] = useState(() => load(scope));
  const [kind, setKind] = useState('restock');
  const action = useSellerAction();
  function submit(values, retry) {
    action.run(async () => {
      try {
        await submitAdjustment({
          storage: sessionStorage, scope, retry, onAttempt, onConfirmed: onSuccess,
          preparePayload: () => adjustmentPayload(kind, values.get('quantity'), values.get('note')),
          send: (body, key) => apiRequest(`${path}/adjustments`, {
            token, method: 'POST', headers: { 'Idempotency-Key': key }, body, signal: AbortSignal.timeout(15000),
          }),
        });
      } finally {
        setRecovery(load(scope));
      }
    });
  }
  if (recovery.error) return <div><ActionError error={recovery.error} />
    <button onClick={() => setRecovery(load(scope))}>Check recovery storage</button></div>;
  if (recovery.saved) return <section aria-label="Unresolved adjustment">
    <p role="status">An earlier adjustment is unresolved. Retry it before making another adjustment for this product.</p>
    <p>{recovery.saved.quantityDelta > 0 ? '+' : ''}{recovery.saved.quantityDelta} units{recovery.saved.note && <>, “{recovery.saved.note}”</>}</p>
    <button className="button" disabled={action.pending} onClick={() => submit(null, true)}>{action.pending ? 'Checking adjustment…' : 'Retry same adjustment'}</button>
    <ActionError error={action.error} />
  </section>;
  return available && <form onSubmit={event => { event.preventDefault(); submit(new FormData(event.currentTarget), false); }}>
    <fieldset className="seller-form-grid" disabled={action.pending}>
      <Field label="Adjustment"><select value={kind} onChange={event => setKind(event.target.value)}>
        <option value="restock">Restock</option><option value="reduce">Reduce stock</option>
      </select></Field>
      <Field label="Quantity"><input name="quantity" inputMode="numeric" required /></Field>
      <div className="full"><Field label={kind === 'reduce' ? 'Reason' : 'Note (optional)'}><textarea name="note" required={kind === 'reduce'} /></Field></div>
      <button className="button">{action.pending ? 'Submitting…' : 'Apply adjustment'}</button>
    </fieldset>
    <ActionError error={action.error} />
  </form>;
}
