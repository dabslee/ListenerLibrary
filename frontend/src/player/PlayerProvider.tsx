// App-wide player. Renders the single <audio> element and exposes the
// player through PlayerContext / PlayerTimeContext / SleepTimerContext (see
// context.ts): fast-changing values (playback time, the sleep-timer
// countdown) have their own contexts so lists don't re-render with them. It sits
// above the routed pages, so navigating never interrupts playback; the
// playback logic itself lives in PlayerEngine (engine.ts).

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';
import { isSpoken } from '../lib/media';
import { useToast } from '../components/Toasts';
import {
  PlayerActionsContext,
  PlayerContext,
  PlayerEngineContext,
  PlayerTimeContext,
  SleepTimerContext,
  type PlayerActions,
  type PlayerApi,
  type SleepTimerApi,
} from './context';
import { linkDevice } from './deviceLink';
import { PlayerEngine } from './engine';
import { canGoNext, hasPrev } from './logic';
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

  useEffect(() => (userId ? linkDevice(engine) : undefined), [engine, userId]);

  const onSleepTimerExpired = useCallback(() => {
    // Nothing to say when it was paused already.
    if (engine.sleep()) toast('Playback paused by sleep timer.');
  }, [engine, toast]);
  const timer = useSleepTimer(onSleepTimerExpired, toast);
  // The minutes countdown and "end of track" replace each other.
  const { state, start, cancel, togglePause } = timer;
  const { stopAtEnd } = snap;
  const sleep = useMemo<SleepTimerApi>(
    () => ({
      state,
      cancel,
      togglePause,
      stopAtEnd,
      start: (minutes) => {
        engine.setStopAtEnd(false);
        start(minutes);
      },
      setStopAtEnd: (on) => {
        if (on && state.endsAt !== null) cancel();
        engine.setStopAtEnd(on);
      },
    }),
    [engine, state, start, cancel, togglePause, stopAtEnd],
  );
  const seek = useCallback((seconds: number) => engine.seek(seconds), [engine]);

  const actions = useMemo<PlayerActions>(
    () => ({
      claimStart: engine.claimStart,
      playTrack: engine.playTrack,
      toggleIfCurrent: engine.toggleIfCurrent,
      playPlaylist: engine.playPlaylist,
      followDevices: engine.followDevices,
      loadPlaybackState: engine.loadPlaybackState,
      play: engine.play,
      pause: engine.pause,
      togglePlay: engine.togglePlay,
      seek,
      skip: engine.skip,
      next: engine.next,
      prev: engine.prev,
      toggleShuffle: engine.toggleShuffle,
      cycleRepeat: engine.cycleRepeat,
      setPlaybackRate: engine.setPlaybackRate,
      setVolume: engine.setVolume,
      toggleMute: engine.toggleMute,
      jumpTo: engine.jumpTo,
      enqueue: engine.enqueue,
      syncPlaylist: engine.syncPlaylist,
      syncTrack: engine.syncTrack,
      refreshPlaylist: engine.refreshPlaylist,
      forgetTrack: engine.forgetTrack,
      recheckAccess: engine.recheckAccess,
      removeFromUpNext: engine.removeFromUpNext,
      clearUpNext: engine.clearUpNext,
      markPlayed: engine.markPlayed,
    }),
    [engine, seek],
  );

  const api = useMemo<PlayerApi>(
    () => ({
      currentTrack: snap.track,
      playlist: snap.playlist,
      queue: snap.queue,
      queueIndex: snap.index,
      upNext: snap.upNext,
      // Also while another device plays and the controls are for it.
      isPlaying: snap.isPlaying || (!!snap.remoteDevice?.isPlaying && !!engine.remoteTarget()),
      shuffle: snap.shuffle,
      repeat: snap.repeat,
      playbackRate: snap.playbackRate,
      volume: snap.volume,
      muted: snap.muted,
      // As engine.prev: a song can always go back to its own start.
      hasPrev: !!snap.track && (!isSpoken(snap.track.type) || (snap.playingQueued ? !!snap.queue[snap.index] : hasPrev(snap.queue.length, snap.index))),
      canShuffle: snap.queue.length > 1 && (snap.shuffle || !isSpoken(snap.queue[0].type)),
      playingQueued: snap.playingQueued,
      ended: snap.ended,
      hasNext: canGoNext(snap),
      remoteDevice: snap.remoteDevice,
      controlsRemote: !!engine.remoteTarget(),
      devices: snap.devices,
      transferTo: engine.transferTo,
      audioError: snap.audioError,
      deviceId: engine.deviceId,
      deviceName: snap.deviceName,

      ...actions,
      // A new function whenever positions change (snap.positionsVersion), so
      // memoized consumers re-read it.
      getPodcastPosition: (trackId: number, fallback: number, fallbackRecordedAtMs?: number | null) =>
        engine.getPodcastPosition(trackId, fallback, fallbackRecordedAtMs),

      setDeviceName: engine.setDeviceName,
      clearAudioError: engine.clearAudioError,
    }),
    [engine, snap, actions],
  );

  return (
    <PlayerEngineContext.Provider value={engine}>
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
    </PlayerEngineContext.Provider>
  );
}
