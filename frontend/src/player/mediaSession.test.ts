import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayableTrack } from './context';
import {
  keepMediaHandlers, MEDIA_HANDLER_REFRESH_MS, refreshMediaHandlers, setMediaHandlers, updateMediaMetadata,
  type MediaHandlers,
} from './mediaSession';

const handlersSet = new Map<string, ((details: MediaSessionActionDetails) => void) | null>();
const order: string[] = [];

function track(type: 'song' | 'podcast' | 'audiobook'): PlayableTrack {
  return { id: 1, name: 'T', artist: 'A', type, duration: 60, icon_url: null, stream_url: '/track/1/stream/' };
}

const h: MediaHandlers = { seekBy: vi.fn(), seekTo: vi.fn(), previous: vi.fn(), next: vi.fn() };

beforeEach(() => {
  handlersSet.clear();
  order.length = 0;
  Object.defineProperty(navigator, 'mediaSession', {
    configurable: true,
    value: {
      metadata: null,
      playbackState: 'none',
      setActionHandler: (action: string, fn: ((d: MediaSessionActionDetails) => void) | null) => {
        handlersSet.set(action, fn);
        order.push(action);
      },
    },
  });
  setMediaHandlers(h);
});
afterEach(() => {
  setMediaHandlers(null);
  delete (navigator as unknown as Record<string, unknown>).mediaSession;
  vi.clearAllMocks();
});

describe('lock-screen controls', () => {
  it('give songs previous/next track buttons', () => {
    updateMediaMetadata(track('song'), null);
    handlersSet.get('nexttrack')!({ action: 'nexttrack' });
    expect(h.next).toHaveBeenCalled();
    expect(handlersSet.get('previoustrack')).toBeTypeOf('function');
  });

  it('give podcasts skip buttons instead (no track handlers), and switch back for songs', () => {
    updateMediaMetadata(track('podcast'), null);
    expect(handlersSet.get('previoustrack')).toBeNull();
    expect(handlersSet.get('nexttrack')).toBeNull();
    handlersSet.get('seekbackward')!({ action: 'seekbackward' });
    expect(h.seekBy).toHaveBeenCalledWith(-15);
    handlersSet.get('seekforward')!({ action: 'seekforward', seekOffset: 10 });
    expect(h.seekBy).toHaveBeenCalledWith(10);

    updateMediaMetadata(track('song'), null);
    expect(handlersSet.get('nexttrack')).toBeTypeOf('function');
  });

  it('keep podcast skip buttons when handlers are reinstalled', () => {
    updateMediaMetadata(track('podcast'), null);
    setMediaHandlers(h);
    expect(handlersSet.get('nexttrack')).toBeNull();
  });

  it('registers every handler again when refreshed (iOS drops ones set before playback)', () => {
    updateMediaMetadata(track('podcast'), null);
    handlersSet.clear();
    refreshMediaHandlers();
    expect([...handlersSet.keys()].sort()).toEqual(
      ['nexttrack', 'pause', 'play', 'previoustrack', 'seekbackward', 'seekforward', 'seekto'],
    );
    expect(handlersSet.get('seekforward')).toBeTypeOf('function');
    expect(handlersSet.get('nexttrack')).toBeNull();
  });

  it('give audiobooks the 15-second skip buttons too', () => {
    updateMediaMetadata(track('audiobook'), null);
    expect(handlersSet.get('nexttrack')).toBeNull();
    handlersSet.get('seekforward')!({ action: 'seekforward' });
    expect(h.seekBy).toHaveBeenCalledWith(15);
  });

  it('register the skip handlers again with every new track, not just the track buttons', () => {
    updateMediaMetadata(track('podcast'), null);
    handlersSet.clear();
    updateMediaMetadata({ ...track('podcast'), id: 2 }, null);
    expect(handlersSet.get('seekbackward')).toBeTypeOf('function');
    expect(handlersSet.get('seekforward')).toBeTypeOf('function');
    expect(handlersSet.get('seekto')).toBeTypeOf('function');
  });

  it('register the skip pair after the track buttons', () => {
    order.length = 0;
    updateMediaMetadata(track('podcast'), null);
    expect(order.indexOf('seekforward')).toBeGreaterThan(order.indexOf('nexttrack'));
  });

  it('keepMediaHandlers registers again at most every few seconds', () => {
    const start = Date.now();
    refreshMediaHandlers();
    handlersSet.clear();
    keepMediaHandlers(start + 1000);
    expect(handlersSet.size).toBe(0);
    keepMediaHandlers(start + MEDIA_HANDLER_REFRESH_MS + 1);
    expect(handlersSet.get('seekforward')).toBeTypeOf('function');
  });
});
