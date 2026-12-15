import { describe, expect, it } from 'vitest';
import type { PlaybackState, Track } from '../api/types';
import type { PlaybackSyncRecord, PodcastSyncRecord } from '../offline/db';
import type { PlayableTrack } from './context';
import {
  applyNearEndRestart,
  buildQueue,
  cleanIconUrl,
  decideRemote,
  displayDuration,
  documentTitleFor,
  estimateRemotePosition,
  formatAudioDiagnostics,
  formatCountdown,
  hasNext,
  hasPrev,
  isPermanentReplayFailure,
  pickRestoreSource,
  remoteIsPlaying,
  replayBody,
  resolveStartPosition,
  restoreStartPosition,
  shouldHandleShortcut,
  shouldIgnorePoll,
  syncAction,
  tickRemote,
  toggleQueueOrder,
  type RemoteDecisionInput,
} from './logic';

const track = (id: number, extra: Partial<PlayableTrack> = {}): PlayableTrack => ({
  id,
  name: `Track ${id}`,
  artist: null,
  type: 'song',
  duration: 300,
  icon_url: null,
  stream_url: `/track/${id}/stream/`,
  ...extra,
});

const reverse = <T,>(items: readonly T[]) => [...items].reverse();

describe('start positions', () => {
  it('restarts tracks within 10 s of the end', () => {
    expect(applyNearEndRestart(295, 300)).toBe(0);
    expect(applyNearEndRestart(290, 300)).toBe(0);
    expect(applyNearEndRestart(289, 300)).toBe(289);
    expect(applyNearEndRestart(50, 0)).toBe(50); // unknown duration
    expect(applyNearEndRestart(-3, 300)).toBe(0);
    expect(applyNearEndRestart(NaN, 300)).toBe(0);
  });

  it('prefers the local podcast override unless the position is exact', () => {
    const podcast = track(1, { type: 'podcast', position: 20 });
    expect(resolveStartPosition(podcast)).toBe(20);
    expect(resolveStartPosition(podcast, { override: 120 })).toBe(120);
    expect(resolveStartPosition(podcast, { override: 120, position: 30 })).toBe(120);
    expect(resolveStartPosition(podcast, { override: 120, position: 30, exact: true })).toBe(30);
    expect(resolveStartPosition(podcast, { override: 295 })).toBe(0);
  });

  it('ignores overrides for songs', () => {
    expect(resolveStartPosition(track(1, { position: 40 }), { override: 100 })).toBe(40);
  });

  it('restores podcasts where they were, songs from the start, other devices exactly', () => {
    expect(restoreStartPosition('podcast', 42, false)).toBe(42);
    expect(restoreStartPosition('song', 42, false)).toBe(0);
    expect(restoreStartPosition('song', 42, true)).toBe(42);
    expect(restoreStartPosition('song', -1, true)).toBe(0);
  });
});

describe('queue', () => {
  const tracks = [track(1), track(2), track(3)];

  it('builds the queue in order and finds the start track', () => {
    const q = buildQueue(tracks, false, 2, reverse);
    expect(q.queue.map((t) => t.id)).toEqual([1, 2, 3]);
    expect(q.index).toBe(1);
  });

  it('uses the shuffled order when shuffle is on', () => {
    const q = buildQueue(tracks, true, 3, reverse);
    expect(q.queue.map((t) => t.id)).toEqual([3, 2, 1]);
    expect(q.index).toBe(0);
  });

  it('reports -1 when the start track is missing, 0 when none is given', () => {
    expect(buildQueue(tracks, false, 99, reverse).index).toBe(-1);
    expect(buildQueue(tracks, false, null, reverse).index).toBe(0);
    expect(buildQueue([], false, null, reverse).index).toBe(-1);
  });

  it('keeps the shuffled order and the current track when toggling', () => {
    const q = buildQueue(tracks, false, 1, reverse);
    const shuffled = toggleQueueOrder(q, true, 1);
    expect(shuffled.queue.map((t) => t.id)).toEqual([3, 2, 1]);
    expect(shuffled.index).toBe(2);
    const back = toggleQueueOrder(shuffled, false, 1);
    expect(back.queue).toBe(q.original);
    expect(back.index).toBe(0);
  });

  it('leaves an empty queue alone', () => {
    const empty = buildQueue([], false, null, reverse);
    expect(toggleQueueOrder(empty, true, 1)).toBe(empty);
  });

  it('computes prev/next availability like the old player', () => {
    expect(hasPrev(3, 0)).toBe(false);
    expect(hasPrev(3, 1)).toBe(true);
    expect(hasNext(3, 2)).toBe(false);
    expect(hasNext(3, 1)).toBe(true);
    expect(hasNext(3, -1)).toBe(true); // current track not in the queue: next goes to the first
    expect(hasNext(0, -1)).toBe(false);
    expect(hasPrev(0, -1)).toBe(false);
  });
});

