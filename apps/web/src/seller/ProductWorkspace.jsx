import { useEffect, useRef, useState } from 'react';
import { useSeller } from './context.js';
import { useAuth } from '../auth/context.js';
import { apiRequest } from '../services/api.js';
import { sellerProduct, storeScope, validPrice, withQuery } from '../services/products.js';
import { useProductRequest } from '../services/useProductRequest.js';
import { useCursor } from '../services/useCursor.js';
import { RequestStatus, SellerProductImage } from '../components/ProductControls.jsx';
import { useSearchParams } from 'react-router-dom';
import { Badge, Empty, Field, Modal, PageHeading, Price } from '../ui/kit.jsx';
import StoreRequired from './StoreRequired.jsx';
import { ProductThumb } from '../components/ProductThumb.jsx';
import { defaultProductPhoto } from '../components/productGallery.js';
import InventoryWorkspace from './InventoryWorkspace.jsx';
import { useSellerAction } from './useSellerAction.js';
import { ActionError, SellerPager } from './ProductFeedback.jsx';

const pendingCreations = new Map();

export default function ProductWorkspace({ inventory = false }) {
  const seller = useSeller();
  const { token, session } = useAuth();
  const store = seller.stores.find(row => row.id === seller.storeId && row.tenantId === seller.tenantId);
  if (!store || seller.loading) return <><PageHeading title={inventory ? 'Inventory' : 'Products'} /><StoreRequired /></>;
  const actorId = String(session.user.id);
  const scope = storeScope(seller.tenantId, store.id);
  const identity = { actorId, tenantId: seller.tenantId, storeId: store.id };
  return inventory ? <InventoryWorkspace key={`${actorId}:${scope}`} store={store} scope={scope} token={token} identity={identity} />
    : <Products key={`${actorId}:${scope}`} scope={scope} token={token} store={store} actorId={actorId} />;
}

