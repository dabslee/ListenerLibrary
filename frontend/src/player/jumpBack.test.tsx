// The seek bar and the way back after a jump, with the real player.

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import type { BookPlace } from '../api/types';
import { AuthProvider } from '../auth/AuthContext';
import { PageCoverContext } from '../lib/pageCover';
import FocusPlayerPage from '../pages/FocusPlayerPage';
import { usePlayer, type PlayableTrack, type PlayerApi } from './context';
import { endJumpBack, getJumpBack, OFFER_MS, offerJumpBack } from './jumpBack';
import PlayerBar from './PlayerBar';
import { PlayerProvider } from './PlayerProvider';
import { forgetPlayerText } from './playerText';
import { getScrub } from './scrub';

/** Others in every test: this device remembers where it was in each. */
let chapters: PlayableTrack[];
let firstId = 0;
let friends: BookPlace[];
const segments = [0, 1, 2, 3].map((i) => ({ start: i * 50, end: i * 50 + 50, text: `line ${i}` }));
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } });

let player: PlayerApi;
/** The element's playhead. */
let time = 0;

function Probe() {
  player = usePlayer();
  return null;
}

beforeEach(() => {
  time = 0;
  friends = [];
  firstId += 10;
  chapters = ['One', 'Two', 'Three'].map((name, i) => ({
    id: firstId + i, name, artist: null, type: 'audiobook', duration: 200, icon_url: null, stream_url: `/track/${firstId + i}/stream/`,
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.startsWith('/api/session/')) return json({ authenticated: true, user: { id: 1, username: 'me' } });
      if (url.startsWith('/api/playback/')) return json({ status: 'success', state: null, server_time_ms: Date.now() });
      if (url.includes('/transcript/segments/')) return json({ status: 'success', transcript: segments });
      if (url.endsWith('/friends/')) return json({ shown: true, people: friends });
      if (url.endsWith('/ebook/sync/')) return json({ id: null, tracks: [], waiting: [] });
      return json({ items: chapters });
    }),
  );
  const proto = window.HTMLMediaElement.prototype;
  vi.spyOn(proto, 'load').mockImplementation(() => {});
  vi.spyOn(proto, 'readyState', 'get').mockReturnValue(4);
  vi.spyOn(proto, 'currentTime', 'get').mockImplementation(() => time);
  vi.spyOn(proto, 'currentTime', 'set').mockImplementation((v) => void (time = v));
  vi.spyOn(proto, 'play').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: false });
    this.dispatchEvent(new Event('play'));
    return Promise.resolve();
  });
  vi.spyOn(proto, 'pause').mockImplementation(function (this: HTMLMediaElement) {
    Object.defineProperty(this, 'paused', { configurable: true, value: true });
    this.dispatchEvent(new Event('pause'));
  });
  Element.prototype.scrollTo = vi.fn() as never;
});

