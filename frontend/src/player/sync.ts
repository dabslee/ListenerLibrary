// Local-first playback persistence. Playback state is written to IndexedDB
// (src/offline/db.ts) every second while playing, so progress made while
// offline survives; unsynced records are replayed to the server when
// connectivity returns. The server resolves conflicts newest-wins using the
// capture timestamps. Record shapes are the old player's, so state captured
// by the template frontend is still picked up.

import { ApiError } from '../api/client';
import type { PlaybackUpdate, PlaybackUpdateResponse, PlaylistRef } from '../api/types';
import * as db from '../offline/db';
import type { PlaybackSyncRecord, PodcastSyncRecord } from '../offline/db';
import type { PlayableTrack } from './context';
import { isSpoken } from '../lib/media';
import { isPermanentReplayFailure, replayBody } from './logic';

/** One snapshot of what this device is playing. */
export interface Capture {
  track: PlayableTrack;
  position: number;
  playlist: PlaylistRef | null;
  shuffle: boolean;
  isPlaying: boolean;
  recordedAt: number;
  /** While a track queued by hand plays: the one of the playlist to go on from. */
  waiting?: number;
}

export interface DeviceInfo {
  device_id: string;
  device_name: string;
}

const podcastKey = (trackId: number) => `podcast:${trackId}` as const;

export function playbackRecord(userId: string, c: Capture): PlaybackSyncRecord {
  return {
    key: 'playbackState',
    userId,
    recordedAt: c.recordedAt,
    synced: false,
    position: c.position,
    shuffle: c.shuffle,
    playlist: c.playlist ? { id: c.playlist.id, name: c.playlist.name } : null,
    isPlaying: c.isPlaying,
    waiting: c.waiting,
    track: {
      id: c.track.id,
      name: c.track.name,
      artist: c.track.artist,
      icon_url: c.track.icon_url,
      stream_url: c.track.stream_url,
      type: c.track.type,
      duration: c.track.duration || 0,
    },
  };
}

export function podcastRecord(userId: string, c: Capture): PodcastSyncRecord {
  return {
    key: podcastKey(c.track.id),
    userId,
    trackId: c.track.id,
    position: c.position,
    recordedAt: c.recordedAt,
    synced: false,
  };
}

/**
 * A live state report. `seen_recorded_at_ms` (heartbeats only): the
 * recorded_at of the stored state the heartbeat read just before reporting.
 * The server rejects the heartbeat (applied_state: false) when another
 * device has written the state since, so a device that keeps playing can't
 * take the state back from one that just took over. A user-initiated play
 * leaves it out and always takes over.
 */
export type StateUpdate = PlaybackUpdate;

/** The live POST body for a capture. */
export function stateBody(c: Capture, device: DeviceInfo, seenRecordedAtMs?: number): StateUpdate {
  return {
    track_id: c.track.id,
    position: c.position,
    playlist_id: c.playlist ? c.playlist.id : null,
    shuffle: c.shuffle,
    is_playing: c.isPlaying,
    recorded_at: c.recordedAt,
    ...device,
    ...(seenRecordedAtMs != null ? { seen_recorded_at_ms: seenRecordedAtMs } : {}),
  };
}

/** Persist a capture on-device. Best-effort: resolves false if IndexedDB is unavailable. */
export async function writeCapture(userId: string, c: Capture): Promise<boolean> {
  try {
    await db.putSync(playbackRecord(userId, c));
    if (isSpoken(c.track.type)) await db.putSync(podcastRecord(userId, c));
    return true;
  } catch {
    return false;
  }
}

/** Queue a "mark as played/unplayed" on-device; resolves false if IndexedDB is unavailable. */
export async function writeMark(userId: string, trackId: number, position: number, recordedAt: number): Promise<boolean> {
  try {
    // Listening that wasn't reported yet still has to count as listening.
    const queued = await db.getSync(podcastKey(trackId));
    const markOnly = !(queued && queued.userId === userId && !queued.synced && !(queued as PodcastSyncRecord).markOnly);
    await db.putSync({ key: podcastKey(trackId), userId, trackId, position, recordedAt, synced: false, markOnly });
    return true;
  } catch {
    return false;
  }
}