function Products({ scope, token, store, actorId }) {
  const [view, setView] = useState('products');
  const [active, setActive] = useState('');
  const [categoryId, setCategory] = useState('');
  const [revision, setRevision] = useState(0);
  const [params, setParams] = useSearchParams();
  const [dialog, setDialog] = useState(() => params.has('add') ? { kind: 'product' } : null);
  useEffect(() => { if (params.has('add')) setParams({}, { replace: true }); }, [params, setParams]);
  const [notice, setNotice] = useState('');
  const filters = withQuery(`${scope}/products`, { active, categoryId });
  const page = useCursor(filters);
  const result = useProductRequest(view === 'products' ? withQuery(`${scope}/products`, { active, categoryId, cursor: page.cursor }) : null, token, revision);
  const categories = useProductRequest(`${scope}/categories`, token, revision);
  const action = useSellerAction();
  const rows = categories.data?.categories ?? [];
  function refresh(message, resetCategory = false) {
    if (resetCategory) setCategory('');
    page.reset();
    setRevision(value => value + 1);
    setNotice(message);
    setDialog(null);
  }
  return <>
    <PageHeading title="Products" description={`Everything ${store.name} sells`}>
      <div className="segmented tabs" role="group" aria-label="View">{[['products', 'Products'], ['categories', 'Categories']].map(([value, name]) => <button key={value} aria-pressed={view === value} disabled={action.pending} onClick={() => { setView(value); setDialog(null); }}>{name}</button>)}</div>
      <button className="button" disabled={!categories.data || action.pending} onClick={() => setDialog({ kind: view === 'categories' ? 'category' : 'product' })}>
        {view === 'categories' ? 'Add category' : 'Add product'}
      </button>
    </PageHeading>
    {notice && <p role="status" className="seller-feedback">{notice}</p>}
    {(categories.error || view === 'categories') && <RequestStatus result={categories} onRetry={() => setRevision(value => value + 1)} />}
    <ActionError error={action.error} />
    {view === 'categories' ? <section className="seller-card seller-table-wrap">
      {categories.data && (!rows.length ? <Empty title="No categories yet" text="Categories help shoppers filter this store." /> : <table>
        <thead><tr><th>Name</th><th>Slug</th><th>Actions</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}><td dir="auto">{row.name}</td><td className="admin-muted">{row.slug}</td><td><div className="seller-row-actions">
          <button onClick={() => setDialog({ kind: 'category', row })}>Edit</button>
          <button className="admin-link-danger" aria-label={`Delete ${row.name}`} onClick={() => setDialog({ kind: 'delete-category', row })}>Delete</button>
        </div></td></tr>)}</tbody>
      </table>)}
    </section> : <section className="seller-card">
      <div className="seller-filters">
        <Field label="Status"><select value={active} onChange={e => setActive(e.target.value)}><option value="">All</option><option value="true">Active</option><option value="false">Inactive</option></select></Field>
        <Field label="Product category"><select value={categoryId} onChange={e => setCategory(e.target.value)}><option value="">All</option><option value="none">Uncategorized</option>{rows.map(row => <option key={row.id} value={row.id}>{row.name}</option>)}</select></Field>
      </div>
      <RequestStatus result={result} onRetry={() => setRevision(value => value + 1)} />
      {result.data && (!result.data.products.length ? <Empty title={active || categoryId ? 'No matching products' : 'No products yet'} text={active || categoryId ? 'Change the filters to see more.' : 'Add your first product, then its photos.'} /> : <div className="seller-table-wrap"><table>
        <thead><tr>{['Product', 'Category', 'Price', 'Available', 'Status', 'Actions'].map(name => <th key={name} scope="col" className={name === 'Available' ? 'num' : undefined}>{name}</th>)}</tr></thead>
        <tbody>{result.data.products.map(row => <tr key={row.id}>
          <td><div className="seller-product-cell"><ProductThumb image={row.primaryImage} token={token} product={row} /><div><strong dir="auto">{row.name}</strong><small>{row.sku}{!row.primaryImage && defaultProductPhoto(row) && ' · Illustrative photo'}</small></div></div></td>
          <td>{row.categoryId === null ? 'Uncategorized' : rows.find(category => category.id === row.categoryId)?.name ?? 'Category unavailable'}</td>
          <td><Price value={row.price} currency={row.currency} /></td><td className="num">{row.inventory ? <span className={row.inventory.availableQuantity ? '' : 'stock unavailable'}>{row.inventory.availableQuantity || 'Out of stock'}</span> : 'Unavailable'}</td>
          <td><Badge>{row.active ? 'active' : 'inactive'}</Badge></td>
          <td><div className="product-actions">
            <button disabled={!categories.data || action.pending} onClick={() => setDialog({ kind: 'product', row })}>Edit</button>
            <button disabled={action.pending} onClick={() => setDialog({ kind: 'media', row })}>Images</button>
            <button disabled={action.pending} onClick={() => action.run(async () => {
              await apiRequest(sellerProduct(scope, row.id), { token, method: 'PATCH', body: { active: !row.active } });
              refresh(row.active ? 'Product deactivated.' : 'Product activated.');
            })}>{row.active ? 'Deactivate' : 'Activate'}</button>
            <button className="admin-link-danger" aria-label={`Delete ${row.name}`} disabled={action.pending} onClick={() => setDialog({ kind: 'delete-product', row })}>Delete</button>
          </div></td>
        </tr>)}</tbody>
      </table></div>)}
      <SellerPager page={page} result={result} />
    </section>}
    {dialog?.kind === 'category' && <CategoryForm scope={scope} token={token} row={dialog.row} close={() => setDialog(null)} saved={refresh} />}
    {dialog?.kind === 'product' && <ProductForm creationKey={`${actorId}:${scope}`} scope={scope} token={token} row={dialog.row} store={store} categories={rows}
      close={() => setDialog(null)} saved={(product, created) => {
        refresh(created ? 'Product saved. You can manage its images now.' : 'Product updated.');
        if (created) setDialog({ kind: 'media', row: product });
      }} />}
    {dialog?.kind.startsWith('delete-') && <DeleteRecord key={dialog.kind} scope={scope} token={token}
      category={dialog.kind === 'delete-category'} row={dialog.row} close={() => setDialog(null)} saved={refresh} />}
    {dialog?.kind === 'media' && <Gallery token={token} path={`${sellerProduct(scope, dialog.row.id)}/media`}
      name={dialog.row.name} illustrated={Boolean(defaultProductPhoto(dialog.row))} close={() => setDialog(null)} />}
  </>;
}

function CategoryForm({ scope, token, row, close, saved }) {
  const action = useSellerAction();
  return <Modal title={row ? 'Edit product category' : 'Add product category'} onClose={() => !action.pending && close()}>
    <form onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const body = { name: values.get('name') };
      const slug = values.get('slug');
      if (slug && slug !== row?.slug) body.slug = slug;
      action.run(async () => {
        await apiRequest(`${scope}/categories${row ? '/' + row.id : ''}`, { token, method: row ? 'PATCH' : 'POST', body });
        saved(row ? 'Category updated.' : 'Category created.');
      });
    }}>
      <fieldset disabled={action.pending}>
        <Field label="Name"><input dir="auto" name="name" required defaultValue={row?.name} /></Field>
        <Field label="Address name"><input name="slug" maxLength={140} pattern="[a-z0-9]+(-[a-z0-9]+)*" defaultValue={row?.slug} /></Field>
        <p>{row ? 'Used in links. Leave it unchanged to keep existing links working.' : 'Used in links. Leave it blank to create one from the name.'}</p>
        <button className="button">Save category</button>
      </fieldset>
      <ActionError error={action.error} />
    </form>
  </Modal>;
}

