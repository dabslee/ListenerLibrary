import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as endpoints from '../../api/endpoints';
import type { EbookTrackStatus } from '../../api/types';
import EbookModal from './EbookModal';

vi.mock('../../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api/endpoints')>()),
  getEbook: vi.fn(),
}));
vi.mock('../Toasts', () => ({ useToast: () => vi.fn() }));

const answer = (...statuses: EbookTrackStatus[]) =>
  vi.mocked(endpoints.getEbook).mockResolvedValue({
    ebook: { id: 7, title: 'Rain', author: '', file_size: 1, tracks: statuses.map((status, i) => ({ track_id: i, status })) },
  });
const open = async () => {
  render(<EbookModal playlist={{ id: 1, name: 'Rain' }} onHide={() => {}} onChange={() => {}} />);
  await act(() => vi.advanceTimersByTimeAsync(0));
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it('asks if it is the right book when none of the audio is in it', async () => {
  answer('unmatched', 'unmatched');
  await open();
  expect(screen.getByText(/None of the audio was found/)).toBeTruthy();
  cleanup();
  answer('ready', 'unmatched');
  await open();
  expect(screen.queryByText(/None of the audio was found/)).toBeNull();
  expect(screen.getByText(/such as credits/)).toBeTruthy();
});

it('links to the EPUB', async () => {
  answer('ready');
  await open();
  expect(screen.getByRole('button', { name: /Download EPUB/ }).getAttribute('href')).toBe('/ebook/7/download/');
});

it('asks again soon while tracks are being lined up, and then stops', async () => {
  answer('ready', 'aligning');
  await open();
  expect(screen.getByText(/being lined up/)).toBeTruthy();
  answer('ready', 'ready');
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(screen.queryByText(/being lined up/)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(60_000));
  expect(endpoints.getEbook).toHaveBeenCalledTimes(2);
});
