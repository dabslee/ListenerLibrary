// Login. Once the session has a user,
// whether from this form or an existing login, go to ?next= (or home).

import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { ApiError } from '../api/client';
import { useAuth, useOfflineGuest } from '../auth/AuthContext';
import { BrandMark } from '../components/shell/Brand';
import { resolveNext, type NextTarget } from '../lib/nextUrl';

/** Leave the SPA for a Django-served ?next= (a download, an accounts page). */
function ServerRedirect({ href }: { href: string }) {
  useEffect(() => {
    window.location.replace(href);
  }, [href]);
  return null;
}

function AfterLogin({ target }: { target: NextTarget }) {
  return target.kind === 'server' ? <ServerRedirect href={target.href} /> : <Navigate to={target.path} replace />;
}

export default function LoginPage() {
  const { user, ended, login } = useAuth();
  const offlineGuest = useOfflineGuest();
  const [params] = useSearchParams();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  if (user === undefined) return null; // session probe in flight
  if (user) return <AfterLogin target={resolveNext(params.get('next'), window.location.origin)} />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setErrors([]);
    try {
      await login(username, password);
      // AuthContext now has the user; the redirect above takes over.
    } catch (err) {
      setErrors(
        err instanceof ApiError
          ? err.allMessages
          : ['Could not reach the server. Check your connection and try again.'],
      );
      setSubmitting(false);
    }
  };

  return (
    <div className="auth">
      <div className="brand">
        <BrandMark />
        ListenerLibrary
      </div>
      <div className="panel">
        <h1 className="h4 fw-bold mb-3">Log in</h1>
        {ended === 'expired' && !offlineGuest && !errors.length && (
          <div className="alert alert-warning" role="status">Your session ended. Log in to continue.</div>
        )}
        {offlineGuest && (
          <div className="alert alert-warning">
            The server can't be reached right now, so logging in may not work. Tracks saved on this device are still available in{' '}
            <Link to="/downloads/">Downloads</Link>.
          </div>
        )}
        <form onSubmit={onSubmit}>
          {errors.length > 0 && (
            <div className="alert alert-danger" role="alert">
              {errors.map((m) => (
                <p key={m} className="mb-0">
                  {m}
                </p>
              ))}
            </div>
          )}

          <div className="mb-3">
            <label htmlFor="id_username" className="form-label">
              Username
            </label>
            <input
              type="text"
              id="id_username"
              className="form-control"
              autoComplete="username"
              autoCapitalize="none"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
              autoFocus
            />
          </div>

          <div className="mb-3">
            <label htmlFor="id_password" className="form-label">
              Password
            </label>
            <input
              type="password"
              id="id_password"
              className="form-control"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </div>

          <div className="d-grid">
            <button type="submit" className="btn btn-primary btn-lg fs-6" disabled={submitting}>
              {submitting ? 'Logging in…' : 'Log in'}
            </button>
          </div>
        </form>
        <p className="mt-3 mb-0 text-center">
          <a href="/accounts/password_reset/">Forgot your password?</a>
        </p>
      </div>
      <p className="text-center text-muted">
        Don't have an account? <Link to="/register/">Register</Link>
      </p>
    </div>
  );
}
