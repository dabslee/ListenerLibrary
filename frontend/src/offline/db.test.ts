import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as db from './db';

afterEach(() => vi.restoreAllMocks());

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
