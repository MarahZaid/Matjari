import { useEffect, useState } from 'react';
import { useAuth } from '../auth/context';
import { api } from '../services/api';
import './customer.css';

export default function ApiAccount() {
  const { token, signOut } = useAuth();
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
const [phone, setPhone] = useState('');
const [saving, setSaving] = useState(false);
const [saveMessage, setSaveMessage] = useState('');
const [saveError, setSaveError] = useState('');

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

  return (
    <div className="container page customer-page">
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
    </div>
  );
}
