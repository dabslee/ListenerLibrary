// Pieces shared by the player bar and the full-screen player.

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { useAppModals } from '../components/AppModals';
import { useGuest, type Guest } from '../sessions/context';
import { formatTime } from '../lib/format';
import { isSpoken } from '../lib/media';
import { usePlayer, usePlayerTime, useSleepTimerControls } from './context';
import { offerAudioJumpBack } from './jumpBack';
import type { RepeatMode } from './logic';
import ScrollingLine from './ScrollingLine';
import { getScrub, setScrub, useScrub } from './scrub';

const SPEEDS = [0.5, 0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.3, 1.4, 1.5, 1.75, 2, 2.5, 3];

export function SpeedSelect() {
  const { playbackRate, setPlaybackRate } = usePlayer();
  // The host's to pick.
  if (useGuest()?.canControl === false) return null;
  // A speed saved by another version may not be in the list.
  const speeds = SPEEDS.includes(playbackRate) ? SPEEDS : [...SPEEDS, playbackRate].sort((a, b) => a - b);
  return (
    <select
      id="playback-speed"
      className={`speed-select${playbackRate !== 1 ? ' changed' : ''}`}
      value={String(playbackRate)}
      onChange={(e) => setPlaybackRate(parseFloat(e.target.value))}
      aria-label="Playback speed"
      title="Playback speed"
    >
      {speeds.map((s) => (
        <option key={s} value={s}>
          {s}x
        </option>
      ))}
    </select>
  );
}

/** How far the arrow keys move the seek bar (seconds). */
const KEY_STEPS: Record<string, number | undefined> = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 };

/**
 * Elapsed time, seek bar and the length (podcasts and audiobooks: the time
 * left). Dragging only previews the time, and the text goes along (scrub.ts);
 * the audio jumps on release, so it doesn't stutter through every position on
 * the way. The same goes for holding down an arrow key.
 */
export function SeekBar() {
  const { position, duration } = usePlayerTime();
  const { seek, currentTrack } = usePlayer();
  const isLocked = useGuest()?.canControl === false;
  const scrub = useScrub();
  const inputRef = useRef<HTMLInputElement>(null);
  /** Where the listener was when this bar began to be dragged; null while it isn't (the other one may be). */
  const from = useRef<{ trackId: number; position: number } | null>(null);
  const trackId = currentTrack?.id;

  const drag = (seconds: number) => {
    if (trackId === undefined) return;
    from.current ??= { trackId, position };
    setScrub(seconds);
  };
  const drop = useCallback(() => {
    if (!from.current) return;
    from.current = null;
    setScrub(null);
  }, []);
  const commit = useCallback(() => {
    const to = getScrub();
    if (!from.current || to === null) return;
    offerAudioJumpBack(from.current, { trackId: from.current.trackId, position: to });
    // Before the drag ends, so that the text never goes back to the old time.
    seek(to);
    drop();
  }, [seek, drop]);

  // React's onChange is the native "input" event; "change" is the release.
  useEffect(() => {
    const input = inputRef.current;
    input?.addEventListener('change', commit);
    return () => input?.removeEventListener('change', commit);
  }, [commit]);

  // Another track started mid-drag: that drag was for the old one. Nor may one
  // outlive its bar.
  useLayoutEffect(() => drop, [trackId, drop]);

  const shown = Math.min(scrub ?? position, duration || Infinity);
  const pct = duration > 0 ? (shown / duration) * 100 : 0;
  return (
    <div className="seek-row">
      <span id="current-time" className="time-label">
        {formatTime(shown)}
      </span>
      <input
        ref={inputRef}
        type="range"
        id="seek-bar"
        className="slider"
        style={{ '--fill': `${pct}%` } as React.CSSProperties}
        min={0}
        max={duration || 1}
        step="any"
        value={duration > 0 ? shown : 0}
        disabled={!currentTrack || duration <= 0 || isLocked}
        onChange={(e) => drag(Number(e.target.value))}
        onPointerUp={commit}
        onPointerCancel={drop}
        onKeyDown={(e) => {
          const step = KEY_STEPS[e.key];
          if (step === undefined) return;
          e.preventDefault();
          drag(Math.min(duration, Math.max(0, (getScrub() ?? position) + step)));
        }}
        onKeyUp={(e) => KEY_STEPS[e.key] !== undefined && commit()}
        // The key may be let go somewhere else.
        onBlur={commit}
        aria-label="Seek"
        aria-valuetext={`${formatTime(shown)} of ${formatTime(duration)}`}
      />
      <span id="duration" className="time-label">
        {isSpoken(currentTrack?.type) ? `-${formatTime(Math.max(0, duration - shown))}` : formatTime(duration)}
      </span>
    </div>
  );
}

