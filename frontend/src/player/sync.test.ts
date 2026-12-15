import { describe, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { PlaybackUpdate, PlaybackUpdateResponse } from '../api/types';
import * as db from '../offline/db';
import type { PlayableTrack } from './context';
import { markCaptureSynced, readLocal, replayOffline, stateBody, writeCapture, type Capture } from './sync';

// Each test uses its own user id: the IndexedDB connection is shared.
let nextUser = 1;
const newUser = () => `user-${nextUser++}`;

const podcast: PlayableTrack = {
  id: 7,
  name: 'Episode',
  artist: 'Host',
  type: 'podcast',
  duration: 3600,
  icon_url: null,
  stream_url: '/track/7/stream/',
};

const capture = (extra: Partial<Capture> = {}): Capture => ({
  track: podcast,
  position: 120,
  playlist: { id: 3, name: 'Shows' },
  shuffle: false,
  isPlaying: true,
  recordedAt: 1_000,
  ...extra,
});

const device = { device_id: 'dev', device_name: 'Chrome on Windows' };

const ok = (applied_podcast = true): PlaybackUpdateResponse => ({
  status: 'success',
  applied_state: true,
  applied_podcast,
  state: null,
  server_time_ms: 0,
});

describe('local capture', () => {
  it('writes the playback state and podcast progress, read back as overrides', async () => {
    const user = newUser();
    expect(await writeCapture(user, capture())).toBe(true);
    const local = await readLocal(user);
    expect(local.state).toMatchObject({ key: 'playbackState', userId: user, position: 120, recordedAt: 1_000, synced: false });
    expect(local.state?.track).toMatchObject({ id: 7, stream_url: '/track/7/stream/', type: 'podcast' });
    expect(local.podcastOverrides.get(7)).toBe(120);
  });

  it('stops overriding once synced', async () => {
    const user = newUser();
    const c = capture();
    await writeCapture(user, c);
    await markCaptureSynced(c, 'all');
    const local = await readLocal(user);
    expect(local.state?.synced).toBe(true);
    expect(local.podcastOverrides.size).toBe(0);
  });

  it('builds the live POST body', () => {
    expect(stateBody(capture(), device)).toEqual({
      track_id: 7,
      position: 120,
      playlist_id: 3,
      shuffle: false,
      is_playing: true,
      recorded_at: 1_000,
      ...device,
    });
  });
});

describe('replayOffline', () => {
  it('replays unsynced records and marks them synced', async () => {
    const user = newUser();
    await writeCapture(user, capture());
    const post = vi.fn(async (_b: PlaybackUpdate) => ok());
    const cleared = await replayOffline(user, { device, post });
    expect(cleared).toEqual([]);
    const bodies = post.mock.calls.map(([b]) => b);
    expect(bodies).toContainEqual({ track_id: 7, position: 120, recorded_at: 1_000, podcast_only: true });
    expect(bodies).toContainEqual(expect.objectContaining({ track_id: 7, is_playing: false, device_id: 'dev' }));
    expect((await db.getAllSync()).filter((r) => r.userId === user).every((r) => r.synced)).toBe(true);
  });

  it('reports podcasts where the cloud was fresher', async () => {
    const user = newUser();
    await writeCapture(user, capture());
    const cleared = await replayOffline(user, { device, post: async (b) => ok(!b.podcast_only) });
    expect(cleared).toEqual([7]);
  });

  it('drops 404s, keeps other failures queued, stops when offline', async () => {
    const user = newUser();
    await writeCapture(user, capture());
    await replayOffline(user, {
      device,
      post: async (b) => {
        throw new ApiError(b.podcast_only ? 404 : 500, 'nope');
      },
    });
    let records = (await db.getAllSync()).filter((r) => r.userId === user);
    expect(records.find((r) => r.key === 'podcast:7')?.synced).toBe(true);
    expect(records.find((r) => r.key === 'playbackState')?.synced).toBe(false);

    const post = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await replayOffline(user, { device, post });
    expect(post).toHaveBeenCalledTimes(1);
    records = (await db.getAllSync()).filter((r) => r.userId === user);
    expect(records.find((r) => r.key === 'playbackState')?.synced).toBe(false);
  });

  it("leaves the playback state queued while asked to skip it, and other users' records alone", async () => {
    const user = newUser();
    const other = newUser();
    // Records are keyed per device, not per user (as before): write the other
    // user's podcast record first, then this user's song state over the
    // shared 'playbackState' key.
    await writeCapture(other, capture({ recordedAt: 2_000 }));
    await writeCapture(user, capture({ track: { ...podcast, type: 'song' } }));
    const post = vi.fn(async (_b: PlaybackUpdate) => ok());
    await replayOffline(user, { device, post, skipState: () => true });
    expect(post).not.toHaveBeenCalled();
  });
});