export async function markMarkSynced(trackId: number, recordedAt: number): Promise<void> {
  await db.markSynced(podcastKey(trackId), recordedAt).catch(() => false);
}

/** Flag a capture's records as synced after the server accepted it. */
export async function markCaptureSynced(c: Capture, which: 'all' | 'podcast'): Promise<void> {
  try {
    if (which === 'all') await db.markSynced('playbackState', c.recordedAt);
    if (isSpoken(c.track.type)) await db.markSynced(podcastKey(c.track.id), c.recordedAt);
  } catch {
    /* a later replay just re-sends it; the server ignores stale data */
  }
}

export interface LocalState {
  /** This user's last captured playback state, synced or not. */
  state: PlaybackSyncRecord | null;
  /** Unsynced podcast positions, fresher than what the server has. */
  podcastOverrides: Map<number, { position: number; recordedAt: number }>;
}

export async function readLocal(userId: string): Promise<LocalState> {
  const result: LocalState = { state: null, podcastOverrides: new Map() };
  try {
    for (const e of await db.getAllSync()) {
      if (e.userId !== userId) continue;
      if (e.key === 'playbackState') result.state = e as PlaybackSyncRecord;
      else if (e.key.startsWith('podcast:') && !e.synced) {
        const p = e as PodcastSyncRecord;
        result.podcastOverrides.set(p.trackId, { position: p.position, recordedAt: p.recordedAt });
      }
    }
  } catch {
    /* local state is best-effort */
  }
  return result;
}

export interface ReplayOptions {
  device: DeviceInfo;
  post(body: PlaybackUpdate): Promise<PlaybackUpdateResponse>;
  /**
   * Skip the 'playbackState' record (leave it queued). Used while this
   * device is playing: the live heartbeat reports the current state, and a
   * replay (which never claims to be playing) would briefly tell other
   * devices we had paused.
   */
  skipState?: () => boolean;
}

export interface ReplayResult {
  /** Podcasts whose local position should stop overriding the server's (the cloud had fresher progress). */
  cleared: number[];
  /** Podcast progress the server accepted: the server has it now. */
  applied: Array<{ trackId: number; recordedAt: number }>;
  /** Some records are still queued after a transient failure: retry later. */
  incomplete: boolean;
}

/**
 * Replay playback state captured while offline. The server compares each
 * record's recorded_at against what it already has and keeps the newer
 * one, so replaying stale data can never clobber progress made on another
 * device in the meantime.
 */
export async function replayOffline(userId: string, opts: ReplayOptions): Promise<ReplayResult> {
  const result: ReplayResult = { cleared: [], applied: [], incomplete: false };
  let entries;
  try {
    entries = (await db.getAllSync()).filter((e) => e.userId === userId && !e.synced);
  } catch {
    return result;
  }
  for (const entry of entries) {
    if (entry.key === 'playbackState' && opts.skipState?.()) continue;
    const body = replayBody(entry, opts.device);
    if (!body) {
      await db.markSynced(entry.key, entry.recordedAt).catch(() => false);
      continue;
    }
    let data: PlaybackUpdateResponse;
    try {
      data = await opts.post(body);
    } catch (err) {
      if (err instanceof ApiError) {
        // Track deleted / bad record: drop it. Anything else (auth, server
        // error) stays queued for a later retry.
        if (isPermanentReplayFailure(err.status)) await db.markSynced(entry.key, entry.recordedAt).catch(() => false);
        else result.incomplete = true;
        continue;
      }
      // Still offline or transient failure: retried on the next 'online'
      // event, page load, or successful request.
      result.incomplete = true;
      break;
    }
    await db.markSynced(entry.key, entry.recordedAt).catch(() => false);
    if (body.podcast_only) {
      if (data.applied_podcast === false) result.cleared.push(body.track_id);
      else result.applied.push({ trackId: body.track_id, recordedAt: entry.recordedAt });
    }
  }
  return result;
}