afterEach(() => {
  cleanup();
  endJumpBack();
  forgetPlayerText();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const audio = () => document.getElementById('audio-player') as HTMLAudioElement;
const seekBar = () => document.getElementById('seek-bar') as HTMLInputElement;
const active = () => document.querySelector('.transcript-line.active')?.textContent;
const back = () => screen.queryByRole('button', { name: /^Back to/ });
const playTo = (seconds: number) =>
  act(() => {
    time = seconds;
    audio().dispatchEvent(new Event('timeupdate'));
  });
const dragTo = (seconds: number) => fireEvent.input(seekBar(), { target: { value: String(seconds) } });
const scrub = (seconds: number) => {
  dragTo(seconds);
  fireEvent.pointerUp(seekBar());
};

/** A book playing its first chapter, 60 seconds in. */
async function open(page: 'focus' | 'bar' = 'focus') {
  const app = (covered: boolean) => (
    <MemoryRouter>
      <AuthProvider>
        <PlayerProvider>
          <Probe />
          <PageCoverContext value={covered}>
            {covered && <FocusPlayerPage />}
            <PlayerBar />
          </PageCoverContext>
        </PlayerProvider>
      </AuthProvider>
    </MemoryRouter>
  );
  const view = render(app(page === 'focus'));
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(1));
  act(() => player.playPlaylist({ id: firstId, name: 'Book' }, chapters, 0));
  await act(async () => {});
  if (page === 'focus') await waitFor(() => expect(active()).toBe('line 0'));
  playTo(60);
  return { view, cover: (covered: boolean) => view.rerender(app(covered)) };
}

describe('friends by the seek bar', () => {
  it('are those in the same track, with how far apart they are and a way there and back', async () => {
    const friend = (id: number, username: string, chapter: number, position: number): BookPlace => ({
      id, username, avatar_url: null, avatar_color: '#1a6fb0', status: 'started', chapter, chapter_count: 3,
      track_id: firstId + chapter - 1, position, elapsed: (chapter - 1) * 200 + position, duration: 600,
    });
    friends = [friend(2, 'ann', 1, 150), friend(3, 'ben', 2, 10)];
    await open();
    const marker = await screen.findByRole('button', { name: 'ann: Segment 1 of 3 · 8 min left, 2 min ahead of you' });
    expect(screen.queryByRole('button', { name: /^ben/ })).toBeNull();
    expect(marker.parentElement!.style.left).toBe('75%');
    playTo(149);
    expect(marker.getAttribute('aria-label')).toContain('Same place as you');
    playTo(180);
    expect(marker.getAttribute('aria-label')).toContain('30 sec behind you');
    fireEvent.click(marker);
    fireEvent.click(await screen.findByRole('button', { name: 'Jump to where ann is' }));
    expect(time).toBe(150);
    expect(back()!.textContent).toBe('Back to 3:00');
    // The next one starts: ben is there.
    act(() => player.jumpTo(1));
    expect(await screen.findByRole('button', { name: /^ben: / })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^ann/ })).toBeNull();
  });
});

describe('the seek bar', () => {
  it('takes the transcript along, which stays there when it is let go', async () => {
    await open();
    expect(active()).toBe('line 1');
    dragTo(160);
    expect(active()).toBe('line 3');
    expect(time).toBe(60);
    // Playing on meanwhile changes nothing.
    playTo(61);
    expect(active()).toBe('line 3');
    const old = screen.getByText('line 1');
    const seen: string[] = [];
    const observer = new MutationObserver(() => seen.push(old.className));
    observer.observe(old, { attributes: true });
    fireEvent.pointerUp(seekBar());
    await act(async () => {});
    observer.disconnect();
    expect(time).toBe(160);
    expect(getScrub()).toBeNull();
    expect(active()).toBe('line 3');
    expect(seen).toEqual([]);
  });

  it('goes back when the drag is cancelled, and with a track that changes or a bar that goes', async () => {
    const { view } = await open();
    dragTo(160);
    fireEvent.pointerCancel(seekBar());
    expect([getScrub(), time, active()]).toEqual([null, 60, 'line 1']);
    dragTo(160);
    act(() => player.next());
    await act(async () => {});
    expect(getScrub()).toBeNull();
    fireEvent.pointerUp(seekBar());
    expect(time).toBe(0);
    expect(getJumpBack()).toBeNull();
    dragTo(160);
    view.unmount();
    expect(getScrub()).toBeNull();
  });

  it('scrubs with the arrow keys, and jumps when they are let go', async () => {
    await open();
    for (let i = 0; i < 10; i++) fireEvent.keyDown(seekBar(), { key: 'ArrowRight' });
    expect(document.getElementById('current-time')?.textContent).toBe('1:50');
    expect([time, active()]).toEqual([60, 'line 2']);
    fireEvent.keyUp(seekBar(), { key: 'ArrowRight' });
    expect([time, active()]).toEqual([110, 'line 2']);
    expect(getJumpBack()?.point).toMatchObject({ trackId: firstId, position: 60 });
    for (let i = 0; i < 40; i++) fireEvent.keyDown(seekBar(), { key: 'ArrowLeft' });
    fireEvent.blur(seekBar());
    expect(time).toBe(0);
  });
});

