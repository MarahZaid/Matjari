import { useEffect, useState } from 'react';
import { useAuth } from '../auth/context.js';
import { shoppingApi } from '../services/shopping.js';
import {
  accountError, addressFields, loadAccountSection, saveAddress, savePhone
} from './account.js';

export default function ApiAccount() {
  const { token } = useAuth();
  if (!token) return <p role="alert">Please sign in to view your account.</p>;
  return (
    <div className="api-account-page" key={token}>
      <AccountSection section="profile" token={token} />
      <AccountSection section="addresses" token={token} />
    </div>
  );
}

function AccountSection({ section, token }) {
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState(null);
  const [message, setMessage] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    loadAccountSection(token, section, controller.signal, setResult);
    return () => controller.abort();
  }, [section, token, revision]);

  function refresh(notice) {
    setMessage(notice);
    setResult(null);
    setRevision(value => value + 1);
  }

  return (
    <section className="customer-card auth-card">
      <h2>{section === 'profile' ? 'My profile' : 'My addresses'}</h2>
      {message && <p role="status">{message}</p>}
      {!result ? <p role="status">Loading {section}...</p> : result.error ? (
        <>
          <p className="customer-error" role="alert">{result.error}</p>
          <button className="button secondary" onClick={() => refresh('')}>Retry</button>
        </>
      ) : section === 'profile' ? (
        <Profile token={token} profile={result.data} />
      ) : (
        <AddressBook token={token} addresses={result.data} refresh={refresh} />
      )}
    </section>
  );
}

export function Profile({ token, profile }) {
  const [phone, setPhone] = useState(profile.phone ?? '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function submit(event) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError('');
    setMessage('');
    try {
      const saved = await savePhone(token, phone);
      setPhone(saved.phone ?? '');
      setMessage('Phone saved.');
    } catch (err) {
      setError(accountError(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <p><strong>Name:</strong> {profile.fullName}</p>
      <p><strong>Email:</strong> {profile.email}</p>
      <form onSubmit={submit}>
        <label htmlFor="customer-phone">Phone number</label>
        <input id="customer-phone" type="tel" autoComplete="tel" value={phone}
          maxLength={30} disabled={saving} onChange={event => {
            setPhone(event.target.value);
            setMessage('');
            setError('');
          }} />
        <button className="button" disabled={saving}>{saving ? 'Saving...' : 'Save phone'}</button>
        {message && <p role="status">{message}</p>}
        {error && <p className="customer-error" role="alert">{error}</p>}
      </form>
    </>
  );
}

export function AddressBook({ token, addresses, refresh }) {
  const [editing, setEditing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function change(action, message) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      // Re-read the server's default selection, including promotion after a 204.
      refresh(message);
    } catch (err) {
      setError(accountError(err));
      setBusy(false);
    }
  }

  function remove(address) {
    const warning = address.isDefault && addresses.length > 1
      ? ' The oldest remaining address will become the default.' : '';
    if (window.confirm('Delete "' + (address.label || address.line1) + '"?' + warning)) {
      change(() => shoppingApi.deleteAddress(token, address.id), 'Address deleted.');
    }
  }

  function submit(event) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    change(() => saveAddress(token, editing, fields), editing ? 'Address updated.' : 'Address added.');
  }

  return (
    <>
      {!addresses.length && <p>No addresses added yet. Your first address will be the default.</p>}
      {addresses.map(address => (
        <div key={address.id} className="customer-card">
          <h3>{address.label || 'Address'}{address.isDefault && ' (Default)'}</h3>
          <p>{address.recipientName}</p>
          <p>{address.line1}</p>
          {address.line2 && <p>{address.line2}</p>}
          <p>{address.city}, {address.country} {address.postalCode}</p>
          <button className="button secondary" disabled={busy || !!editing}
            onClick={() => { setEditing(address); setError(''); }}>Edit</button>
          {!address.isDefault && (
            <button className="button secondary" disabled={busy || !!editing}
              onClick={() => change(() => shoppingApi.setDefaultAddress(token, address.id), 'Default address updated.')}>
              Set as default
            </button>
          )}
          <button className="button secondary admin-link-danger" disabled={busy || !!editing}
            onClick={() => remove(address)}>Delete</button>
        </div>
      ))}
      <form key={editing?.id ?? 'new'} onSubmit={submit}>
        <h3>{editing ? 'Edit address' : 'Add a new address'}</h3>
        <div className="address-fields">
        {addressFields.map(([name, label, maxLength, required]) => (
          <label key={name}>
            {label}{!required && ' (optional)'}
            <input name={name} defaultValue={editing?.[name] ?? ''} required={required}
              maxLength={maxLength} disabled={busy} />
          </label>
        ))}
        </div>
        <button className="button" disabled={busy}>
          {busy ? 'Saving...' : editing ? 'Save changes' : 'Add address'}
        </button>
        {editing && (
          <button className="button secondary" type="button" disabled={busy}
            onClick={() => { setEditing(null); setError(''); }}>Cancel</button>
        )}
        {error && <p className="customer-error" role="alert">{error}</p>}
      </form>
    </>
  );
}