/** "Playing on <device>" while another device is playing what we show. */
export function RemoteDeviceNote() {
  const { remoteDevice, controlsRemote } = usePlayer();
  if (!remoteDevice || !(remoteDevice.isPlaying || controlsRemote)) return null;
  return (
    <ScrollingLine key={remoteDevice.name} id="player-remote-device">
      <i className="fas fa-tower-broadcast me-1" aria-hidden="true"></i> {remoteDevice.isPlaying ? 'Playing on' : 'Paused on'} {remoteDevice.name}
    </ScrollingLine>
  );
}

function SkipButton({ seconds, className = '' }: { seconds: 15 | -15; className?: string }) {
  const { skip } = usePlayer();
  const back = seconds < 0;
  const label = back ? 'Skip back 15 seconds' : 'Skip forward 15 seconds';
  return (
    <button
      id={back ? 'skip-back-btn' : 'skip-forward-btn'}
      type="button"
      className={`icon-btn ${className}`}
      title={label}
      aria-label={label}
      onClick={() => skip(seconds)}
    >
      <span className="skip-icon" aria-hidden="true">
        <i className={`fas ${back ? 'fa-rotate-left' : 'fa-rotate-right'}`}></i>
        <b>15</b>
      </span>
    </button>
  );
}

const REPEAT_LABEL: Record<RepeatMode, string> = {
  off: 'Repeat is off',
  all: 'Repeating the playlist',
  one: 'Repeating this song',
};

export function RepeatButton() {
  const { repeat, cycleRepeat } = usePlayer();
  return (
    <button
      type="button"
      id="repeat-btn"
      // The label says which of the three it is, so no aria-pressed.
      className={`icon-btn${repeat !== 'off' ? ' on' : ''}`}
      title={REPEAT_LABEL[repeat]}
      aria-label={REPEAT_LABEL[repeat]}
      onClick={cycleRepeat}
    >
      <i className="fas fa-repeat" aria-hidden="true"></i>
      {repeat === 'one' && (
        <span className="badge-dot" aria-hidden="true">
          1
        </span>
      )}
    </button>
  );
}

export function ShuffleButton() {
  const { shuffle, toggleShuffle, canShuffle } = usePlayer();
  return (
    <button
      type="button"
      id="shuffle-btn"
      className="icon-btn"
      aria-pressed={shuffle}
      title={shuffle ? 'Shuffle is on' : 'Shuffle is off'}
      aria-label="Shuffle"
      disabled={!canShuffle}
      onClick={toggleShuffle}
    >
      <i className="fas fa-shuffle" aria-hidden="true"></i>
    </button>
  );
}

/**
 * The main buttons. Songs get shuffle, previous, next and repeat; podcasts
 * and audiobooks 15-second skips inside previous and next. `compact` (the
 * player bar) marks what a phone's mini player leaves out.
 */
export function Transport({ compact = false }: { compact?: boolean }) {
  const guest = useGuest();
  return guest && !guest.canControl ? <GuestTransport guest={guest} /> : <OwnTransport compact={compact} isGuest={!!guest} />;
}

/** In a friend's shared session, for who can't control it: only the host has the buttons. */
function GuestTransport({ guest }: { guest: Guest }) {
  if (!guest.blocked) return null;
  return (
    <div className="transport guest-transport">
      <button type="button" className="btn btn-sm btn-primary" onClick={guest.listen}>
        <i className="fas fa-play me-2" aria-hidden="true"></i>Listen
      </button>
    </div>
  );
}

