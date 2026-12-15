// Sign up (port of registration/register.html, which rendered Django's
// UserCreationForm). Registering logs the user in; the redirect below then
// goes home, as the old view did.

import { useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router';
import { ApiError } from '../api/client';
import { useAuth } from '../auth/AuthContext';
import FieldErrors from '../components/FieldErrors';

type FieldName = 'username' | 'password1' | 'password2';

interface FieldDef {
  name: FieldName;
  label: string;
  type: 'text' | 'password';
  autoComplete: string;
  /** UserCreationForm's help text (password1's is the validator list). */
  help: string[];
}

const FIELDS: FieldDef[] = [
  {
    name: 'username',
    label: 'Username',
    type: 'text',
    autoComplete: 'username',
    help: ['Required. 150 characters or fewer. Letters, digits and @/./+/-/_ only.'],
  },
  {
    name: 'password1',
    label: 'Password',
    type: 'password',
    autoComplete: 'new-password',
    help: [
      'Your password can’t be too similar to your other personal information.',
      'Your password must contain at least 8 characters.',
      'Your password can’t be a commonly used password.',
      'Your password can’t be entirely numeric.',
    ],
  },
  {
    name: 'password2',
    label: 'Password confirmation',
    type: 'password',
    autoComplete: 'new-password',
    help: ['Enter the same password as before, for verification.'],
  },
];

const FIELD_NAMES = new Set<string>(FIELDS.map((f) => f.name));

export default function RegisterPage() {
  const { user, register } = useAuth();
  const [values, setValues] = useState<Record<FieldName, string>>({ username: '', password1: '', password2: '' });
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  // Errors not tied to a field, e.g. "registration is closed" from the storage cap
  // (the old template never rendered these).
  const [formErrors, setFormErrors] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  if (user === undefined) return null; // session probe in flight
  if (user) return <Navigate to="/" replace />;

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    setFieldErrors({});
    setFormErrors([]);
    try {
      await register(values.username, values.password1, values.password2);
    } catch (err) {
      if (err instanceof ApiError) {
        const byField: Record<string, string[]> = {};
        const general: string[] = [];
        for (const [field, msgs] of Object.entries(err.errors)) {
          if (FIELD_NAMES.has(field)) byField[field] = msgs;
          else general.push(...msgs);
        }
        if (!general.length && !Object.keys(byField).length) general.push(err.message);
        setFieldErrors(byField);
        setFormErrors(general);
      } else {
        setFormErrors(['Could not reach the server. Check your connection and try again.']);
      }
      setSubmitting(false);
    }
  };

  return (
    <div className="row justify-content-center">
      <div className="col-md-6">
        <div className="card mt-4">
          <div className="card-body">
            <h2 className="card-title text-center mb-4">Sign Up</h2>
            <form onSubmit={onSubmit}>
              {formErrors.length > 0 && (
                <div className="alert alert-danger">
                  {formErrors.map((m) => (
                    <p key={m} className="mb-0">
                      {m}
                    </p>
                  ))}
                </div>
              )}

              {FIELDS.map((f) => {
                const errs = fieldErrors[f.name] ?? [];
                const id = `id_${f.name}`;
                return (
                  <div className="mb-3" key={f.name}>
                    <label htmlFor={id} className="form-label">
                      {f.label}
                    </label>
                    <input
                      type={f.type}
                      id={id}
                      className={`form-control${errs.length ? ' is-invalid' : ''}`}
                      autoComplete={f.autoComplete}
                      autoCapitalize={f.type === 'text' ? 'none' : undefined}
                      value={values[f.name]}
                      onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                      required
                      autoFocus={f.name === 'username'}
                    />
                    <div className="form-text text-muted">
                      {f.help.length > 1 ? (
                        <ul className="mb-0">
                          {f.help.map((h) => (
                            <li key={h}>{h}</li>
                          ))}
                        </ul>
                      ) : (
                        f.help[0]
                      )}
                    </div>
                    <FieldErrors messages={errs} />
                  </div>
                );
              })}

              <div className="d-grid">
                <button type="submit" className="btn btn-primary" disabled={submitting}>
                  {submitting ? 'Signing up...' : 'Sign Up'}
                </button>
              </div>
            </form>
            <div className="mt-3 small text-center">
              Already have an account? <Link to="/login/">Log in</Link>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
