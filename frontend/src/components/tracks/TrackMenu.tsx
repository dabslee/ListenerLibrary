// Per-track menu: queue, offline save/remove, mark as played, go to artist,
// download file, edit, delete (with confirmation), transcript actions and
// "Add to playlist" toggles with checkmarks.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal } from 'react-bootstrap';
import { Link } from 'react-router';
import { deleteTrack, togglePlaylistTrack } from '../../api/endpoints';
import type { Track, Transcript } from '../../api/types';
import { isSpoken } from '../../lib/media';
import { describeTrackOffline, dropSavedTrack, type OfflineTrackState } from '../../offline';
import { artistTracksHref } from '../../player/ArtistLink';
import { useOwnPlayer, usePlayerActions } from '../../player/context';
import { isFinished } from '../../player/logic';
import { useGuest } from '../../sessions/context';
import { focusIfLost } from '../../lib/focus';
import { matches, SEARCH_FROM } from '../../lib/search';
import ConfirmModal from '../ConfirmModal';
import CoverArt from '../CoverArt';
import { useToast } from '../Toasts';
import { TranscriptMenuItems } from './TranscriptActions';
import { PlaylistSortControls, sortPlaylists, usePlaylistSort, type SortablePlaylist } from './playlistSort';

export interface TrackMenuProps {
  track: Track;
  /** This track's offline state (from useOfflineTrack), shared with the row's icon. */
  offline: OfflineTrackState;
  /**
   * The user's own playlists for the "Add to Playlist" section; omit to hide
   * it. Checkmarks come from track.playlist_ids. Pass updated_at to allow
   * the "Date modified" sort.
   */
  playlists?: SortablePlaylist[];
  /** Called with the updated track after a playlist toggle or transcript action. */
  onTrackChange?: (track: Track) => void;
  /** Called after the track was deleted (the user confirmed and the API succeeded). */
  onDeleted?: (track: Track) => void;
  /** Extra items in the menu (e.g. "Remove from playlist"). */
  extras?: (track: Track, close: () => void) => ReactNode;
}

function OfflineToggle({ offline }: { offline: OfflineTrackState }) {
  const { label, iconClass, disabled } = describeTrackOffline(offline);
  // The menu stays open so the download progress stays visible.
  return (
    <button
      type="button"
      className={`list-group-item list-group-item-action offline-toggle${disabled ? ' disabled' : ''}`}
      disabled={disabled}
      onClick={() => void (offline.status === 'saved' ? offline.remove() : offline.save())}
    >
      <i className={iconClass}></i> <span className="offline-label">{label}</span>
    </button>
  );
}

/** "Mark as played" / "Mark as not played" for a podcast episode or chapter. */
function MarkPlayedItem({ track, close }: { track: Track; close: () => void }) {
  const { getPodcastPosition, markPlayed, currentTrack } = useOwnPlayer();
  // The player reports the current track's position itself; without a length
  // there is no end to mark it at.
  if (currentTrack?.id === track.id || !(track.duration > 0)) return null;
  const played = isFinished(getPodcastPosition(track.id, track.position, track.position_recorded_at_ms), track.duration);
  return (
    <button
      type="button"
      className="list-group-item list-group-item-action"
      onClick={() => {
        markPlayed(track, !played);
        close();
      }}
    >
      <i className={`fas ${played ? 'fa-rotate-left' : 'fa-check'} me-2`}></i> {played ? 'Mark as not played' : 'Mark as played'}
    </button>
  );
}

/** The menu button. The dialogs mount when first opened, so a long list stays light. */
export default function TrackMenu(props: TrackMenuProps) {
  const [open, setOpen] = useState(false);
  const [mounted, setMounted] = useState(false);
  return (
    <>
      <button
        className="icon-btn"
        type="button"
        aria-label={`Options for ${props.track.name}`}
        title="Options"
        aria-haspopup="dialog"
        data-testid={`kebab-menu-${props.track.id}`}
        onClick={() => {
          setMounted(true);
          setOpen(true);
        }}
      >
        <i className="fas fa-ellipsis-vertical" aria-hidden="true"></i>
      </button>
      {mounted && <TrackMenuDialogs {...props} open={open} close={() => setOpen(false)} />}
    </>
  );
}