describe('cross-device decisions', () => {
  const fullTrack = { ...track(5), position: 0 } as unknown as Track;
  const state = (extra: Partial<PlaybackState> = {}): PlaybackState => ({
    track: fullTrack,
    position: 100,
    playlist: null,
    shuffle: false,
    is_playing: true,
    device_id: 'phone',
    device_name: 'Safari on iPhone',
    recorded_at_ms: 10_000,
    ...extra,
  });
  const input = (extra: Partial<RemoteDecisionInput> = {}): RemoteDecisionInput => ({
    state: state(),
    serverTimeMs: 12_000,
    deviceId: 'laptop',
    lastOwnMs: 5_000,
    lastAdoptedMs: 0,
    localPlaying: false,
    ...extra,
  });

  it('adopts a newer state from another device when idle', () => {
    expect(decideRemote(input()).kind).toBe('adopt');
  });

  it('yields when playing and the other device is playing', () => {
    expect(decideRemote(input({ localPlaying: true })).kind).toBe('yield');
  });

  it('keeps playing when the other device is paused or its report is stale', () => {
    expect(decideRemote(input({ localPlaying: true, state: state({ is_playing: false }) })).kind).toBe('none');
    expect(decideRemote(input({ localPlaying: true, serverTimeMs: 10_000 + 31_000 })).kind).toBe('none');
  });

  it('ignores states not newer than our own report or the last adopted one', () => {
    expect(decideRemote(input({ lastOwnMs: 10_000 })).kind).toBe('none');
    expect(decideRemote(input({ lastAdoptedMs: 11_000 })).kind).toBe('none');
  });

  it('ignores our own device and legacy rows unless asked to adopt them', () => {
    expect(decideRemote(input({ state: state({ device_id: 'laptop' }) })).kind).toBe('none');
    expect(decideRemote(input({ state: state({ device_id: '' }) })).kind).toBe('none');
    expect(decideRemote(input({ state: state({ device_id: '' }), allowSameDevice: true })).kind).toBe('adopt');
    // ...but never yields to them
    expect(decideRemote(input({ state: state({ device_id: '' }), allowSameDevice: true, localPlaying: true })).kind).toBe(
      'none',
    );
  });

  it('ignores empty states', () => {
    expect(decideRemote(input({ state: null })).kind).toBe('none');
    expect(decideRemote(input({ state: state({ track: null }) })).kind).toBe('none');
  });

  it('treats old playing reports as paused', () => {
    expect(remoteIsPlaying(state(), 10_000 + 29_999)).toBe(true);
    expect(remoteIsPlaying(state(), 10_000 + 30_000)).toBe(false);
    expect(remoteIsPlaying(state({ is_playing: false }), 10_000)).toBe(false);
  });

  it('estimates where a playing remote is now, on the server clock', () => {
    expect(estimateRemotePosition(state(), 13_000, 300)).toBe(103);
    expect(estimateRemotePosition(state({ is_playing: false }), 13_000, 300)).toBe(100);
    expect(estimateRemotePosition(state(), 9_000, 300)).toBe(100); // clock skew: never backwards
    expect(estimateRemotePosition(state({ position: 299 }), 20_000, 300)).toBe(300);
    expect(estimateRemotePosition(state({ position: 299 }), 20_000, 0)).toBe(309);
  });

  it('ticks a remote position locally until its report goes stale', () => {
    const base = { position: 100, reported: 98, atMs: 1_000, reportAgeMs: 2_000 };
    expect(tickRemote(base, 4_000, 300)).toEqual({ position: 103, stale: false });
    expect(tickRemote(base, 1_000 + 28_000, 300)).toEqual({ position: 98, stale: true });
    expect(tickRemote({ ...base, position: 299 }, 5_000, 300).position).toBe(300);
  });
});

describe('sync scheduling', () => {
  it('heartbeats every 5 s while playing, visible or not', () => {
    expect(syncAction(true, true, 5_000, 0)).toBe('heartbeat');
    expect(syncAction(false, true, 5_000, 0)).toBe('heartbeat');
    expect(syncAction(true, true, 4_999, 99_999)).toBe(null);
  });

  it('polls every 5 s while visible and idle, never while hidden and idle', () => {
    expect(syncAction(true, false, 0, 5_000)).toBe('poll');
    expect(syncAction(true, false, 0, 4_000)).toBe(null);
    expect(syncAction(false, false, 99_999, 99_999)).toBe(null);
  });

  it('ignores polls racing our own writes', () => {
    expect(shouldIgnorePoll(1, 0, 10_000)).toBe(true);
    expect(shouldIgnorePoll(0, 8_500, 10_000)).toBe(true); // action 1.5 s before the poll
    expect(shouldIgnorePoll(0, 10_500, 10_000)).toBe(true); // action during the poll
    expect(shouldIgnorePoll(0, 7_000, 10_000)).toBe(false);
  });

  it('restores the newer of cloud and local', () => {
    expect(pickRestoreSource(1_000, { recordedAt: 2_000, hasTrack: true })).toBe('local');
    expect(pickRestoreSource(3_000, { recordedAt: 2_000, hasTrack: true })).toBe('cloud');
    expect(pickRestoreSource(null, { recordedAt: 2_000, hasTrack: true })).toBe('local');
    expect(pickRestoreSource(null, { recordedAt: 2_000, hasTrack: false })).toBe(null);
    expect(pickRestoreSource(null, null)).toBe(null);
  });
});

