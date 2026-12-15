// Offline library: tracks saved on this device, plus downloads in flight
// (in this tab or another) with live progress. Port of downloads.html and
// offline.js's renderDownloadsPage. Works offline: the list comes from
// IndexedDB and the service worker serves the saved audio.

import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router';
import type { OfflineTrack } from '../offline/db';
import { useOfflineSnapshot, useOfflineTrack } from '../offline';
import type { DownloadTrack, ProgressEntry } from '../offline/store';
import { formatTime } from '../lib/format';
import { isRowActivationKey } from '../lib/rowKeys';
import { usePlayerActions, type PlayableTrack } from '../player/context';

/** Sizes as the old Downloads page showed them: "12.3 MB", "1.25 GB". */
function formatStoredBytes(bytes: number | undefined): string {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function TrackIcon({ track }: { track: Pick<DownloadTrack, 'icon_url'> }) {
  const [broken, setBroken] = useState(false);
  const box = { width: 50, height: 50, borderRadius: 5 };
  if (track.icon_url && !broken) {
    return (
      <img src={track.icon_url} alt="" className="me-3 flex-shrink-0" style={{ ...box, objectFit: 'cover' }} onError={() => setBroken(true)} />
    );
  }
  return (
    <div className="bg-secondary me-3 d-flex align-items-center justify-content-center flex-shrink-0" style={box}>
      <i className="fas fa-music text-white"></i>
    </div>
  );
}

function DownloadingItem({ id, entry }: { id: number; entry: ProgressEntry }) {
  const pct = entry.fraction == null ? null : Math.round(entry.fraction * 100);
  return (
    <div className="list-group-item">
      <div className="d-flex align-items-center">
        <TrackIcon track={entry.track} />
        <div className="flex-grow-1">
          <h6 className="mb-1">{entry.track.name || `Track ${id}`}</h6>
          <small className="text-muted">Downloading… {pct == null ? '…' : `${pct}%`}</small>
          <div className="progress mt-1" style={{ height: 5 }}>
            <div
              className={`progress-bar${pct == null ? ' progress-bar-striped progress-bar-animated' : ''}`}
              role="progressbar"
              style={{ width: `${pct == null ? 100 : pct}%` }}
              aria-valuenow={pct ?? undefined}
              aria-valuemin={0}
              aria-valuemax={100}
            ></div>
          </div>
        </div>
      </div>
    </div>
  );
}

function toPlayable(track: OfflineTrack): PlayableTrack {
  return {
    id: track.id,
    name: track.name,
    artist: track.artist || null,
    type: track.type,
    duration: track.duration,
    icon_url: track.icon_url || null,
    stream_url: track.stream_url,
  };
}

// Memoized, and only uses the stable player actions: download progress
// re-renders the page often, and the saved rows needn't follow.
const SavedItem = memo(function SavedItem({ track }: { track: OfflineTrack }) {
  const { playTrack } = usePlayerActions();
  const playable = useMemo(() => toPlayable(track), [track]);
  const { remove } = useOfflineTrack(playable);
  // Podcasts resume from the player's best-known position (no `position`
  // passed), like the old page's playTrack(..., 0, ...) did.
  const play = () => playTrack(playable);

  return (
    <div className="list-group-item d-flex justify-content-between align-items-center">
      <div
        className="d-flex align-items-center flex-grow-1"
        style={{ cursor: 'pointer', minWidth: 0 }}
        role="button"
        tabIndex={0}
        onClick={play}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && isRowActivationKey(e)) {
            e.preventDefault();
            play();
          }
        }}
      >
        <TrackIcon track={track} />
        <div style={{ minWidth: 0 }}>
          <h6 className="mb-1">
            {track.name}
            {track.type === 'podcast' && <i className="fas fa-book ms-1 text-secondary"></i>}
          </h6>
          {track.artist && <small className="text-muted">By {track.artist}</small>}
          <div>
            <small className="text-muted">
              {formatTime(track.duration)} • {formatStoredBytes(track.size)}
            </small>
          </div>
        </div>
      </div>
      <button type="button" className="btn btn-sm btn-outline-primary ms-2" title="Play" aria-label={`Play ${track.name}`} onClick={play}>
        <i className="fas fa-play"></i>
      </button>
      <button
        type="button"
        className="btn btn-sm btn-outline-danger ms-2"
        title="Remove download"
        aria-label={`Remove download of ${track.name}`}
        onClick={() => void remove()}
      >
        <i className="fas fa-trash"></i>
      </button>
    </div>
  );
});

export default function DownloadsPage() {
  const snap = useOfflineSnapshot();

  const saved = useMemo(() => [...snap.tracks].sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0)), [snap.tracks]);
  // In-flight downloads that aren't saved yet (here or in another tab).
  const active = useMemo(() => {
    const list: { id: number; entry: ProgressEntry }[] = [];
    snap.progress.forEach((entry, id) => {
      if (!snap.savedIds.has(id)) list.push({ id, entry });
    });
    return list;
  }, [snap.progress, snap.savedIds]);

  const empty = snap.loaded && !saved.length && !active.length;
  let summary = '';
  if (saved.length || active.length) {
    const totalSize = saved.reduce((sum, t) => sum + (t.size || 0), 0);
    summary = `${saved.length} track${saved.length === 1 ? '' : 's'} • ${formatStoredBytes(totalSize)} stored on this device`;
    if (active.length) summary += ` • ${active.length} downloading`;
  }

  return (
    <>
      <div className="d-flex justify-content-between align-items-center mb-2">
        <h2 className="mb-0">
          <i className="fas fa-download me-2"></i>Downloads
        </h2>
      </div>
      <p className="text-muted small mb-4">{summary}</p>

      {empty && (
        <div className="text-center text-muted py-5">
          <i className="fas fa-cloud-arrow-down fa-2x mb-3"></i>
          <p className="mb-1">No tracks saved for offline yet.</p>
          <p className="small">
            Open a track's menu on the Tracks page and choose <strong>Save for offline</strong>, or use the{' '}
            <strong>Save for offline</strong> button on a playlist page to save all of its tracks at once.
          </p>
          <Link to="/" className="btn btn-primary mt-2">
            Go to Tracks
          </Link>
        </div>
      )}

      <div className="list-group">
        {/* In-flight downloads first, with a live progress bar. */}
        {active.map(({ id, entry }) => (
          <DownloadingItem key={`dl-${id}`} id={id} entry={entry} />
        ))}
        {saved.map((track) => (
          <SavedItem key={track.id} track={track} />
        ))}
      </div>
    </>
  );
}
