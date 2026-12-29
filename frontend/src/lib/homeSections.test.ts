import { describe, expect, it } from 'vitest';
import { arrangeHome, toArrangement } from './homeSections';

describe('arrangeHome', () => {
  it('shows everything in the usual order at first', () => {
    const sections = arrangeHome(null);
    expect(sections[0].id).toBe('continue');
    expect(sections.every((s) => s.shown)).toBe(true);
  });

  it('keeps the saved order and hidden ones, and puts unsaved ones last', () => {
    const sections = arrangeHome({ order: ['songs', 'gone', 'continue'], hidden: ['continue'] });
    expect(sections.map((s) => s.id)).toEqual(['songs', 'continue', 'recent', 'audiobooks', 'episodes', 'added']);
    expect(sections[1].shown).toBe(false);
    expect(toArrangement(sections).hidden).toEqual(['continue']);
  });
});