describe('offline replay bodies', () => {
  const device = { device_id: 'laptop', device_name: 'Chrome on Windows' };

  it('replays podcast records as podcast_only progress', () => {
    const r: PodcastSyncRecord = { key: 'podcast:7', userId: '1', trackId: 7, position: 33, recordedAt: 500, synced: false };
    expect(replayBody(r, device)).toEqual({ track_id: 7, position: 33, recorded_at: 500, podcast_only: true });
  });

  it('replays playback states as not playing, with the device', () => {
    const r: PlaybackSyncRecord = {
      key: 'playbackState',
      userId: '1',
      recordedAt: 900,
      synced: false,
      position: 12,
      shuffle: true,
      playlist: { id: 4, name: 'Mix' },
      track: { id: 9, name: 'x', artist: null, icon_url: null, stream_url: '/track/9/stream/', type: 'song', duration: 60 },
    };
    expect(replayBody(r, device)).toEqual({
      track_id: 9,
      position: 12,
      playlist_id: 4,
      shuffle: true,
      recorded_at: 900,
      is_playing: false,
      ...device,
    });
  });

  it('skips records without a track', () => {
    const r = { key: 'playbackState', userId: '1', recordedAt: 1, synced: false, position: 0, shuffle: false, playlist: null, track: null };
    expect(replayBody(r as unknown as PlaybackSyncRecord, device)).toBe(null);
  });

  it('drops 404/400 failures, keeps others queued', () => {
    expect(isPermanentReplayFailure(404)).toBe(true);
    expect(isPermanentReplayFailure(400)).toBe(true);
    expect(isPermanentReplayFailure(401)).toBe(false);
    expect(isPermanentReplayFailure(500)).toBe(false);
  });
});

describe('display helpers', () => {
  it('cleans legacy icon strings', () => {
    expect(cleanIconUrl('None')).toBe('');
    expect(cleanIconUrl('null')).toBe('');
    expect(cleanIconUrl(null)).toBe('');
    expect(cleanIconUrl('/media/a.png')).toBe('/media/a.png');
  });

  it('sets the page title like the old player', () => {
    expect(documentTitleFor(null)).toBe('ListenerLibrary');
    expect(documentTitleFor({ name: 'Song', artist: null })).toBe('Song - ListenerLibrary');
    expect(documentTitleFor({ name: 'Song', artist: 'Band' })).toBe('Song - Band');
  });

  it('falls back to the server duration until metadata loads', () => {
    expect(displayDuration(NaN, 120)).toBe(120);
    expect(displayDuration(Infinity, 120)).toBe(120);
    expect(displayDuration(0, undefined)).toBe(0);
    expect(displayDuration(121.5, 120)).toBe(121.5);
  });

  it('formats the sleep countdown without hours', () => {
    expect(formatCountdown(0)).toBe('0:00');
    expect(formatCountdown(61_400)).toBe('1:01');
    expect(formatCountdown(90 * 60 * 1000)).toBe('90:00');
    expect(formatCountdown(-5)).toBe('0:00');
  });

  it('skips shortcuts in form controls and with modifiers', () => {
    const plain = { metaKey: false, ctrlKey: false, altKey: false };
    expect(shouldHandleShortcut(plain, 'BODY')).toBe(true);
    expect(shouldHandleShortcut(plain, 'INPUT')).toBe(false);
    expect(shouldHandleShortcut(plain, 'BUTTON')).toBe(false);
    expect(shouldHandleShortcut(plain, 'textarea')).toBe(false);
    expect(shouldHandleShortcut(plain, 'DIV', true)).toBe(false);
    expect(shouldHandleShortcut({ ...plain, ctrlKey: true }, 'BODY')).toBe(false);
    expect(shouldHandleShortcut(plain, null)).toBe(true);
  });

  it('formats the audio error dump', () => {
    const text = formatAudioDiagnostics({
      now: new Date('2026-01-02T03:04:05Z'),
      error: { code: 2, message: 'net' },
      track: { id: 3, name: 'Ep' },
      src: '/track/3/stream/',
      currentTime: 65,
      duration: 3600,
      buffered: [[0, 70]],
      readyState: 1,
      networkState: 2,
      paused: true,
      online: false,
      visibility: 'visible',
      serviceWorker: true,
      userAgent: 'UA',
    });
    expect(text).toContain('error:         2 MEDIA_ERR_NETWORK');
    expect(text).toContain('track:         3 "Ep"');
    expect(text).toContain('position:      1:05 of 1:00:00');
    expect(text).toContain('buffered:      0:00-1:10');
    expect(text).toContain('svc worker:    controlling');
    expect(text.split('\n')).toHaveLength(14);
  });
});
