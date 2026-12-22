// Settings: color theme, this device's name for playback handoff, and the
// user's storage usage.

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { getProfile } from '../api/endpoints';
import type { ProfileInfo } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { Meter } from '../components/PageParts';
import { useToast } from '../components/Toasts';
import { formatBytes } from '../lib/format';
import { THEMES, useTheme } from '../lib/theme';
import { usePlayer } from '../player/context';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ThemeSection() {
  const [theme, setTheme] = useTheme();
  return (
    <section className="panel" aria-labelledby="theme-heading">
      <h2 id="theme-heading">Theme</h2>
      <div className="theme-grid" role="radiogroup" aria-labelledby="theme-heading">
        {THEMES.map((t) => (
          <button key={t.value} type="button" role="radio" aria-checked={theme === t.value} className="theme-option" onClick={() => setTheme(t.value)}>
            {/* Each half is painted with its own theme's colors. */}
            <span className="theme-swatch" aria-hidden="true">
              {(t.value === 'system' ? ['light', 'dark'] : [t.value]).map((name) => (
                <span key={name} data-theme={name}></span>
              ))}
            </span>
            {t.label}
          </button>
        ))}
      </div>
    </section>
  );
}

function DeviceSection() {
  const { deviceName, setDeviceName } = usePlayer();
  const toast = useToast();
  // null until edited, so the field follows the player's name until then.
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? deviceName;
  const trimmed = value.trim();

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!trimmed) return;
    setDeviceName(trimmed);
    setDraft(null);
    toast('Device name saved.', 'success');
  };

  return (
    <section className="panel">
      <h2>This device</h2>
      <form onSubmit={onSubmit}>
        <label htmlFor="device-name" className="form-label">
          Device name
        </label>
        <div className="input-group" style={{ maxWidth: 400 }}>
          <input
            id="device-name"
            type="text"
            className="form-control"
            maxLength={100}
            value={value}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-primary" disabled={!trimmed || trimmed === deviceName}>
            Save
          </button>
        </div>
        <div className="form-text">
          Shown on your other devices when playback moves between them, e.g. "Playing on {trimmed || deviceName}".
          Each browser you use has its own name.
        </div>
      </form>
    </section>
  );
}

function StorageSection() {
  const [profile, setProfile] = useState<ProfileInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getProfile()
      .then((p) => {
        if (!cancelled) setProfile(p);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setError(err instanceof ApiError ? err.message : 'Storage usage is unavailable offline.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  let body: ReactNode;
  if (error) {
    body = <p className="text-muted fst-italic">{error}</p>;
  } else if (!profile) {
    body = (
      <div className="spinner-border spinner-border-sm text-secondary" role="status">
        <span className="visually-hidden">Loading...</span>
      </div>
    );
  } else {
    const { usage, limit, percentage } = profile.storage;
    const high = percentage > 75; // same warning threshold as the track list
    body = (
      <>
        <p className={`mb-2 ${high ? 'text-danger' : 'text-muted'}`}>
          {formatBytes(usage)} of {formatBytes(limit)} used ({percentage.toFixed(1)}%)
        </p>
        <Meter className={`mb-3${high ? ' meter-high' : ''}`} fraction={percentage / 100} label="Storage used" />
        <p className="mb-0">
          <Link to="/tracks/">{plural(profile.track_count, 'track')}</Link>
          {' · '}
          <Link to="/playlists/">{plural(profile.playlist_count, 'playlist')}</Link>
        </p>
      </>
    );
  }

  return (
    <section className="panel">
      <h2>Storage</h2>
      {body}
    </section>
  );
}

export default function ProfilePage() {
  const { user } = useAuth();
  return (
    <div className="page-narrow">
      <div className="page-head">
        <h1>Settings</h1>
        <span className="text-muted">Signed in as {user?.username}</span>
      </div>
      <ThemeSection />
      <DeviceSection />
      <StorageSection />
    </div>
  );
}
