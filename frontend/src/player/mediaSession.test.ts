import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PlayableTrack } from './context';
import {
  keepMediaHandlers, refreshMediaHandlers, RENEW_GAP_MS, renewMediaHandlers, RENEWALS_MS, setListenerHandlers, setMediaHandlers,
  updateMediaMetadata,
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

  it('are a guest\'s to press only when they may', () => {
    const play = vi.fn();
    const pause = vi.fn();
    const press = (action: MediaSessionAction) => handlersSet.get(action)!({ action });
    setListenerHandlers(play);
    updateMediaMetadata(track('audiobook'), null);
    press('play');
    press('pause');
    expect(play).toHaveBeenCalledTimes(1);
    expect(handlersSet.get('seekforward')).toBeNull();

    setListenerHandlers(play, { ...h, play, pause });
    // Setting them again for another track keeps them.
    updateMediaMetadata({ ...track('audiobook'), id: 2 }, null);
    press('pause');
    expect(pause).toHaveBeenCalledTimes(1);
    press('seekforward');
    expect(h.seekBy).toHaveBeenCalledWith(15);

    setListenerHandlers(null);
    expect(handlersSet.get('pause')).toBeNull();
    setMediaHandlers(h);
    expect(handlersSet.get('pause')).toBeNull();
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

  describe('on iOS', () => {
    // What WebKit does (see refreshMediaHandlers): gathers changes, and only
    // registers buttons for another set of actions than the last time.
    let seekable: boolean;
    let buttons: string[];
    let last: string;
    let update: ReturnType<typeof setTimeout> | undefined;
    const actions = new Set<string>();

    beforeEach(() => {
      vi.useFakeTimers();
      setMediaHandlers(null);
      actions.clear();
      seekable = false;
      buttons = [];
      last = '';
      update = undefined;
      navigator.mediaSession.setActionHandler = (action, fn) => {
        if (fn) actions.add(action);
        else actions.delete(action);
        update ??= setTimeout(() => {
          update = undefined;
          const now = [...actions].sort().join();
          if (now === last) return;
          last = now;
          buttons = [...actions].filter((a) => seekable || !a.startsWith('seek')).sort();
        }, 20);
      };
      setMediaHandlers(h);
      updateMediaMetadata(track('audiobook'), null);
      vi.advanceTimersByTime(1000);
    });
    afterEach(() => {
      setMediaHandlers(null);
      vi.useRealTimers();
    });

    const skipButtons = ['seekbackward', 'seekforward', 'seekto'];

    it('has the skip buttons once the audio plays', () => {
      expect(buttons).toEqual([]);
      seekable = true;
      setMediaHandlers(h);
      vi.advanceTimersByTime(1000);
      expect(buttons).toEqual([]); // the same handlers again are not enough
      renewMediaHandlers();
      vi.advanceTimersByTime(1000);
      expect(buttons).toEqual(skipButtons);
    });

    /** Playback goes on for `ms`, with a timeupdate every 250 ms. */
    const play = (ms: number) => {
      for (let t = 0; t < ms; t += 250) {
        vi.advanceTimersByTime(250);
        keepMediaHandlers();
      }
    };

    it.each([800, 3000, 7000])('gets them soon after iOS is ready, %i ms into playback', (ready) => {
      renewMediaHandlers();
      play(ready);
      expect(buttons).toEqual([]);
      seekable = true;
      play(Math.max(2000, ready + 1000));
      expect(buttons).toEqual(skipButtons);
    });

    it('goes on now and then, for when iOS loses them later', () => {
      seekable = true;
      renewMediaHandlers();
      play(120_000);
      buttons = [];
      play(RENEWALS_MS[RENEWALS_MS.length - 1] + 1000);
      expect(buttons).toEqual(skipButtons);
    });

    it('never puts the scrubber back after the player is gone', () => {
      renewMediaHandlers();
      vi.advanceTimersByTime(RENEW_GAP_MS + 1);
      setMediaHandlers(null);
      vi.advanceTimersByTime(5000);
      expect(actions.size).toBe(0);
    });
  });
});