function ProductForm({ scope, token, row, store, categories, close, saved, creationKey }) {
  const action = useSellerAction();
  const [uncertainSku, setUncertainSku] = useState(() => row ? '' : pendingCreations.get(creationKey)?.sku || '');
  const reconciliation = useRef(null);
  useEffect(() => () => reconciliation.current?.abort(), []);
  const [message, setMessage] = useState('');
  const mismatch = row && row.currency !== store.currency;
  return <Modal title={row ? 'Edit product' : 'Add product'} onClose={() => !action.pending && close()}>
    <form onSubmit={event => {
      event.preventDefault();
      if (uncertainSku) return;
      const values = new FormData(event.currentTarget);
      action.run(async () => {
        const body = { name: values.get('name'), sku: values.get('sku'), description: values.get('description') || null,
          categoryId: values.get('categoryId') || null, active: values.has('active') };
        const price = values.get('price');
        if (!mismatch && (!row || price !== row.price)) {
          if (!validPrice(price)) throw new Error('Enter a valid decimal price.');
          body.price = price;
        }
        if (!row) {
          const quantity = values.get('initialQuantity') || '0';
          if (!/^\d{1,10}$/.test(quantity) || Number(quantity) > 4294967295) throw new Error('Enter a valid initial quantity.');
          body.initialQuantity = Number(quantity);
          body.currency = store.currency;
        }
        const sku = body.sku.toUpperCase();
        if (!row) {
          const unresolved = pendingCreations.get(creationKey);
          if (unresolved) {
            setUncertainSku(unresolved.sku);
            return;
          }
          pendingCreations.set(creationKey, { sku, pending: true });
        }
        try {
          const { product } = await apiRequest(row ? sellerProduct(scope, row.id) : `${scope}/products`,
            { token, method: row ? 'PATCH' : 'POST', body, signal: AbortSignal.timeout(15000) });
          if (!row) pendingCreations.delete(creationKey);
          saved(product, !row);
        } catch (error) {
          if (!row) {
            if (!error.status || error.status >= 500) {
              pendingCreations.set(creationKey, { sku, pending: false });
              setUncertainSku(sku);
            }
            else pendingCreations.delete(creationKey);
          }
          throw error;
        }
      });
    }}>
      <fieldset disabled={action.pending || Boolean(uncertainSku)} className="seller-form-grid">
        <Field label="Name"><input name="name" required dir="auto" defaultValue={row?.name} /></Field>
        <Field label="SKU"><input name="sku" pattern={'[A-Za-z0-9_\\-]{1,80}'} required defaultValue={row?.sku} /></Field>
        <Field label="Description"><textarea name="description" dir="auto" defaultValue={row?.description ?? ''} /></Field>
        <Field label="Category"><select name="categoryId" defaultValue={row?.categoryId ?? ''}><option value="">Uncategorized</option>{categories.map(category => <option value={category.id} key={category.id}>{category.name}</option>)}</select></Field>
        <Field label={`Price (${row?.currency ?? store.currency})`}><input name="price" inputMode="decimal" required disabled={Boolean(mismatch)} defaultValue={row?.price} /></Field>
        {!row && <Field label="Initial stock"><input name="initialQuantity" inputMode="numeric" defaultValue="0" required /></Field>}
        <Field label="Active"><input name="active" type="checkbox" defaultChecked={row?.active ?? false} /></Field>
        <button className="button">Save product</button>
      </fieldset>
      {mismatch && <p>The stored currency differs from this store’s current currency. You can edit other product fields.</p>}
      <ActionError error={action.error} />
      {uncertainSku && <div>
        <p>Check the store for SKU {uncertainSku} before submitting again.</p>
        <button type="button" disabled={action.pending} onClick={() => action.run(async () => {
          if (pendingCreations.get(creationKey)?.pending) throw new Error('The original request is still in progress. Check again after it finishes.');
          const controller = new AbortController();
          reconciliation.current = controller;
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
          let cursor;
          do {
            const result = await apiRequest(withQuery(`${scope}/products`, { limit: '100', cursor }), { token, signal });
            if (signal.aborted) return;
            const match = result.products.find(product => product.sku === uncertainSku);
            if (match) {
              pendingCreations.delete(creationKey);
              saved(match, true);
              return;
            }
            cursor = result.nextCursor;
          } while (cursor);
          pendingCreations.delete(creationKey);
          setMessage('No product with that SKU was found. Review the form before attempting creation again.');
          setUncertainSku('');
        })}>Check saved products</button>
      </div>}
      {message && <p role="status">{message}</p>}
    </form>
  </Modal>;
}

