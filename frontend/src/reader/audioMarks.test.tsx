import { act, cleanup, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '../api/client';
import type { EbookSync } from '../api/types';
import { ToastProvider } from '../components/Toasts';
import { audioMarks, useAudioMarks } from './audioMarks';

const mocks = vi.hoisted(() => ({ listBookmarks: vi.fn(), deleteBookmark: vi.fn() }));
vi.mock('../api/endpoints', () => mocks);

const sync: EbookSync = { id: 1, tracks: [{ track_id: 1, cues: [[2, 5], [3, 10]] }], waiting: [2] };
const bookmark = (id: number, track: number | null, position: number) => ({ id, name: `B${id}`, track: track === null ? null : { id: track, name: 'T' }, position, playlist: null, shuffle: false });
const text = { sentences: ['Zero.', 'One.', 'Two.', 'Three.'], before: [] };

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

it('puts them at the sentence that is read then', () => {
  const marks = audioMarks([bookmark(1, 1, 12), bookmark(2, 1, 0), bookmark(3, 2, 5), bookmark(4, null, 5)], sync, text);
  expect(marks.map((m) => [m.id, m.start, m.text, m.note])).toEqual([['audio-1', [3, 0], 'Three.', 'B1'], ['audio-2', [2, 0], 'Two.', 'B2']]);
  expect(audioMarks([bookmark(1, 1, 7.5), bookmark(1, 1, 0), bookmark(1, 1, 12)], sync, text).map((m) => m.share)).toEqual([0.5, 0, 0]);
  expect(audioMarks([bookmark(1, 1, 12)], sync, null)[0].text).toBe('');
});

it('asks again when back online, and does not bring back what was deleted meanwhile', async () => {
  mocks.listBookmarks.mockRejectedValueOnce(new Error('offline'));
  mocks.deleteBookmark.mockResolvedValue({});
  const { result } = renderHook(() => useAudioMarks(sync, text), { wrapper: ToastProvider });
  const ids = () => result.current.marks.map((m) => m.audio!.id);
  await act(async () => {});
  expect(ids()).toEqual([]);
  const [first, second] = [bookmark(1, 1, 5), bookmark(2, 1, 10)];
  mocks.listBookmarks.mockResolvedValueOnce([first, second]);
  await act(async () => window.dispatchEvent(new Event('online')));
  expect(ids()).toEqual([1, 2]);
  let answer!: (list: unknown) => void;
  mocks.listBookmarks.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  await act(async () => result.current.remove(first));
  await act(async () => answer([first, second]));
  expect(ids()).toEqual([2]);
});

it('brings back one that could not be deleted', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const [first, second] = [bookmark(1, 1, 5), bookmark(2, 1, 10)];
  mocks.listBookmarks.mockResolvedValue([first, second]);
  const { result } = renderHook(() => useAudioMarks(sync, text), { wrapper: ToastProvider });
  const ids = () => result.current.marks.map((m) => m.audio!.id);
  await waitFor(() => expect(ids()).toEqual([1, 2]));
  mocks.deleteBookmark.mockRejectedValueOnce(new ApiError(404, 'Not found'));
  await act(async () => result.current.remove(first));
  expect(ids()).toEqual([2]);
  mocks.deleteBookmark.mockRejectedValueOnce(new Error('offline'));
  act(() => result.current.remove(second));
  expect(ids()).toEqual([]);
  await waitFor(() => expect(ids()).toEqual([2]));
  screen.getByText("Couldn't delete the bookmark. Try again.");
});
