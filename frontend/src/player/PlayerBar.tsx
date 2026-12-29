// The persistent player: a full bar on wide screens and, on a phone, a mini
// player above the tab bar that opens the full-screen player when tapped.
// The full-screen player covers it.

import { useContext, useEffect } from 'react';
import { Link } from 'react-router';
import { useAppModals } from '../components/AppModals';
import CoverArt from '../components/CoverArt';
import { PageCoverContext, PLAYER_PATH, usePlayerLinkState } from '../lib/pageCover';
import { isSpoken } from '../lib/media';
import ArtistLink from './ArtistLink';
import { usePlayer, usePlayerTime } from './context';
import { useGuest } from '../sessions/context';
import SessionStrip from '../sessions/SessionStrip';
import { DevicesButton, RemoteDeviceNote, SeekBar, SleepButton, SpeedSelect, Transport, VolumeControl } from './Controls';
import JumpBackButton from './JumpBackButton';
import { cleanIconUrl } from './logic';
import ScrollingLine from './ScrollingLine';
import { loadBook, loadTranscript } from './playerText';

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
  const { currentTrack: track, playlist, remoteDevice, controlsRemote } = usePlayer();
  const { openBookmarks, openQueue } = useAppModals();
  const guest = useGuest();
  const covered = useContext(PageCoverContext);
  // Opening the player doesn't leave the page (data-leave: useLeaveWarning).
  const toPlayer = { to: PLAYER_PATH, state: usePlayerLinkState(), 'data-leave': '' };

  // So that the full-screen player opens with its text.
  const trackId = track?.id;
  const playlistId = playlist?.id;
  useEffect(() => {
    if (trackId === undefined) return;
    // It asks again itself.
    loadTranscript(trackId).catch(() => {});
    loadBook(playlistId, trackId).catch(() => {});
  }, [trackId, playlistId]);

  const title = track ? track.name : guest ? `${guest.host.username}'s session` : 'No track selected';

  return (
    <section className="player-bar" aria-label="Player">
      <SessionStrip />
      <ProgressLine />
      {/* The full-screen player has its own. */}
      {!covered && <JumpBackButton />}
      <div className="player-now">
        <CoverArt src={cleanIconUrl(track?.icon_url)} kind={track?.type} />
        <div className="player-text">
          <ScrollingLine key={title} id="player-track-name">
            {title}
          </ScrollingLine>
          {track &&
            ((remoteDevice?.isPlaying || controlsRemote) && !guest ? (
              <RemoteDeviceNote />
            ) : (
              <>
                <ScrollingLine key={`by ${track.artist}`} id="player-track-artist">
                  <ArtistLink artist={track.artist} linked={track.is_owner !== false} />
                </ScrollingLine>
                {/* A podcast's artist is often the show itself. */}
                {playlist && playlist.name !== track.artist && (
                  <ScrollingLine key={`from ${playlist.name}`} id="player-playlist-info" className="wide-only">
                    <Link id="player-playlist-name" className="plain-link" to={`/playlists/${playlist.id}/`} title="Go to playlist">
                      {playlist.name}
                    </Link>
                  </ScrollingLine>
                )}
              </>
            ))}
        </div>
        <Link className="player-open" {...toPlayer} aria-label="Open the full-screen player" />
      </div>

      <div className="player-center">
        <Transport compact />
        <div className="wide-only">
          <SeekBar />
        </div>
      </div>

      <div className="player-tools wide-only">
        <SpeedSelect />
        {isSpoken(track?.type) && !guest && (
          <button type="button" className="icon-btn" title="Bookmarks" aria-label="Bookmarks" onClick={openBookmarks}>
            <i className="fas fa-bookmark" aria-hidden="true"></i>
          </button>
        )}
        <SleepButton />
        <button type="button" id="queue-btn" className="icon-btn" title="Queue" aria-label="Queue" onClick={openQueue}>
          <i className="fas fa-list-ul" aria-hidden="true"></i>
        </button>
        {!guest && <DevicesButton />}
        <VolumeControl />
        <Link id="expand-player-btn" {...toPlayer} className="icon-btn" title="Full-screen player" aria-label="Full-screen player">
          <i className="fas fa-up-right-and-down-left-from-center" aria-hidden="true"></i>
        </Link>
      </div>
    </section>
  );
}