/** `isGuest`: they press the host's buttons, but shuffle and repeat aren't theirs. */
function OwnTransport({ compact, isGuest }: { compact: boolean; isGuest: boolean }) {
  const { currentTrack, playlist, upNext, isPlaying, hasPrev, hasNext, prev, next, togglePlay } = usePlayer();
  const spoken = isSpoken(currentTrack?.type);
  const wide = compact ? ' wide-only' : '';
  // A single song has nothing to step to, so it gets the skips instead.
  const steps = isGuest ? hasPrev || hasNext : !!playlist || upNext.length > 0;
  const skips = spoken || !steps;
  return (
    // After a click with the mouse Space plays and pauses, rather than pressing
    // the same button again (a click from the keyboard has detail 0).
    <div className="transport" onClick={(e) => e.detail > 0 && (document.activeElement as HTMLElement | null)?.blur()}>
      {!skips && !isGuest && (
        <span className={wide}>
          <ShuffleButton />
        </span>
      )}
      {/* Balances the repeat button, so that play stays in the middle. */}
      {skips && !spoken && !isGuest && <span className={`icon-btn invisible${wide}`} aria-hidden="true"></span>}
      {steps && (
        <button
          id="prev-track-btn"
          type="button"
          className={`icon-btn${wide}`}
          title="Previous track"
          aria-label="Previous track"
          disabled={!hasPrev}
          onClick={prev}
        >
          <i className="fas fa-backward-step" aria-hidden="true"></i>
        </button>
      )}
      {skips && <SkipButton seconds={-15} className={spoken ? '' : wide} />}
      <button
        id="play-pause-btn"
        type="button"
        className="play-btn"
        title={isPlaying ? 'Pause' : 'Play'}
        aria-label={isPlaying ? 'Pause' : 'Play'}
        disabled={!currentTrack}
        onClick={togglePlay}
      >
        <i className={isPlaying ? 'fas fa-pause' : 'fas fa-play'} aria-hidden="true"></i>
      </button>
      {skips && <SkipButton seconds={15} className={spoken ? '' : wide} />}
      {steps && (
        <button
          id="next-track-btn"
          type="button"
          className={`icon-btn${spoken ? wide : ''}`}
          title="Next track"
          aria-label="Next track"
          disabled={!hasNext}
          onClick={next}
        >
          <i className="fas fa-forward-step" aria-hidden="true"></i>
        </button>
      )}
      {!spoken && !isGuest && (
        <span className={wide}>
          <RepeatButton />
        </span>
      )}
    </div>
  );
}

/** Whether a sleep timer is set, without following its countdown's text. */
export function useSleepActive(): boolean {
  const { state, stopAtEnd } = useSleepTimerControls();
  return stopAtEnd || state.endsAt !== null || state.paused;
}

export function SleepButton() {
  const { openSleepTimer } = useAppModals();
  const on = useSleepActive();
  return (
    <button
      type="button"
      className={`icon-btn${on ? ' on' : ''}`}
      title={on ? 'Sleep timer is on' : 'Sleep timer'}
      aria-label="Sleep timer"
      onClick={openSleepTimer}
    >
      <i className="fas fa-moon" aria-hidden="true"></i>
    </button>
  );
}

/** Whether there is another device with the player open, to move playback to or from. */
export function useHasOtherDevices(): boolean {
  const { devices, deviceId, remoteDevice } = usePlayer();
  // One that is playing is there, also before it is listed.
  return !!remoteDevice?.isPlaying || devices.some((d) => d.device_id !== deviceId);
}

export function DevicesButton() {
  const { openDevices } = useAppModals();
  const { controlsRemote } = usePlayer();
  const applies = useHasOtherDevices();
  if (!applies) return null;
  return (
    <button type="button" className={`icon-btn${controlsRemote ? ' on' : ''}`} title="Devices" aria-label="Devices" onClick={openDevices}>
      <i className="fas fa-computer" aria-hidden="true"></i>
    </button>
  );
}

export function VolumeControl() {
  const { volume, muted, setVolume, toggleMute } = usePlayer();
  const level = muted ? 0 : volume;
  const icon = level === 0 ? 'fa-volume-xmark' : level < 0.5 ? 'fa-volume-low' : 'fa-volume-high';
  return (
    <div className="volume">
      <button type="button" className="icon-btn icon-btn-sm" title={level === 0 ? 'Unmute' : 'Mute'} aria-label={level === 0 ? 'Unmute' : 'Mute'} onClick={toggleMute}>
        <i className={`fas ${icon}`} aria-hidden="true"></i>
      </button>
      <input
        type="range"
        className="slider"
        style={{ '--fill': `${level * 100}%` } as React.CSSProperties}
        min={0}
        max={1}
        step={0.02}
        value={level}
        onChange={(e) => setVolume(Number(e.target.value))}
        aria-label="Volume"
        aria-valuetext={`${Math.round(level * 100)}%`}
      />
    </div>
  );
}