function TrackMenuDialogs({
  track,
  offline,
  playlists,
  onTrackChange,
  onDeleted,
  extras,
  open,
  close,
}: TrackMenuProps & { open: boolean; close: () => void }) {
  const toast = useToast();
  const { enqueue, forgetTrack, refreshPlaylist } = usePlayerActions();
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sort, chooseSort] = usePlaylistSort();
  const [query, setQuery] = useState('');
  const found = playlists?.filter((p) => matches(query, p.name)) ?? [];
  // Membership is kept locally so checkmarks update even if the parent
  // doesn't pass onTrackChange.
  const [memberOf, setMemberOf] = useState<number[]>(track.playlist_ids ?? []);
  // The latest membership, for toggles whose answers arrive out of order.
  const memberRef = useRef(memberOf);
  useEffect(() => {
    memberRef.current = track.playlist_ids ?? [];
    setMemberOf(memberRef.current);
  }, [track.playlist_ids]);
  // Playlists with a toggle in flight. A second click before
  // the first answer is ignored.
  const inFlight = useRef(new Set<number>());
  const [busy, setBusy] = useState<ReadonlySet<number>>(() => new Set());

  const togglePlaylist = async (playlistId: number) => {
    if (inFlight.current.has(playlistId)) return;
    inFlight.current.add(playlistId);
    setBusy(new Set(inFlight.current));
    try {
      const res = await togglePlaylistTrack(playlistId, track.id, memberRef.current.includes(playlistId) ? 'remove' : 'add');
      toast(res.message, 'success');
      const current = memberRef.current;
      const next =
        res.action === 'added'
          ? Array.from(new Set([...current, playlistId]))
          : current.filter((id) => id !== playlistId);
      memberRef.current = next;
      setMemberOf(next);
      onTrackChange?.({ ...track, playlist_ids: next });
      void refreshPlaylist(playlistId);
    } catch {
      toast("Couldn't update the playlist.", 'error');
    } finally {
      inFlight.current.delete(playlistId);
      setBusy(new Set(inFlight.current));
    }
  };

  const onTranscriptChange = (t: Transcript) => onTrackChange?.({ ...track, transcript_status: t.status });

  const doDelete = async () => {
    setDeleting(true);
    try {
      const res = await deleteTrack(track.id);
      toast(res.message, 'success');
      setConfirmDelete(false);
      forgetTrack(track.id);
      void dropSavedTrack(track.id).catch(() => {});
      onDeleted?.(track);
      focusIfLost('main');
    } catch (err) {
      toast(err instanceof Error && err.message ? err.message : "Couldn't delete the track.", 'error');
    } finally {
      setDeleting(false);
    }
  };

  const transcriptItems = track.is_owner && track.transcript_status !== 'none' && (
    <TranscriptMenuItems trackId={track.id} status={track.transcript_status} onChange={onTranscriptChange} onNavigate={close} />
  );

  const isGuest = useGuest() !== null;
  const queue = (where: 'next' | 'last') => {
    enqueue(track, where);
    toast(where === 'next' ? 'Playing next.' : 'Added to the queue.', 'success');
    close();
  };

  return (
    <>
      <Modal show={open} onHide={close} onExited={() => setQuery('')} centered scrollable aria-labelledby={`track-menu-title-${track.id}`}>
        <Modal.Header closeButton>
          <CoverArt src={track.icon_url} kind={track.type} size={44} />
          <div className="min-w-0">
            <Modal.Title as="h5" className="text-truncate" id={`track-menu-title-${track.id}`}>
              {track.name}
            </Modal.Title>
            {track.artist && <div className="track-sub">{track.artist}</div>}
          </div>
        </Modal.Header>
        <Modal.Body className="p-0 menu-list">
          <div className="list-group list-group-flush">
            {/* A friend decides what comes next. */}
            {!isGuest && (
              <>
                <button type="button" className="list-group-item list-group-item-action" onClick={() => queue('next')}>
                  <i className="fas fa-forward-step me-2"></i> Play next
                </button>
                <button type="button" className="list-group-item list-group-item-action" onClick={() => queue('last')}>
                  <i className="fas fa-list-ul me-2"></i> Add to queue
                </button>
              </>
            )}
            {isSpoken(track.type) && <MarkPlayedItem track={track} close={close} />}
            <OfflineToggle offline={offline} />
            {extras?.(track, close)}
            {/* The Tracks page lists only the user's own. */}
            {track.artist && track.is_owner && (
              <Link className="list-group-item list-group-item-action" to={artistTracksHref(track.artist)} onClick={close}>
                <i className="fas fa-user me-2"></i> Go to {track.artist}
              </Link>
            )}
            {track.download_url && (
              // A real link: the attachment response doesn't leave the page.
              <a className="list-group-item list-group-item-action track-menu-link" href={track.download_url} onClick={close}>
                <i className="fas fa-file-arrow-down me-2"></i> Download file
              </a>
            )}
            {track.is_owner && (
              <>
                <Link className="list-group-item list-group-item-action" to={`/track/${track.id}/edit/`} onClick={close}>
                  <i className="fas fa-edit me-2"></i> Edit
                </Link>
                <button
                  type="button"
                  className="list-group-item list-group-item-action text-danger"
                  onClick={() => {
                    close();
                    setConfirmDelete(true);
                  }}
                >
                  <i className="fas fa-trash me-2"></i> Delete
                </button>
              </>
            )}
          </div>

          {transcriptItems && (
            <>
              <div className="track-menu-section-label">
                <h6>Transcript</h6>
              </div>
              <div className="list-group list-group-flush">{transcriptItems}</div>
            </>
          )}

          {playlists && track.is_owner && (
            <>
              <div className="track-menu-section-label">
                <h6>Add to playlist</h6>
                <PlaylistSortControls state={sort} onChoose={chooseSort} />
              </div>
              {playlists.length >= SEARCH_FROM && (
                <div className="px-3 pb-2">
                  <input
                    type="search"
                    className="form-control form-control-sm"
                    placeholder="Search playlists"
                    aria-label="Search playlists"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
              )}
              <div className="list-group list-group-flush playlist-sortable">
                {found.length === 0 ? (
                  <span className="list-group-item text-muted">{playlists.length ? 'No results' : 'No playlists yet'}</span>
                ) : (
                  sortPlaylists(found, sort).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="list-group-item list-group-item-action d-flex justify-content-between align-items-center"
                      aria-pressed={memberOf.includes(p.id)}
                      // Not disabled, which would drop the keyboard focus.
                      aria-disabled={busy.has(p.id) || undefined}
                      aria-busy={busy.has(p.id) || undefined}
                      onClick={() => void togglePlaylist(p.id)}
                    >
                      <span className="text-truncate">{p.name}</span>
                      {busy.has(p.id) ? (
                        <i className="fas fa-spinner fa-spin text-secondary ms-2" aria-hidden="true"></i>
                      ) : (
                        memberOf.includes(p.id) && <i className="fas fa-check text-success ms-2" aria-hidden="true"></i>
                      )}
                    </button>
                  ))
                )}
              </div>
            </>
          )}
        </Modal.Body>
      </Modal>

      <ConfirmModal
        show={confirmDelete}
        title="Delete track"
        confirmLabel="Delete"
        busy={deleting}
        onConfirm={() => void doDelete()}
        onHide={() => setConfirmDelete(false)}
        onExited={() => focusIfLost(`[data-testid="kebab-menu-${track.id}"]`)}
      >
        Delete "<strong>{track.name}</strong>"? This can't be undone.
      </ConfirmModal>
    </>
  );
}
