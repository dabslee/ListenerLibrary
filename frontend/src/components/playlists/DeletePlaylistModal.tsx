import { useEffect, useState } from 'react';
import { ApiError } from '../../api/client';
import { deletePlaylist } from '../../api/endpoints';
import type { PlaylistRef } from '../../api/types';
import { useToast } from '../Toasts';
import ConfirmModal from '../ConfirmModal';

interface Props {
  /** The playlist to delete; null hides the modal. */
  playlist: PlaylistRef | null;
  onHide(): void;
  onDeleted(id: number): void;
}

/** Confirm + delete a playlist. */
export default function DeletePlaylistModal({ playlist, onHide, onDeleted }: Props) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  // Keep the name on screen while the modal fades out after `playlist` clears.
  const [shown, setShown] = useState<PlaylistRef | null>(playlist);
  useEffect(() => {
    if (playlist) setShown(playlist);
  }, [playlist]);

  const confirm = async () => {
    if (!playlist) return;
    setBusy(true);
    try {
      await deletePlaylist(playlist.id);
      toast(`Deleted playlist "${playlist.name}".`, 'success');
      onDeleted(playlist.id);
    } catch (err) {
      toast(err instanceof ApiError ? `Error: ${err.message}` : 'An error occurred while deleting the playlist.', 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <ConfirmModal
      show={playlist !== null}
      title="Delete playlist"
      confirmLabel="Delete"
      busy={busy}
      onConfirm={confirm}
      onHide={onHide}
    >
      Delete the playlist "<strong>{shown?.name}</strong>"? Its tracks stay in your library.
    </ConfirmModal>
  );
}
