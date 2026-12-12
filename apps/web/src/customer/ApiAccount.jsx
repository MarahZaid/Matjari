import { useEffect, useState } from 'react';
import { useAuth } from '../auth/context';
import { api } from '../services/api';
import './customer.css';

export default function ApiAccount() {
  const { token, signOut } = useAuth();
  const [customer, setCustomer] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;

    api.customerProfile(token)
      .then(result => {
        if (active) {
          setCustomer(result.customer);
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

  return (
    <div className="container page customer-page">
      <h1>Your account</h1>

      {loading && <p role="status">Loading your profile...</p>}
      {error && <p role="alert">{error}</p>}

      {!loading && !error && customer && (
        <section className="customer-card auth-card">
          <p><strong>Name:</strong> {customer.fullName}</p>
          <p><strong>Email:</strong> {customer.email}</p>
          <p><strong>Phone:</strong> {customer.phone || 'Not provided'}</p>
          <button className="button secondary" onClick={signOut}>
            Sign out
          </button>
        </section>
      )}
    </div>
  );
}
