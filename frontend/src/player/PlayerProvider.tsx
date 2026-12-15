// App-wide player. Renders the single <audio> element and exposes the
// player through PlayerContext / PlayerTimeContext / SleepTimerContext (see
// context.ts): fast-changing values (playback time, the sleep-timer
// countdown) have their own contexts so lists don't re-render with them. It sits
// above the routed pages, so navigating never interrupts playback; the
// playback logic itself lives in PlayerEngine (engine.ts).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { useToast } from '../components/Toasts';
import {
  PlayerActionsContext,
  PlayerContext,
  PlayerTimeContext,
  SleepTimerContext,
  type PlayerActions,
  type PlayerApi,
} from './context';
import { PlayerEngine } from './engine';
import { hasNext, hasPrev } from './logic';
import { useSleepTimer } from './useSleepTimer';

export function PlayerProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const toast = useToast();
  const [engine] = useState(() => new PlayerEngine());
  const [snap, setSnap] = useState(() => engine.snapshot);
  const [time, setTime] = useState(() => engine.timeSnapshot);
  const audioRef = useRef<HTMLAudioElement>(null);

  useEffect(() => engine.subscribe(setSnap, setTime), [engine]);
  useEffect(() => engine.setToast(toast), [engine, toast]);
  useEffect(() => engine.attach(audioRef.current!), [engine]);

  // undefined while the session probe is in flight: wait for it rather than
  // clearing the player.
  const userId = user === undefined ? undefined : user ? String(user.id) : null;
  useEffect(() => {
    if (userId !== undefined) engine.setUser(userId);
  }, [engine, userId]);

  const onSleepTimerExpired = useCallback(() => {
    engine.pause();
    toast('Playback paused by sleep timer.');
  }, [engine, toast]);
  const sleep = useSleepTimer(onSleepTimerExpired, toast);
  const seek = useCallback((seconds: number) => engine.seek(seconds), [engine]);

  const actions = useMemo<PlayerActions>(
    () => ({
      playTrack: engine.playTrack,
      playPlaylist: engine.playPlaylist,
      loadPlaybackState: engine.loadPlaybackState,
      play: engine.play,
      pause: engine.pause,
      togglePlay: engine.togglePlay,
      seek,
      skip: engine.skip,
      next: engine.next,
      prev: engine.prev,
      toggleShuffle: engine.toggleShuffle,
      setPlaybackRate: engine.setPlaybackRate,
    }),
    [engine, seek],
  );

  const api = useMemo<PlayerApi>(
    () => ({
      currentTrack: snap.track,
      playlist: snap.playlist,
      queue: snap.queue,
      queueIndex: snap.index,
      isPlaying: snap.isPlaying,
      shuffle: snap.shuffle,
      playbackRate: snap.playbackRate,
      hasPrev: hasPrev(snap.queue.length, snap.index),
      hasNext: hasNext(snap.queue.length, snap.index),
      remoteDevice: snap.remoteDevice,
      audioError: snap.audioError,
      deviceId: engine.deviceId,
      deviceName: snap.deviceName,

      ...actions,
      // A new function whenever positions change (snap.positionsVersion), so
      // memoized consumers re-read it.
      getPodcastPosition: (trackId: number, fallback: number, fallbackRecordedAtMs?: number | null) =>
        engine.getPodcastPosition(trackId, fallback, fallbackRecordedAtMs),

      startSleepTimer: sleep.start,
      cancelSleepTimer: sleep.cancel,
      toggleSleepTimerPause: sleep.togglePause,

      setDeviceName: engine.setDeviceName,
      clearAudioError: engine.clearAudioError,
    }),
    // sleep.start/cancel/togglePause are stable.
    [engine, snap, actions, sleep.start, sleep.cancel, sleep.togglePause],
  );

  return (
    <PlayerActionsContext.Provider value={actions}>
      <PlayerContext.Provider value={api}>
        <SleepTimerContext.Provider value={sleep}>
          <PlayerTimeContext.Provider value={time}>
            {children}
            <audio id="audio-player" ref={audioRef} className="d-none" />
          </PlayerTimeContext.Provider>
        </SleepTimerContext.Provider>
      </PlayerContext.Provider>
    </PlayerActionsContext.Provider>
  );
}
