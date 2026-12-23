import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveNext } from './nextUrl';
import { isRowActivationKey } from './rowKeys';
import { usePolling } from './usePolling';

const ORIGIN = 'https://ll.example';

describe('resolveNext', () => {
  it('follows same-site SPA paths, keeping query and hash', () => {
    expect(resolveNext('/playlists/3/?search=a%20b#x', ORIGIN)).toEqual({ kind: 'spa', path: '/playlists/3/?search=a%20b#x' });
    expect(resolveNext('/', ORIGIN)).toEqual({ kind: 'spa', path: '/' });
  });

  it('falls back to home for missing, absolute or protocol-relative values', () => {
    for (const next of [null, undefined, '', 'playlists/', 'https://evil.com/', '//evil.com', 'javascript:alert(1)']) {
      expect(resolveNext(next, ORIGIN)).toEqual({ kind: 'spa', path: '/' });
    }
  });

  it('rejects paths the URL parser would resolve to another origin', () => {
    // Each of these resolves to https://evil.com/ under WHATWG parsing.
    for (const next of ['/\\evil.com', '/\\\\evil.com', '/\t/evil.com', '/\n/evil.com', '/\r//evil.com']) {
      expect(new URL(next, ORIGIN).origin).not.toBe(ORIGIN);
      expect(resolveNext(next, ORIGIN)).toEqual({ kind: 'spa', path: '/' });
    }
  });

  it('never yields a path that starts with two slashes', () => {
    expect(resolveNext('/.//evil.com', ORIGIN)).toEqual({ kind: 'spa', path: '/' });
    expect(resolveNext('/%2F/evil', ORIGIN)).toEqual({ kind: 'spa', path: '/%2F/evil' });
    // A file-like path is Django's (as in its SPA catch-all), and stays on this origin.
    expect(resolveNext('/%2F/evil.com', ORIGIN)).toEqual({ kind: 'server', href: ORIGIN + '/%2F/evil.com' });
  });

  it('sends Django-served URLs to a full page load', () => {
    for (const path of [
      '/track/5/download/',
      '/track/5/stream/',
      '/track/12/transcript/export/?format=srt',
      '/ebook/3/download/',
      '/accounts/password_change/',
      '/admin/',
      '/media/icons/a.png',
    ]) {
      expect(resolveNext(path, ORIGIN)).toEqual({ kind: 'server', href: ORIGIN + path });
    }
  });

  it('keeps SPA routes that merely look similar client-side', () => {
    expect(resolveNext('/track/5/edit/', ORIGIN)).toEqual({ kind: 'spa', path: '/track/5/edit/' });
    expect(resolveNext('/accountsx/', ORIGIN)).toEqual({ kind: 'spa', path: '/accountsx/' });
  });
});

describe('isRowActivationKey', () => {
  it('plays a focused row on Enter but leaves Space to the global play/pause shortcut', () => {
    expect(isRowActivationKey({ key: 'Enter' })).toBe(true);
    expect(isRowActivationKey({ key: ' ' })).toBe(false);
  });
});

describe('usePolling', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function deferred<T>() {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
  }

  it('drops a poll that started before a local change', async () => {
    const pending = deferred<string>();
    const fetch = vi.fn(() => pending.promise);
    const apply = vi.fn();
    const { result } = renderHook(() => usePolling(true, 5000, fetch, apply));

    await act(async () => vi.advanceTimersByTime(5000));
    expect(fetch).toHaveBeenCalledTimes(1);
    act(() => result.current()); // e.g. the user cancelled the transcription
    await act(async () => pending.resolve('processing (stale)'));
    expect(apply).not.toHaveBeenCalled();
  });

  it('applies polls that started after the local change', async () => {
    const fetch = vi.fn(() => Promise.resolve('fresh'));
    const apply = vi.fn();
    const { result } = renderHook(() => usePolling(true, 5000, fetch, apply));
    act(() => result.current());
    await act(async () => vi.advanceTimersByTime(5000));
    expect(apply).toHaveBeenCalledWith('fresh');
  });

  it('skips ticks while a poll is still in flight', async () => {
    const pending = deferred<string>();
    const fetch = vi.fn(() => pending.promise);
    const apply = vi.fn();
    renderHook(() => usePolling(true, 5000, fetch, apply));
    await act(async () => vi.advanceTimersByTime(15000));
    expect(fetch).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve('done'));
    expect(apply).toHaveBeenCalledWith('done');
    await act(async () => vi.advanceTimersByTime(5000));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not poll while disabled, and drops answers after it stops', async () => {
    const pending = deferred<string>();
    const fetch = vi.fn(() => pending.promise);
    const apply = vi.fn();
    const { rerender } = renderHook(({ on }) => usePolling(on, 5000, fetch, apply), { initialProps: { on: false } });
    await act(async () => vi.advanceTimersByTime(10000));
    expect(fetch).not.toHaveBeenCalled();
    rerender({ on: true });
    await act(async () => vi.advanceTimersByTime(5000));
    rerender({ on: false });
    await act(async () => pending.resolve('late'));
    expect(apply).not.toHaveBeenCalled();
  });
});
