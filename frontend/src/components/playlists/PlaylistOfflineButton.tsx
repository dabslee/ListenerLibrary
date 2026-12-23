import type { PlaylistDetail } from '../../api/types';
import { useOfflinePlaylist } from '../../offline';

/**
 * "Save for offline" / "Save remaining (N)" / "Remove downloads" for the
 * playlist's tracks and its book, with "Saving 2/5 — 40%" progress text
 * while a save run is going.
 */
export default function PlaylistOfflineButton({ playlist }: { playlist: PlaylistDetail }) {
  const offline = useOfflinePlaylist(playlist.items, playlist.id, playlist.ebook_id ?? null);
  const run = offline.saving;

  let icon: string;
  let label: string;
  if (run) {
    icon = 'fas fa-spinner fa-spin';
    label = `Saving ${Math.min(run.done + 1, run.total)}/${run.total}`;
    label += run.currentFraction == null ? '…' : ` — ${Math.round(run.currentFraction * 100)}%`;
  } else if (offline.savingBook) {
    icon = 'fas fa-spinner fa-spin';
    label = 'Saving the book…';
  } else if (offline.allSaved) {
    icon = 'fas fa-circle-check';
    label = 'Remove downloads';
  } else {
    icon = 'fas fa-circle-down';
    label = offline.savedCount > 0 ? `Save remaining (${offline.total - offline.savedCount})` : 'Save for offline';
  }

  // removeAll() asks for confirmation itself, as the old button did. Both
  // report storage failures (IndexedDB / Cache API) with a toast.
  const onClick = () => void (offline.allSaved ? offline.removeAll() : offline.saveAll());

  return (
    <button
      type="button"
      className="btn btn-secondary"
      title={label}
      aria-label={label}
      disabled={run !== null || offline.savingBook || offline.total === 0}
      onClick={onClick}
    >
      <i className={`${icon} me-2`}></i>
      <span className="offline-label btn-label">{label}</span>
    </button>
  );
}
