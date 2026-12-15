// Login (port of registration/login.html). Once the session has a user,
// whether from this form or an existing login, go to ?next= (or home).

import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useSearchParams } from 'react-router';
import { ApiError } from '../api/client';
import { useAuth, useOfflineGuest } from '../auth/AuthContext';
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
  const { user, login } = useAuth();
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
    <div className="row justify-content-center">
      <div className="col-md-6 text-center">
        <h1>Welcome to the ListenerLibrary!</h1>
        <p>
          ListenerLibrary is a mobile-friendly website you can use to play and manage your uploaded MP3 songs and
          podcasts.
        </p>
        <div className="card mt-4">
          <div className="card-body">
            <h2 className="card-title text-center mb-4">Log In</h2>
            {offlineGuest && (
              <div className="alert alert-warning small">
                The server can't be reached right now, so logging in may not work. Tracks saved on this device are still available in{' '}
                <Link to="/downloads/">Downloads</Link>.
              </div>
            )}
            <form onSubmit={onSubmit}>
              {errors.length > 0 && (
                <div className="alert alert-danger">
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
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'Logging in...' : 'Login'}
                </button>
              </div>
            </form>
            <div className="mt-3 small">
              <a href="/accounts/password_reset/">Forgot your password?</a>
              <span className="text-muted mx-2">|</span>
              Don't have an account? <Link to="/register/">Register</Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
