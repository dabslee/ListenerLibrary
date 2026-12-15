// SCAFFOLD STUB: the player workstream replaces this with the real provider
// (port of static/js/player.js plus cross-device sync, see
// docs/react-port.md). It must keep this export name and props.

import { useMemo, type ReactNode } from 'react';
import { PlayerContext, PlayerTimeContext, type PlayerApi } from './context';

const noop = () => {};

export function PlayerProvider({ children }: { children: ReactNode }) {
  const api = useMemo<PlayerApi>(
    () => ({
      currentTrack: null,
      playlist: null,
      queue: [],
      queueIndex: -1,
      isPlaying: false,
      shuffle: false,
      playbackRate: 1,
      hasPrev: false,
      hasNext: false,
      remoteDevice: null,
      sleepTimer: { endsAt: null, paused: false, remainingMs: 0 },
      audioError: null,
      deviceId: '',
      deviceName: '',
      playTrack: noop,
      playPlaylist: noop,
      loadPlaybackState: noop,
      play: noop,
      pause: noop,
      togglePlay: noop,
      seek: noop,
      skip: noop,
      next: noop,
      prev: noop,
      toggleShuffle: noop,
      setPlaybackRate: noop,
      getPodcastPosition: (_id, fallback) => fallback,
      startSleepTimer: noop,
      cancelSleepTimer: noop,
      toggleSleepTimerPause: noop,
      setDeviceName: noop,
      clearAudioError: noop,
    }),
    [],
  );
  return (
    <PlayerContext.Provider value={api}>
      <PlayerTimeContext.Provider value={{ position: 0, duration: 0 }}>{children}</PlayerTimeContext.Provider>
    </PlayerContext.Provider>
  );
}
