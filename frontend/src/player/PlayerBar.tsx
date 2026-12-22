// The persistent player footer (port of base.html's player bar). Hidden on
// the full-screen player page, which has its own controls.

import { Link } from 'react-router';
import ArtistLink from './ArtistLink';
import { usePlayer } from './context';
import { RemoteDeviceNote, SeekBar, SpeedSelect } from './Controls';
import { cleanIconUrl } from './logic';

export default function PlayerBar() {
  const player = usePlayer();
  const { currentTrack: track, playlist, isPlaying, shuffle } = player;
  const iconUrl = cleanIconUrl(track?.icon_url);

  return (
    <footer className="fixed-bottom bg-light border-top py-2">
      <div className="row align-items-center py-3 px-5">
        <div className="d-flex flex-md-row flex-column align-items-center justify-content-between gap-4">
          <div className="d-flex align-items-center col-md-4">
            {iconUrl && (
              <img
                id="player-icon"
                src={iconUrl}
                alt=""
                className="me-4"
                style={{ width: 60, height: 60, borderRadius: 4 }}
              />
            )}
            <div>
              <span id="player-track-name" className="fw-bold">
                {track ? track.name : 'No track selected'}
              </span>
              <br />
              <span id="player-track-artist" className="text-muted fst-italic">
                <ArtistLink artist={track?.artist} />
              </span>
              {playlist && (
                <div id="player-playlist-info" className="text-muted small">
                  <i className="fas fa-headphones me-1"></i>{' '}
                  <Link
                    id="player-playlist-name"
                    className="player-playlist-link fw-bold"
                    to={`/playlists/${playlist.id}/`}
                    title="Go to playlist"
                  >
                    {playlist.name}
                  </Link>
                </div>
              )}
              <RemoteDeviceNote className="text-muted small" />
            </div>
          </div>
          <div className="player-buttons-group d-flex align-items-center gap-1">
            {playlist && (
              <button
                id="prev-track-btn"
                type="button"
                className="btn btn-secondary btn-sm"
                title="Previous track"
                disabled={!player.hasPrev}
                onClick={player.prev}
              >
                <i className="fas fa-step-backward"></i>
              </button>
            )}
            <button
              id="skip-back-btn"
              type="button"
              className="btn btn-secondary btn-sm"
              title="Skip back 15s"
              onClick={() => player.skip(-15)}
            >
              <i className="fas fa-backward"></i>
            </button>
            <button
              id="play-pause-btn"
              type="button"
              className="btn btn-primary btn-sm"
              title="Play / Pause"
              onClick={player.togglePlay}
            >
              <i className={isPlaying ? 'fas fa-pause' : 'fas fa-play'}></i>
            </button>
            <button
              id="skip-forward-btn"
              type="button"
              className="btn btn-secondary btn-sm"
              title="Skip forward 15s"
              onClick={() => player.skip(15)}
            >
              <i className="fas fa-forward"></i>
            </button>
            {playlist && (
              <>
                <button
                  id="next-track-btn"
                  type="button"
                  className="btn btn-secondary btn-sm"
                  title="Next track"
                  disabled={!player.hasNext}
                  onClick={player.next}
                >
                  <i className="fas fa-step-forward"></i>
                </button>
                <button
                  id="shuffle-btn"
                  type="button"
                  className={`btn btn-sm ${shuffle ? 'btn-primary active' : 'btn-secondary'}`}
                  title="Shuffle"
                  aria-pressed={shuffle}
                  onClick={player.toggleShuffle}
                >
                  <i className="fas fa-random"></i>
                </button>
              </>
            )}
            <SpeedSelect className="form-select form-select-sm" style={{ width: 'auto' }} />
          </div>
          <div className="seek-bar-group d-flex align-items-center gap-1 flex-grow-1">
            <SeekBar timeClassName="time-display" rangeClassName="form-range mx-2" />
            <Link id="expand-player-btn" to="/play_focus/" className="btn btn-outline-secondary btn-sm ms-2" title="Expand Player">
              <i className="fas fa-expand-alt"></i>
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