describe('the way back', () => {
  it('leads to where the drag began, without playing or pausing', async () => {
    await open();
    act(() => player.pause());
    dragTo(100);
    playTo(63);
    scrub(160);
    fireEvent.click(back()!);
    expect(time).toBe(60);
    expect(player.isPlaying).toBe(false);
    expect(back()).toBeNull();
    expect(getJumpBack()).toBeNull();
  });

  it('is not offered for a small step, and is offered for a line', async () => {
    await open();
    scrub(64);
    expect(back()).toBeNull();
    fireEvent.click(screen.getByText('line 0'));
    expect(back()!.textContent).toBe('Back to 1:04');
    expect(time).toBe(0);
  });

  it('leaves a shuffled playlist in its order', async () => {
    chapters = chapters.map((c) => ({ ...c, type: 'song' as const }));
    await open();
    act(() => player.toggleShuffle());
    const order = player.queue.map((t) => t.id);
    act(() => offerJumpBack({ kind: 'audio', trackId: firstId, position: 60 }));
    act(() => player.jumpTo(order.findIndex((id) => id !== firstId)));
    fireEvent.click(back()!);
    expect(player.currentTrack?.id).toBe(firstId);
    expect(time).toBe(60);
    expect(player.queue.map((t) => t.id)).toEqual(order);
    expect(player.shuffle).toBe(true);
  });

  it('is offered for another chapter, but not for a step with an arrow key', async () => {
    await open();
    fireEvent.keyDown(seekBar(), { key: 'ArrowRight' });
    fireEvent.keyUp(seekBar(), { key: 'ArrowRight' });
    expect([time, back()]).toEqual([65, null]);
    fireEvent.click(screen.getByRole('tab', { name: 'Segments' }));
    fireEvent.click(screen.getByRole('button', { name: /Two/ }));
    expect(player.currentTrack?.name).toBe('Two');
    expect(back()!.textContent).toBe('Back to One· 1:05');
  });

  it('survives the next chapter starting, and leads back to the one before', async () => {
    await open();
    scrub(200);
    act(() => void audio().dispatchEvent(new Event('ended')));
    expect(player.currentTrack?.name).toBe('Two');
    expect(back()!.textContent).toBe('Back to One· 1:00');
    fireEvent.click(back()!);
    await act(async () => {});
    expect([player.currentTrack?.name, time]).toEqual(['One', 60]);
    expect(getJumpBack()).toBeNull();
  });

  it('ends when something else is started', async () => {
    await open();
    scrub(160);
    act(() => player.playTrack({ ...chapters[0], id: firstId + 9 }));
    expect(back()).toBeNull();
    expect(getJumpBack()).toBeNull();
  });

  it('goes away after a while, which starts over when it is offered again', async () => {
    await open();
    vi.useFakeTimers();
    scrub(160);
    act(() => void vi.advanceTimersByTime(OFFER_MS - 1000));
    scrub(20);
    act(() => void vi.advanceTimersByTime(OFFER_MS - 1000));
    // Still to where it was at first.
    expect(back()!.textContent).toBe('Back to 1:00');
    act(() => void vi.advanceTimersByTime(1000));
    expect(back()).toBeNull();
  });

  it('waits while the pointer or the focus is on it', async () => {
    await open();
    vi.useFakeTimers();
    scrub(160);
    fireEvent.pointerEnter(back()!.parentElement!);
    act(() => void vi.advanceTimersByTime(OFFER_MS * 2));
    act(() => back()!.focus());
    fireEvent.pointerLeave(back()!.parentElement!);
    act(() => void vi.advanceTimersByTime(OFFER_MS * 2));
    expect(back()).toBeTruthy();
    act(() => back()!.blur());
    act(() => void vi.advanceTimersByTime(OFFER_MS));
    expect(back()).toBeNull();
  });

  it('can be dismissed, and gives the focus back', async () => {
    await open();
    seekBar().focus();
    scrub(160);
    const dismiss = screen.getByRole('button', { name: 'Dismiss' });
    dismiss.focus();
    fireEvent.click(dismiss);
    expect(back()).toBeNull();
    expect(time).toBe(160);
    expect(document.activeElement).toBe(seekBar());
  });

  it('is in the full-screen player, or above the bar when that is closed', async () => {
    const { cover } = await open();
    scrub(160);
    expect(screen.getAllByRole('button', { name: /^Back to/ })).toHaveLength(1);
    expect(back()!.closest('.focus-sheet')).toBeTruthy();
    cover(false);
    expect(back()!.closest('.player-bar')).toBeTruthy();
  });

  it('leads to a page of the e-reader', async () => {
    await open('bar');
    const go = vi.fn();
    act(() => offerJumpBack({ kind: 'page', label: 'page 12', go }));
    fireEvent.click(screen.getByRole('button', { name: 'Back to page 12' }));
    expect(go).toHaveBeenCalledTimes(1);
    expect(back()).toBeNull();
  });
});
