// Pieces shared by the player bar and the full-screen player.

import type { CSSProperties } from 'react';
import { formatTime } from '../lib/format';
import { usePlayer, usePlayerTime } from './context';

const SPEEDS = ['0.5', '0.75', '0.9', '1', '1.1', '1.25', '1.5', '2'];

export function SpeedSelect({ className, style }: { className: string; style?: CSSProperties }) {
  const { playbackRate, setPlaybackRate } = usePlayer();
  return (
    <select
      id="playback-speed"
      className={className}
      style={style}
      value={String(playbackRate)}
      onChange={(e) => setPlaybackRate(parseFloat(e.target.value))}
      aria-label="Playback speed"
    >
      {SPEEDS.map((s) => (
        <option key={s} value={s}>
          {s}x
        </option>
      ))}
    </select>
  );
}

/** Current time, seek bar and duration (re-renders with playback time; kept small on purpose). */
export function SeekBar({ timeClassName, rangeClassName }: { timeClassName?: string; rangeClassName: string }) {
  const { position, duration } = usePlayerTime();
  const { seek } = usePlayer();
  const value = duration > 0 ? Math.min(100, (position / duration) * 100) : 0;
  return (
    <>
      <span id="current-time" className={timeClassName}>
        {formatTime(position)}
      </span>
      <input
        type="range"
        id="seek-bar"
        className={rangeClassName}
        min={0}
        max={100}
        step="any"
        value={value}
        onChange={(e) => {
          if (duration > 0) seek((Number(e.target.value) / 100) * duration);
        }}
        aria-label="Seek"
      />
      <span id="duration" className={timeClassName}>
        {formatTime(duration)}
      </span>
    </>
  );
}

/** "Playing on <device>" while another device is playing what we show. */
export function RemoteDeviceNote({ className }: { className?: string }) {
  const { remoteDevice } = usePlayer();
  if (!remoteDevice?.isPlaying) return null;
  return (
    <div className={className} id="player-remote-device">
      <i className="fas fa-tower-broadcast me-1"></i> Playing on {remoteDevice.name}
    </div>
  );
}
