import { useEffect, useState } from 'react';
import { useAuth } from '../auth/context';
import { api } from '../services/api';
import './customer.css';

export default function ApiAccount() {
  const { token, signOut } = useAuth();
  // Keep account data, drafts and pending request results scoped to this session.
  return <AccountSession key={token} token={token} signOut={signOut} />;
}

function AccountSession({ token, signOut }) {
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
const [phone, setPhone] = useState('');
const [saving, setSaving] = useState(false);
const [saveMessage, setSaveMessage] = useState('');
const [saveError, setSaveError] = useState('');
const [addresses, setAddresses] = useState([]);
const [addressesLoading, setAddressesLoading] = useState(true);
const [addressesError, setAddressesError] = useState('');
const [newAddress, setNewAddress] = useState({
  label: '',
  recipientName: '',
  line1: '',
  city: '',
  country: ''
});

const [addressSaving, setAddressSaving] = useState(false);
const [addressSaveError, setAddressSaveError] = useState('');
const [addressSaveMessage, setAddressSaveMessage] = useState('');
  const [editingAddressId, setEditingAddressId] = useState(null);
  const [editAddress, setEditAddress] = useState({});
  const [addressActionBusy, setAddressActionBusy] = useState(false);
  const [addressActionError, setAddressActionError] = useState('');


  useEffect(() => {
    let active = true;

    api.customerProfile(token)
      .then(result => {
        if (active) {
          setCustomer(result.customer);
setPhone(result.customer?.phone || '');
setLoading(false);
        }
      })
      .catch(err => {
        if (active) {
          setError(err.message);
          setLoading(false);
        }
      });

    return () => {
      active = false;
    };
  }, [token]);

useEffect(() => {
  let active = true;

  api.customerAddresses(token)
    .then(result => {
      if (active) {
        setAddresses(result.addresses);
        setAddressesLoading(false);
      }
    })
    .catch(err => {
      if (active) {
        setAddressesError(err.message);
        setAddressesLoading(false);
      }
    });

  return () => {
    active = false;
  };
}, [token]);


async function handleSavePhone(event) {
  event.preventDefault();
  if (saving) return;

  setSaving(true);
  setSaveMessage('');
  setSaveError('');

  try {
    const result = await api.updateCustomerPhone(
      token,
      phone.trim() || null
    );

    setCustomer(previous => ({
      ...previous,
      phone: result.phone
    }));
    setPhone(result.phone || '');
    setSaveMessage('Phone updated successfully.');
  } catch (err) {
    setSaveError(err.message);
  } finally {
    setSaving(false);
  }
}

async function handleAddAddress(event) {
  event.preventDefault();
  if (addressSaving) return;

  setAddressSaving(true);
  setAddressSaveError('');
  setAddressSaveMessage('');

  try {
    await api.createCustomerAddress(token, newAddress);

    const result = await api.customerAddresses(token);
    setAddresses(result.addresses);

    setNewAddress({
      label: '',
      recipientName: '',
      line1: '',
      city: '',
      country: ''
    });

    setAddressSaveMessage('Address added successfully.');
  } catch (err) {
    setAddressSaveError(err.message);
  } finally {
    setAddressSaving(false);
  }
}


  async function handleDeleteAddress(address) {
    if (addressActionBusy) return;

    const confirmed = window.confirm(
      `Delete "${address.label || 'Address'}"? This cannot be undone.`
    );
    if (!confirmed) return;

    setAddressActionBusy(true);
    setAddressActionError('');
    setAddressSaveMessage('');

    try {
      await api.deleteCustomerAddress(token, address.id);
      const result = await api.customerAddresses(token);
      setAddresses(result.addresses);
      setEditingAddressId(null);
      setAddressSaveMessage('Address deleted successfully.');
    } catch (err) {
      setAddressActionError(err.message);
    } finally {
      setAddressActionBusy(false);
    }
  }

  function startEditAddress(address) {
    setEditingAddressId(address.id);
    setEditAddress({
      label: address.label || '',
      recipientName: address.recipientName,
      line1: address.line1,
      city: address.city,
      country: address.country
    });
    setAddressActionError('');
  }

  async function handleUpdateAddress(event) {
    event.preventDefault();
    if (addressActionBusy || editingAddressId === null) return;

    setAddressActionBusy(true);
    setAddressActionError('');

    try {
      await api.updateCustomerAddress(token, editingAddressId, editAddress);
      const result = await api.customerAddresses(token);
      setAddresses(result.addresses);
      setEditingAddressId(null);
      setAddressSaveMessage('Address updated successfully.');
    } catch (err) {
      setAddressActionError(err.message);
    } finally {
      setAddressActionBusy(false);
    }
  }

  return (
    <div className="container page customer-page api-account-page">
      <h1>Your account</h1>

      {loading && <p role="status">Loading your profile...</p>}
      {error && <p role="alert">{error}</p>}

      {!loading && !error && customer && (
        <section className="customer-card auth-card">
          <p><strong>Name:</strong> {customer.fullName}</p>
          <p><strong>Email:</strong> {customer.email}</p>
<form onSubmit={handleSavePhone}>
  <label htmlFor="customer-phone">Phone number</label>

  <input
    id="customer-phone"
    type="tel"
    value={phone}
    onChange={event => {
      setPhone(event.target.value);
      setSaveMessage('');
      setSaveError('');
    }}
    maxLength={30}
    placeholder="Enter your phone number"
    disabled={saving}
  />

  <button className="button" type="submit" disabled={saving}>
    {saving ? 'Saving...' : 'Save phone'}
  </button>

  {saveMessage && <p role="status">{saveMessage}</p>}
  {saveError && <p role="alert">{saveError}</p>}
</form>
          <button className="button secondary" onClick={signOut}>
            Sign out
          </button>
        </section>
        )}



<section className="customer-card auth-card">
  <h2>My addresses</h2>

  <form id="new-address-form" onSubmit={handleAddAddress}>
    <h3>Add a new address</h3>

    {[
      ['label', 'Label (optional)', 60, false],
      ['recipientName', 'Recipient name', 160, true],
      ['line1', 'Street address', 255, true],
      ['city', 'City', 120, true],
      ['country', 'Country', 120, true]
    ].map(([field, label, maxLength, required]) => (
      <div key={field}>
        <label htmlFor={`address-${field}`}>{label}</label>
        <input
          id={`address-${field}`}
          type="text"
          value={newAddress[field]}
          onChange={event => {
            setNewAddress(previous => ({
              ...previous,
              [field]: event.target.value
            }));
            setAddressSaveError('');
            setAddressSaveMessage('');
          }}
          maxLength={maxLength}
          required={required}
          disabled={addressSaving}
        />
      </div>
    ))}

    <button className="button" type="submit" disabled={addressSaving}>
      {addressSaving ? 'Adding...' : 'Add address'}
    </button>

    {addressSaveMessage && (
      <p role="status">{addressSaveMessage}</p>
    )}

    {addressSaveError && (
      <p role="alert">{addressSaveError}</p>
    )}
  </form>


  {addressesLoading && (
    <p role="status">Loading addresses...</p>
    )}

  {addressesError && (
    <p role="alert">{addressesError}</p>
  )}

  {!addressesLoading && !addressesError && addresses.length === 0 && (
    <p>No addresses added yet.</p>
  )}

  {!addressesLoading && !addressesError && addresses.map(address => (
    <div key={address.id} className="customer-card">
      <h3>
        {address.label || 'Address'}
        {Boolean(address.isDefault) && ' (Default)'}
      </h3>

      <p><strong>Recipient:</strong> {address.recipientName}</p>
      <p>{address.line1}</p>
      {address.line2 && <p>{address.line2}</p>}
      <p>{address.city}, {address.country}</p>
      {address.postalCode && (
        <p><strong>Postal code:</strong> {address.postalCode}</p>
      )}

        {String(editingAddressId) === String(address.id) ? (
          <form onSubmit={handleUpdateAddress}>
            {[
              ['label', 'Label', 60, false],
              ['recipientName', 'Recipient name', 160, true],
              ['line1', 'Street address', 255, true],
              ['city', 'City', 120, true],
              ['country', 'Country', 120, true]
            ].map(([field, label, maxLength, required]) => (
              <div key={field}>
                <label htmlFor={`edit-${address.id}-${field}`}>
                  {label}
                </label>
                <input
                  id={`edit-${address.id}-${field}`}
                  type="text"
                  value={editAddress[field] ?? ''}
                  onChange={event => setEditAddress(previous => ({
                    ...previous,
                    [field]: event.target.value
                  }))}
                  maxLength={maxLength}
                  required={required}
                  disabled={addressActionBusy}
                />
              </div>
            ))}
            <button type="submit" className="button" disabled={addressActionBusy}>
              {addressActionBusy ? 'Saving...' : 'Save changes'}
            </button>
            <button
              type="button"
              className="button secondary"
              disabled={addressActionBusy}
              onClick={() => setEditingAddressId(null)}
            >
              Cancel
            </button>
            {addressActionError && (
              <p role="alert">{addressActionError}</p>
            )}
          </form>
        ) : (
          <>
          <button
            className="button secondary"
            type="button"
            onClick={() => startEditAddress(address)}
          >
            Edit
          </button>
          <button
            type="button"
            className="button secondary"
            disabled={addressActionBusy}
            onClick={() => handleDeleteAddress(address)}
          >
            Delete
          </button>
          </>
        )}
    </div>
  ))}
</section>
    </div>
  );
}
