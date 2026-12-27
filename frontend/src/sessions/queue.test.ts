import { describe, expect, it } from 'vitest';
import type { QueuedTrack, SessionQueue } from '../api/types';
import { listFor } from './queue';

const track = (id: number, type: QueuedTrack['type'] = 'song'): QueuedTrack => ({ id, name: `Track ${id}`, artist: null, type, duration: 100, icon_url: null });
const playing = (id: number) => ({ ...track(id), stream_url: `/track/${id}/stream/` });
const answer = (more: Partial<SessionQueue> = {}): SessionQueue => ({ track_id: 1, up_next: [], rest: [track(2), track(3)], chapters: null, ...more });
const ids = (list: ReturnType<typeof listFor>) => [list.queue.map((t) => t.id), list.queueIndex, list.upNext.map((t) => t.id)];

describe('listFor', () => {
  it('has only what plays until the rest is known', () => {
    expect(ids(listFor(null, answer()))).toEqual([[], -1, []]);
    expect(ids(listFor(playing(1), null))).toEqual([[1], 0, []]);
    expect(ids(listFor(playing(1), answer({ up_next: [track(9)] })))).toEqual([[1, 2, 3], 0, [9]]);
  });

  it('does not list a track as next that the guest already hears', () => {
    expect(ids(listFor(playing(2), answer()))).toEqual([[2, 3], 0, []]);
    expect(ids(listFor(playing(9), answer({ up_next: [track(9), track(2)] })))).toEqual([[9, 2, 3], 0, [2]]);
    // Queued a second time.
    expect(ids(listFor(playing(1), answer({ up_next: [track(1)] })))).toEqual([[1, 2, 3], 0, [1]]);
  });

  it('has the whole book, unless something else plays', () => {
    const chapters = [1, 2, 3].map((id) => track(id, 'audiobook'));
    const list = listFor(playing(1), answer({ chapters }));
    expect([ids(list), list.hasChapters]).toEqual([[[1, 2, 3], 0, []], true]);
    // Already at the next one, and at the last one.
    expect(ids(listFor(playing(2), answer({ chapters })))).toEqual([[1, 2, 3], 1, []]);
    expect(ids(listFor(playing(3), answer({ track_id: 3, rest: [], chapters })))).toEqual([[1, 2, 3], 2, []]);
    expect(listFor(playing(9), answer({ track_id: 9, chapters }))).toMatchObject({ hasChapters: false, queueIndex: 0 });
  });

  it('goes on where the host does after a chapter that was queued by hand', () => {
    const chapters = [1, 2, 3, 4, 5].map((id) => track(id, 'audiobook'));
    const list = listFor(playing(5), answer({ track_id: 5, rest: chapters.slice(2), chapters }));
    expect([ids(list), list.hasChapters]).toEqual([[[1, 2, 3, 4, 5], 1, []], true]);
  });

  it('keeps the order of a shuffled playlist', () => {
    const chapters = [1, 2, 3, 4].map((id) => track(id));
    const list = listFor(playing(2), answer({ track_id: 2, rest: [track(4), track(1)], chapters }));
    expect([ids(list), list.hasChapters]).toEqual([[[2, 4, 1], 0, []], false]);
  });
});
