// "Your Playlists": playlists the user owns or that are shared with them.
// Owners get edit/delete buttons; delete confirms in a modal.

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../api/client';
import { listPlaylists } from '../api/endpoints';
import type { PlaylistRef, PlaylistSummary } from '../api/types';
import CoverArt from '../components/CoverArt';
import DeletePlaylistModal from '../components/playlists/DeletePlaylistModal';
import { PlaylistSortControls, sortPlaylists, usePlaylistSort } from '../components/tracks/playlistSort';

export default function PlaylistsPage() {
  const [playlists, setPlaylists] = useState<PlaylistSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<PlaylistRef | null>(null);
  const [sort, pickSort] = usePlaylistSort();

  useEffect(() => {
    let cancelled = false;
    listPlaylists()
      .then((list) => {
        if (!cancelled) setPlaylists(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'Could not load playlists.');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const sorted = useMemo(() => (playlists ? sortPlaylists(playlists, sort) : []), [playlists, sort]);

  return (
    <>
      <div className="d-flex justify-content-between align-items-center mb-4">
        <h2>Your Playlists</h2>
        <div className="d-flex justify-content-end gap-2">
          <Link to="/playlists/upload/" className="btn btn-primary">
            <i className="fas fa-upload me-1"></i>Upload Playlist
          </Link>
          <Link to="/playlists/create/" className="btn btn-primary">
            <i className="fas fa-plus me-1"></i>Create New Playlist
          </Link>
        </div>
      </div>

      {error && <div className="alert alert-danger">{error}</div>}

      {playlists === null && !error && (
        <div className="text-center text-muted my-5">
          <i className="fas fa-spinner fa-spin me-2"></i>Loading playlists...
        </div>
      )}

      {sorted.length > 0 && (
        <div className="d-flex justify-content-end mb-2">
          <PlaylistSortControls state={sort} onChoose={pickSort} />
        </div>
      )}

      {playlists !== null && (
        <div className="list-group">
          {sorted.map((p) => (
            <div
              key={p.id}
              className="list-group-item list-group-item-action d-flex justify-content-between align-items-center"
              data-playlist-id={p.id}
            >
              <Link to={`/playlists/${p.id}/`} className="text-decoration-none d-flex align-items-center flex-grow-1 me-3">
                <CoverArt src={p.image_url} alt={p.name} size={50} className="me-3 flex-shrink-0" />
                <div>
                  <h5 className="mb-1">
                    {p.name}
                    {!p.is_owner && (
                      <span className="badge bg-secondary ms-1" title={`Shared with you by ${p.owner_username}`}>
                        <i className="fas fa-users me-1"></i>Shared
                      </span>
                    )}
                  </h5>
                </div>
              </Link>

              {p.is_owner && (
                <div className="d-flex">
                  <Link
                    to={`/playlists/${p.id}/edit/`}
                    className="btn btn-outline-primary btn-sm me-2"
                    title="Edit playlist"
                    aria-label={`Edit ${p.name}`}
                  >
                    <i className="fas fa-pen"></i>
                  </Link>
                  <button
                    type="button"
                    className="btn btn-outline-danger btn-sm"
                    title="Delete playlist"
                    aria-label={`Delete ${p.name}`}
                    onClick={() => setToDelete({ id: p.id, name: p.name })}
                  >
                    <i className="fas fa-trash"></i>
                  </button>
                </div>
              )}
            </div>
          ))}
          {playlists.length === 0 && (
            <div className="alert alert-info mt-4">
              You haven't created any playlists yet.{' '}
              <Link to="/playlists/create/" className="alert-link">
                Create your first playlist!
              </Link>
            </div>
          )}
        </div>
      )}

      <DeletePlaylistModal
        playlist={toDelete}
        onHide={() => setToDelete(null)}
        onDeleted={(id) => {
          setToDelete(null);
          setPlaylists((list) => (list ? list.filter((p) => p.id !== id) : list));
        }}
      />
    </>
  );
}