function DeleteRecord({ scope, token, category, row, close, saved }) {
  const action = useSellerAction();
  const path = category ? `${scope}/categories/${row.id}` : sellerProduct(scope, row.id);
  return <Modal title={`Delete ${category ? 'category' : 'product'}?`} size="narrow" onClose={() => !action.pending && close()}>
    <p dir="auto"><strong>{row.name}</strong> will be removed from this store.</p>
    {action.error?.status === 409 ? <p role="alert" className="alert">{category
      ? 'A product still uses this category. Remove the assignment from all products, including inactive products, before deleting.'
      : 'This product has stock, reservations, stock history, or protected references. Review its inventory and deactivate it if you need to hide it.'}</p>
      : <ActionError error={action.error} />}
    <div className="seller-form-actions"><button disabled={action.pending} onClick={close}>Cancel</button>
    <button className="button danger" disabled={action.pending} onClick={() => action.run(async () => {
      await apiRequest(path, { token, method: 'DELETE' });
      saved(category ? 'Category deleted.' : 'Product deleted.', category);
    })}>Delete</button></div>
  </Modal>;
}

function Gallery({ path, token, name, illustrated, close }) {
  const [revision, setRevision] = useState(0);
  const [draft, setDraft] = useState(null);
  const result = useProductRequest(path, token, revision);
  const action = useSellerAction();
  const images = result.data?.images ?? [];
  const order = draft ?? images.map(image => image.id);
  function reload() {
    setDraft(null);
    setRevision(value => value + 1);
  }
  function mutate(url, options) {
    action.run(async () => {
      try { await apiRequest(url, { token, ...options }); }
      catch (error) {
        if (!error.status || [400, 404, 409].includes(error.status) || error.status >= 500) reload();
        throw error;
      }
      reload();
    });
  }
  function upload(file, id) {
    if (!file) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size > 5242880 || !file.size) {
      action.run(() => { throw new Error('Choose a JPEG, PNG, or WebP image up to 5 MiB.'); });
      return;
    }
    mutate(id ? `${path}/${id}` : path, { method: id ? 'PUT' : 'POST', file });
  }
  function move(index, offset) {
    const updated = [...order];
    [updated[index], updated[index + offset]] = [updated[index + offset], updated[index]];
    setDraft(updated);
  }
  return <Modal title={`Images of ${name}`} size="wide" onClose={() => !action.pending && close()}>
    <RequestStatus result={result} onRetry={reload} />
    <ActionError error={action.error} />
    {result.data && <fieldset disabled={action.pending}>
      <p>{images.length} of 5 images. JPEG, PNG or WebP, up to 5 MiB each. The first one is shown in the shop.{!images.length && illustrated && ' Until you upload one, shoppers see an illustrative photo.'}</p>
      <div className="product-media-grid">
        {order.map((id, index) => {
          const image = images.find(item => item.id === id);
          return <div key={id}>
            <SellerProductImage path={`${path}/${id}`} token={token} revision={revision} alt={`${name}, image ${index + 1}`} />
            <p>{id === result.data.primaryImageId ? 'Main image, ' : ''}{Math.max(1, Math.round(image.byteLength / 1024)).toLocaleString()} KB</p>
            <div className="media-actions"><button aria-label={`Move image ${index + 1} up`} disabled={index === 0} onClick={() => move(index, -1)}>Move up</button>
            <button aria-label={`Move image ${index + 1} down`} disabled={index === order.length - 1} onClick={() => move(index, 1)}>Move down</button></div>
            <Field label={`Replace image ${index + 1}`}><input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {
              upload(event.target.files[0], id); event.target.value = '';
            }} /></Field>
            <button className="admin-link-danger" onClick={() => window.confirm('Delete this image?') && mutate(`${path}/${id}`, { method: 'DELETE' })}>Delete image</button>
          </div>;
        })}
      </div>
      {images.length < 5 && <Field label="Upload an image"><input type="file" accept="image/jpeg,image/png,image/webp" onChange={event => {
        upload(event.target.files[0]); event.target.value = '';
      }} /></Field>}
      <button className="button" disabled={!draft} onClick={() => mutate(`${path}/order`, { method: 'PATCH', body: { imageIds: order } })}>Save image order</button>
    </fieldset>}
  </Modal>;
}
