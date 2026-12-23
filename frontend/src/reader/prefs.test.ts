import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_READER_PREFS, getReaderPrefs, parseReaderPrefs, reloadReaderPrefs, setReaderPrefs, useReaderPrefs } from './prefs';

describe('reader prefs', () => {
  beforeEach(() => {
    localStorage.clear();
    reloadReaderPrefs();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('replaces what is missing or invalid with the default', () => {
    for (const raw of [null, 7, 'x', [], {}]) expect(parseReaderPrefs(raw)).toEqual(DEFAULT_READER_PREFS);
    expect(parseReaderPrefs({ size: 101, theme: 'sepia', font: 'comic', flow: 'scroll', bold: 'yes', markSpoken: false, animate: 0 })).toEqual({
      ...DEFAULT_READER_PREFS,
      theme: 'sepia',
      flow: 'scroll',
      markSpoken: false,
    });
  });

  it('keeps changes on this device, and tells who shows them', () => {
    const { result } = renderHook(useReaderPrefs);
    act(() => setReaderPrefs({ size: 150, font: 'lato' }));
    expect(result.current).toMatchObject({ size: 150, font: 'lato' });
    reloadReaderPrefs();
    expect(getReaderPrefs()).toEqual({ ...DEFAULT_READER_PREFS, size: 150, font: 'lato' });
    localStorage.setItem('ll-reader', '{broken');
    reloadReaderPrefs();
    expect(getReaderPrefs()).toEqual(DEFAULT_READER_PREFS);
  });

  it('works without storage', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full');
    });
    setReaderPrefs({ theme: 'black' });
    expect(getReaderPrefs().theme).toBe('black');
  });
});
