import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as db from './db';

afterEach(() => vi.restoreAllMocks());

describe('changeTracks', () => {
  it('changes, deletes or leaves each track', async () => {
    const base = { artist: null, icon_url: null, type: 'song' as const, duration: 1 };
    for (const id of [1, 2, 3]) {
      await db.putTrack({ ...base, id, name: `T${id}`, stream_url: `/track/${id}/stream/`, key: `k${id}` });
      await db.putAudio(`k${id}`, new Blob(['x']), 'audio/mpeg');
    }
    await db.changeTracks((t) => (t.id === 1 ? { ...t, users: [7] } : t.id === 2 ? null : undefined));
    expect((await db.getTracks()).map((t) => [t.id, t.users])).toEqual([[1, [7]], [3, undefined]]);
    expect(await db.getAudio('k2')).toBeUndefined();
    expect(await db.getAudio('k3')).toBeDefined();
  });
});

describe('writes', () => {
  it('are done once they are stored', async () => {
    await db.putAudio('a', new Blob(['x']), 'audio/mpeg');
    expect((await db.getAudio('a'))?.contentType).toBe('audio/mpeg');
  });

  it('fail when the browser is out of space, which it only says at the end', async () => {
    const put = IDBObjectStore.prototype.put;
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (this: IDBObjectStore, value: unknown) {
      const request = put.call(this, value);
      request.addEventListener('success', () => this.transaction.abort());
      return request;
    });
    await expect(db.putAudio('b', new Blob(['x']), 'audio/mpeg')).rejects.toThrow();
    expect(await db.getAudio('b')).toBeUndefined();
  });
});
