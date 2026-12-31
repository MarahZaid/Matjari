import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Check, Plus } from 'lucide-react';
import { useAuth } from '../auth/context';
import { api, changeCover } from '../services/api';
import StoreCover from '../components/StoreCover';
import CoverField from './CoverField';
import { useCoverDraft } from './useCoverDraft.js';
import { coverError } from '../services/coverFile.js';
import { useSeller } from './context';
import { useStoreCategories } from '../services/useStoreCategories.js';
import StoreBrand from '../components/StoreBrand';
import { Badge, Empty, Field, Modal, PageHeading } from '../ui/kit';
export default function SellerStores() {
  const { stores,tenant,storeId,selectStore,tenantId,refreshStores,revision,loading,error:loadError } = useSeller(), {token} = useAuth();
  const [params,setParams] = useSearchParams(), [open,setOpen] = useState(false), [edit,setEdit] = useState(null), cover = useCoverDraft(), { file } = cover, [error,setError] = useState(''), [notice,setNotice] = useState(''), [pending,setPending] = useState(false), [createdStore,setCreatedStore] = useState(null);
  const { categories, error: categoryError } = useStoreCategories(), categoriesAvailable = categories.length > 0;
  function close() { setOpen(false);setEdit(null);cover.reset();setError('');setCreatedStore(null); if(params.has('add')) setParams({}); }
  async function create(e) {
    e.preventDefault();
    if (pending) return;
    setPending(true); setError('');
    try {
      let store = createdStore;
      if (!store) {
        const values = Object.fromEntries(new FormData(e.currentTarget));
        if (Object.hasOwn(values,'storeCategoryId')) values.storeCategoryId = values.storeCategoryId || null;
        const result = await api.createStore(token, tenantId, values);
        store = { id: String(result.store.id), tenantId };
        setCreatedStore(store);
        refreshStores();
      }
      if (file) {
        try { await changeCover(token, store.tenantId, store.id, file); }
        catch (e) { setError(`Store created successfully, but the cover could not be uploaded: ${coverError(e)} Retry the upload, choose another image, or finish without a cover.`); return; }
        refreshStores();
      }
      setNotice(file ? 'Store and cover created successfully.' : 'Store created successfully.');
      close();
    } catch (e) { setError(e.message); } finally { setPending(false); }
  }
  async function save(e) {
    e.preventDefault();
    if (pending) return;
    const values = Object.fromEntries(new FormData(e.currentTarget));
    if (Object.hasOwn(values,'storeCategoryId')) values.storeCategoryId = values.storeCategoryId || null;
    setPending(true); setError('');
    try {
      await api.updateStore(token, tenantId, edit.id, values);
      if (file || cover.removed) {
        try { await changeCover(token, tenantId, edit.id, file || null); }
        catch (e) { refreshStores(); setError(`Store details were saved, but the cover was not changed: ${coverError(e)}`); return; }
      }
      refreshStores();
      setNotice(file ? 'Store updated. Your new cover is live.' : cover.removed ? 'Store updated. Your cover was removed and the default one is shown.' : 'Store updated successfully.');
      close();
    } catch (e) { setError(e.message); } finally { setPending(false); }
  }
  const creating = open || params.has('add');
  return <><PageHeading title="Stores" description={`Every store of ${tenant.name}. The other pages show the current store.`}><button className="button" onClick={() => setOpen(true)}><Plus size={17} />Add store</button></PageHeading>{loadError && <p role="alert" className="seller-error">{loadError}</p>}{notice && <p role="status" className="seller-feedback">{notice}</p>}{loading && <div className="seller-store-grid" role="status"><span className="sr-only">Loading stores…</span>{[1,2,3].map(i => <div className="skeleton" style={{ height:300 }} key={i} />)}</div>}<div className="seller-store-grid">{stores.map(s => <article className={`seller-card seller-store ${s.id === storeId ? 'current' : ''}`} key={s.id} aria-current={s.id === storeId || undefined}><StoreCover key={`${s.id}-${revision}`} store={s} revision={revision} privateAccess className="seller-cover" /><div className="seller-store-body" style={{ paddingTop:0 }}>{s.id === storeId && <span className="current-mark"><Check size={16} aria-hidden="true" />Current store</span>}<StoreBrand store={s} heading="h2" /><Badge>{s.status}</Badge><p>{s.description || 'No description added yet.'}</p><div className="seller-store-meta"><span>{s.category || 'No category'}</span><strong>{s.currency}</strong></div><div className="seller-row-actions" style={{ width:'100%' }}><button className="button secondary" onClick={() => {setEdit(s);setError('');}} aria-label={`Manage ${s.name}`}>Manage store</button>{s.id === storeId ? <Link className="button" to="/seller/dashboard">Open overview</Link> : <button className="button tinted" aria-label={`Switch to store ${s.name}`} onClick={() => { selectStore(s.id); setNotice(`You are now working in ${s.name}.`); }}>Switch to store</button>}</div></div></article>)}</div>{!loading && !stores.length && !loadError && <section className="seller-card"><Empty title="No stores yet" text="Add your first store to start selling." /></section>}{creating && <Modal title="Create a store" onClose={pending ? () => {} : close}><form onSubmit={create}><fieldset className="create-store-fields" disabled={pending || Boolean(createdStore)}><Field label="Store name"><input name="name" required maxLength={180} /></Field><Field label="Store address"><input name="slug" required pattern="[a-z0-9]+(-[a-z0-9]+)*" placeholder="my-new-store" title="Lowercase letters, numbers and single hyphens" /></Field><Field label="Description"><textarea name="description" /></Field>{categoriesAvailable && <Field label="Store category"><select name="storeCategoryId" defaultValue={edit?.categoryId || ''}><option value="">No category</option>{categories.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}</select></Field>}{categoryError && <p role="alert" className="seller-error">Could not load store categories: {categoryError}</p>}<Field label="Currency"><select name="currency">{['USD','EUR','ILS'].map(c=><option key={c}>{c}</option>)}</select></Field></fieldset><CoverField cover={cover} disabled={pending} />{createdStore && <p role="status" className="cover-help">Your store has been created. You can retry the image upload or finish without it.</p>}{error && <p role="alert" className="seller-error">{error}</p>}<div className="seller-form-actions"><button type="button" disabled={pending} onClick={() => { if (createdStore) setNotice('Store created. You can add a cover later from Manage store.'); close(); }}>{createdStore ? 'Finish without cover' : 'Cancel'}</button><button className="button" disabled={pending}>{pending ? (createdStore ? 'Uploading…' : 'Creating…') : createdStore ? (file ? 'Retry upload' : 'Finish') : 'Create store'}</button></div></form></Modal>}{edit && <Modal title={`Manage ${edit.name}`} onClose={pending ? () => {} : close}><form onSubmit={save}><Field label="Store name"><input name="name" defaultValue={edit.name} required maxLength={180} /></Field><Field label="Store address"><input name="slug" defaultValue={edit.slug} required pattern="[a-z0-9]+(-[a-z0-9]+)*" /></Field><Field label="Description"><textarea name="description" defaultValue={edit.description} /></Field>{categoriesAvailable && <Field label="Store category"><select name="storeCategoryId" defaultValue={edit?.categoryId || ''}><option value="">No category</option>{categories.map(c => <option value={c.id} key={c.id}>{c.name}</option>)}</select></Field>}{categoryError && <p role="alert" className="seller-error">Could not load store categories: {categoryError}</p>}<Field label="Currency"><input name="currency" defaultValue={edit.currency} required pattern="[A-Z]{3}" maxLength={3} /></Field><CoverField cover={cover} store={stores.find(s => s.id === edit.id) || edit} revision={revision} disabled={pending} />{error && <p role="alert" className="seller-error">{error}</p>}<div className="seller-form-actions"><button type="button" disabled={pending} onClick={close}>Cancel</button><button className="button" disabled={pending}>{pending ? 'Saving…' : 'Save changes'}</button></div></form></Modal>}</>;
}
