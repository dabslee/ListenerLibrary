// Profile (port of registration/profile.html): welcome and theme, plus this
// device's name for playback handoff and the user's storage usage.

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { getProfile } from '../api/endpoints';
import type { ProfileInfo } from '../api/types';
import { useAuth } from '../auth/AuthContext';
import { useToast } from '../components/Toasts';
import { formatBytes } from '../lib/format';
import { parseTheme, THEMES, useTheme } from '../lib/theme';
import { usePlayer } from '../player/context';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function ThemeSection() {
  const [theme, setTheme] = useTheme();
  return (
    <div className="mt-4">
      <h4>Site Theme</h4>
      <div className="mb-3">
        <label htmlFor="profile-theme-select" className="form-label">
          Choose a color theme:
        </label>
        <select
          id="profile-theme-select"
          className="form-select"
          style={{ maxWidth: 200 }}
          value={theme}
          onChange={(e) => setTheme(parseTheme(e.target.value))}
        >
          {THEMES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
    </div>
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
    <div className="mt-4">
      <h4>This Device</h4>
      <form onSubmit={onSubmit} className="mb-3">
        <label htmlFor="device-name" className="form-label">
          Device name:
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
    </div>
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
          {formatBytes(usage)} / {formatBytes(limit)} ({percentage.toFixed(1)}%) used.
        </p>
        <div
          className="progress mb-3"
          style={{ maxWidth: 400 }}
          role="progressbar"
          aria-label="Storage used"
          aria-valuenow={Math.round(percentage)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className={`progress-bar${high ? ' bg-danger' : ''}`}
            style={{ width: `${Math.min(100, Math.max(0, percentage))}%` }}
          ></div>
        </div>
        <p className="mb-0">
          <Link to="/">{plural(profile.track_count, 'track')}</Link>
          {' · '}
          <Link to="/playlists/">{plural(profile.playlist_count, 'playlist')}</Link>
        </p>
      </>
    );
  }

  return (
    <div className="mt-4">
      <h4>Storage</h4>
      {body}
    </div>
  );
}

export default function ProfilePage() {
  const { user } = useAuth();
  return (
    <>
      <h2 className="mb-4">Profile</h2>
      <p className="lead">Welcome, {user?.username}!</p>
      <hr />
      <ThemeSection />
      <DeviceSection />
      <StorageSection />
    </>
  );
}
