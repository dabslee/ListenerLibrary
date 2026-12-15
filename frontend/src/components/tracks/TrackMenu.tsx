// Per-track kebab menu (port of the #trackMenuModal content in
// partials/track_list_items.html + track_list.html): offline save/remove,
// download file, edit, delete (with confirmation), transcript actions and
// "Add to Playlist" toggles with checkmarks.

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Modal } from 'react-bootstrap';
import { Link } from 'react-router';
import { deleteTrack, togglePlaylistTrack } from '../../api/endpoints';
import type { Track, Transcript } from '../../api/types';
import { describeTrackOffline, type OfflineTrackState } from '../../offline';
import ConfirmModal from '../ConfirmModal';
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
   * the "Modified" sort.
   */
  playlists?: SortablePlaylist[];
  /** Called with the updated track after a playlist toggle or transcript action. */
  onTrackChange?: (track: Track) => void;
  /** Called after the track was deleted (the user confirmed and the API succeeded). */
  onDeleted?: (track: Track) => void;
  /** Extra items rendered first in the menu (e.g. "Remove from playlist"). Receives close(). */
  extras?: (close: () => void) => ReactNode;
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

export default function TrackMenu({ track, offline, playlists, onTrackChange, onDeleted, extras }: TrackMenuProps) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [sort, chooseSort] = usePlaylistSort();
  // Membership is kept locally so checkmarks update even if the parent
  // doesn't pass onTrackChange.
  const [memberOf, setMemberOf] = useState<number[]>(track.playlist_ids ?? []);
  // The latest membership, for toggles whose answers arrive out of order.
  const memberRef = useRef(memberOf);
  useEffect(() => {
    memberRef.current = track.playlist_ids ?? [];
    setMemberOf(memberRef.current);
  }, [track.playlist_ids]);
  // Playlists with a toggle in flight. The endpoint toggles, so a second
  // click before the first answer would undo it: ignore it instead.
  const inFlight = useRef(new Set<number>());
  const [busy, setBusy] = useState<ReadonlySet<number>>(() => new Set());

  const close = () => setOpen(false);

  const togglePlaylist = async (playlistId: number) => {
    if (inFlight.current.has(playlistId)) return;
    inFlight.current.add(playlistId);
    setBusy(new Set(inFlight.current));
    try {
      const res = await togglePlaylistTrack(playlistId, track.id);
      toast(res.message, 'success');
      const current = memberRef.current;
      const next =
        res.action === 'added'
          ? Array.from(new Set([...current, playlistId]))
          : current.filter((id) => id !== playlistId);
      memberRef.current = next;
      setMemberOf(next);
      onTrackChange?.({ ...track, playlist_ids: next });
    } catch {
      toast('An error occurred.', 'error');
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
      onDeleted?.(track);
    } catch (err) {
      toast(err instanceof Error && err.message ? err.message : 'An error occurred.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const transcriptItems = track.is_owner && track.transcript_status !== 'none' && (
    <TranscriptMenuItems trackId={track.id} status={track.transcript_status} onChange={onTranscriptChange} onNavigate={close} />
  );

  return (
    <>
      <button
        className="btn btn-sm btn-outline-secondary btn-circle"
        type="button"
        aria-label="Track options"
        data-testid={`kebab-menu-${track.id}`}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
      >
        <i className="fas fa-ellipsis-v"></i>
      </button>

      <Modal show={open} onHide={close} centered scrollable aria-labelledby={`track-menu-title-${track.id}`}>
        <Modal.Header closeButton>
          <Modal.Title as="h5" className="text-truncate" id={`track-menu-title-${track.id}`}>
            {track.name}
          </Modal.Title>
        </Modal.Header>
        <Modal.Body className="p-0">
          <div className="list-group list-group-flush">
            {extras?.(close)}
            <OfflineToggle offline={offline} />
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
                <h6>Add to Playlist</h6>
                <PlaylistSortControls state={sort} onChoose={chooseSort} />
              </div>
              <div className="list-group list-group-flush playlist-sortable">
                {playlists.length === 0 ? (
                  <span className="list-group-item text-muted">No playlists yet</span>
                ) : (
                  sortPlaylists(playlists, sort).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="list-group-item list-group-item-action d-flex justify-content-between align-items-center"
                      disabled={busy.has(p.id)}
                      aria-busy={busy.has(p.id) || undefined}
                      onClick={() => void togglePlaylist(p.id)}
                    >
                      {p.name}
                      {busy.has(p.id) ? (
                        <i className="fas fa-spinner fa-spin text-secondary ms-2" aria-hidden="true"></i>
                      ) : (
                        memberOf.includes(p.id) && <i className="fas fa-check text-success ms-2"></i>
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
        title="Confirm Deletion"
        confirmLabel="Delete"
        busy={deleting}
        onConfirm={() => void doDelete()}
        onHide={() => setConfirmDelete(false)}
      >
        Are you sure you want to delete the track "<strong>{track.name}</strong>"? This action cannot be undone.
      </ConfirmModal>
    </>
  );
}
