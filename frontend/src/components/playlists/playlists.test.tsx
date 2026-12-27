import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { highlightText } from '../../lib/highlight';
import { sortPlaylists } from '../tracks/playlistSort';

const lists = [
  { id: 1, name: 'beta', updated_at: '2026-01-02T00:00:00Z' },
  { id: 2, name: 'Alpha 10', updated_at: '2026-01-01T00:00:00Z' },
  { id: 3, name: 'alpha 9', updated_at: '2026-01-02T00:00:00Z' },
];

describe('playlist sorting', () => {
  it('sorts names case-insensitively with numeric parts', () => {
    expect(sortPlaylists(lists, { key: 'name', dir: 'asc' }).map((p) => p.id)).toEqual([3, 2, 1]);
    expect(sortPlaylists(lists, { key: 'name', dir: 'desc' }).map((p) => p.id)).toEqual([1, 2, 3]);
  });

  it('sorts by modified time, breaking ties by id', () => {
    expect(sortPlaylists(lists, { key: 'updated', dir: 'asc' }).map((p) => p.id)).toEqual([2, 1, 3]);
    expect(sortPlaylists(lists, { key: 'updated', dir: 'desc' }).map((p) => p.id)).toEqual([3, 1, 2]);
  });
});

describe('highlightText', () => {
  it('marks every case-insensitive match', () => {
    const { container } = render(<p>{highlightText('Hello there, hello', 'hello')}</p>);
    expect(Array.from(container.querySelectorAll('mark')).map((m) => m.textContent)).toEqual(['Hello', 'hello']);
    expect(container.textContent).toBe('Hello there, hello');
  });

  it('treats regex characters in the query literally', () => {
    const curly = render(<p>{highlightText('He said \u201cdon\u2019t\u201d twice', '"don\'t"')}</p>);
    expect(curly.container.querySelector('mark')?.textContent).toBe('\u201cdon\u2019t\u201d');
    const { container } = render(<p>{highlightText('costs $5 (approx.)', '(approx.)')}</p>);
    expect(container.querySelector('mark')?.textContent).toBe('(approx.)');
  });
});
