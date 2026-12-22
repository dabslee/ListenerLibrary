// The persistent player: a full bar on wide screens and, on a phone, a mini
// player above the tab bar that opens the full-screen player when tapped.
// Hidden on the full-screen player page, which has its own controls.

import { Link } from 'react-router';
import { useAppModals } from '../components/AppModals';
import CoverArt from '../components/CoverArt';
import { isSpoken } from '../lib/media';
import ArtistLink from './ArtistLink';
import { usePlayer, usePlayerTime } from './context';
import { RemoteDeviceNote, SeekBar, SleepButton, SpeedSelect, Transport, VolumeControl } from './Controls';
import { cleanIconUrl } from './logic';

/** The mini player's progress, along its top edge. */
function ProgressLine() {
  const { position, duration } = usePlayerTime();
  return (
    <div className="player-line" aria-hidden="true">
      <div style={{ width: `${duration > 0 ? Math.min(100, (position / duration) * 100) : 0}%` }}></div>
    </div>
  );
}

export default function PlayerBar() {
  const { currentTrack: track, playlist, remoteDevice } = usePlayer();
  const { openBookmarks, openQueue } = useAppModals();

  return (
    <section className="player-bar" aria-label="Player">
      <ProgressLine />
      <div className="player-now">
        <CoverArt src={cleanIconUrl(track?.icon_url)} kind={track?.type} />
        <div className="player-text">
          <div id="player-track-name">{track ? track.name : 'No track selected'}</div>
          {track &&
            (remoteDevice?.isPlaying ? (
              <RemoteDeviceNote />
            ) : (
              <>
                <div id="player-track-artist">
                  <ArtistLink artist={track.artist} linked={track.is_owner !== false} />
                </div>
                {/* A podcast's artist is often the show itself. */}
                {playlist && playlist.name !== track.artist && (
                  <div id="player-playlist-info" className="wide-only">
                    <Link id="player-playlist-name" className="plain-link" to={`/playlists/${playlist.id}/`} title="Go to playlist">
                      {playlist.name}
                    </Link>
                  </div>
                )}
              </>
            ))}
        </div>
        <Link className="player-open" to="/play_focus/" aria-label="Open the full-screen player" />
      </div>

      <div className="player-center">
        <Transport compact />
        <div className="wide-only">
          <SeekBar />
        </div>
      </div>

      <div className="player-tools wide-only">
        <SpeedSelect />
        {isSpoken(track?.type) && (
          <button type="button" className="icon-btn" title="Bookmarks" aria-label="Bookmarks" onClick={openBookmarks}>
            <i className="fas fa-bookmark" aria-hidden="true"></i>
          </button>
        )}
        <SleepButton />
        <button type="button" id="queue-btn" className="icon-btn" title="Queue" aria-label="Queue" onClick={openQueue}>
          <i className="fas fa-list-ul" aria-hidden="true"></i>
        </button>
        <VolumeControl />
        <Link id="expand-player-btn" to="/play_focus/" className="icon-btn" title="Full-screen player" aria-label="Full-screen player">
          <i className="fas fa-up-right-and-down-left-from-center" aria-hidden="true"></i>
        </Link>
      </div>
    </section>
  );
}
