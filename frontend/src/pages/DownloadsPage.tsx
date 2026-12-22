// Offline library: tracks saved on this device, plus downloads in flight
// (in this tab or another) with live progress. Works offline: the list comes from
// IndexedDB and the service worker serves the saved audio.

import { memo, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import CoverArt from '../components/CoverArt';
import { EmptyState, Meter, SearchBox } from '../components/PageParts';
import RowPlayOverlay from '../components/tracks/NowPlaying';
import { focusIfLost } from '../lib/focus';
import { countLabel } from '../lib/media';
import type { OfflineTrack } from '../offline/db';
import { useOfflineSnapshot, useOfflineTrack } from '../offline';
import type { ProgressEntry } from '../offline/store';
import { formatTime } from '../lib/format';
import { isRowActivationKey } from '../lib/rowKeys';
import { usePlayerActions, type PlayableTrack } from '../player/context';

/** A short list needs no filter. */
const FILTER_FROM = 8;

/** Sizes in megabytes or more: "12.3 MB", "1.25 GB". */
function formatStoredBytes(bytes: number | undefined): string {
  if (!bytes) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
}

function DownloadingItem({ id, entry }: { id: number; entry: ProgressEntry }) {
  const pct = entry.fraction == null ? null : Math.round(entry.fraction * 100);
  return (
    <div className="track-row">
      <div className="track-body pe-2">
        <CoverArt src={entry.track.icon_url} size={48} />
        <div className="flex-grow-1 min-w-0">
          <div className="track-name">{entry.track.name || `Track ${id}`}</div>
          <div className="track-sub mb-1">{pct == null ? 'Downloading…' : `Downloading, ${pct}%`}</div>
          <Meter fraction={entry.fraction ?? 0} label={`Downloading ${entry.track.name}`} />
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
  const { playTrack, toggleIfCurrent } = usePlayerActions();
  const playable = useMemo(() => toPlayable(track), [track]);
  const { remove } = useOfflineTrack(playable);
  const activate = () => {
    // No position is passed: podcasts and books resume from the player's
    // best-known one.
    if (!toggleIfCurrent(track.id)) playTrack(playable);
  };

  return (
    <div className="track-row">
      <div
        className="track-body"
        role="button"
        tabIndex={0}
        onClick={activate}
        onKeyDown={(e) => {
          if (e.target === e.currentTarget && isRowActivationKey(e)) {
            e.preventDefault();
            activate();
          }
        }}
      >
        <span className="track-lead">
          <CoverArt src={track.icon_url} size={48} kind={track.type} />
          <RowPlayOverlay trackId={track.id} />
        </span>
        <span className="flex-grow-1 min-w-0">
          <span className="track-name d-block">{track.name}</span>
          <span className="track-sub">
            {track.artist && (
              <>
                <span className="grow">{track.artist}</span>
                <span aria-hidden="true">·</span>
              </>
            )}
            <span>{formatStoredBytes(track.size)}</span>
          </span>
        </span>
        <span className="track-time tabular">{formatTime(track.duration)}</span>
      </div>
      <button
        type="button"
        className="icon-btn"
        title="Remove download"
        aria-label={`Remove download of ${track.name}`}
        onClick={() => void remove().then(() => focusIfLost('main'))}
      >
        <i className="fas fa-trash" aria-hidden="true"></i>
      </button>
    </div>
  );
});

export default function DownloadsPage() {
  const snap = useOfflineSnapshot();
  const { user } = useAuth();
  const [query, setQuery] = useState('');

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
    summary = `${countLabel(saved.length)} · ${formatStoredBytes(totalSize)} on this device`;
    if (active.length) summary += ` · ${active.length} downloading`;
  }

  const term = query.trim().toLowerCase();
  const shown = term ? saved.filter((t) => `${t.name} ${t.artist ?? ''}`.toLowerCase().includes(term)) : saved;

  return (
    <>
      <div className="page-head">
        <h1>Downloads</h1>
        <span className="text-muted">{summary}</span>
      </div>

      {empty && (
        <EmptyState
          icon="fa-circle-down"
          title="No downloads yet"
          actions={
            user && (
              <Link to="/playlists/" className="btn btn-primary">
                Choose a playlist
              </Link>
            )
          }
        >
          Save tracks or playlists to listen offline.
        </EmptyState>
      )}

      {saved.length >= FILTER_FROM && (
        <div className="d-flex mb-3">
          <SearchBox id="downloads-search" label="Search downloads" value={query} onChange={setQuery} />
        </div>
      )}

      <div className="track-list">
        {/* In-flight downloads first, with a live progress bar. */}
        {active.map(({ id, entry }) => (
          <DownloadingItem key={`dl-${id}`} id={id} entry={entry} />
        ))}
        {shown.map((track) => (
          <SavedItem key={track.id} track={track} />
        ))}
      </div>
      {term && !shown.length && <EmptyState icon="fa-filter" title="No downloads match" />}
    </>
  );
}
