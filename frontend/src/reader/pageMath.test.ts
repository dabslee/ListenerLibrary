import { describe, expect, it } from 'vitest';
import { columnsFor, firstWhere, paragraphExtras, shiftFor, swipeTurn, WheelPages, zoneAt } from './pageMath';

const prefs = { margins: 'normal', size: 100, columns: 'auto' } as const;

describe('columnsFor', () => {
  it('fills a phone with one column', () => {
    expect(columnsFor(375, prefs)).toEqual({ page: 375, count: 1, pitch: 375, text: 331, margin: 22 });
  });

  it('puts two next to each other where there is room, unless one is asked for or the text is large', () => {
    expect(columnsFor(1280, prefs).count).toBe(2);
    expect(columnsFor(900, prefs).count).toBe(1);
    expect(columnsFor(1280, { ...prefs, columns: 'one' }).count).toBe(1);
    expect(columnsFor(1280, { ...prefs, size: 240 }).count).toBe(1);
  });

  it('has only whole pixels, of the page and of the screen', () => {
    for (const ratio of [1, 1.1, 1.25, 1.5, 1.75, 2, 2.625, 3]) {
      for (let width = 240; width < 2600; width += 37) {
        for (const margins of ['narrow', 'normal', 'wide'] as const) {
          const c = columnsFor(width, { ...prefs, margins }, ratio);
          expect(c.page).toBe(c.pitch * c.count);
          expect(c.pitch).toBe(c.text + 2 * c.margin);
          for (const n of [c.pitch, c.text, c.margin]) expect(Number.isInteger(n) && n > 0).toBe(true);
          expect(c.page).toBeLessThanOrEqual(width);
          expect(c.page).toBeGreaterThan(width - 60);
          if (ratio !== 2.625) expect(Math.abs(c.pitch * ratio - Math.round(c.pitch * ratio))).toBeLessThan(0.011);
        }
      }
    }
  });

  it('keeps lines short on a wide screen', () => {
    expect(columnsFor(1800, { ...prefs, columns: 'one' }).text).toBeLessThanOrEqual(681);
    expect(columnsFor(1800, { ...prefs, columns: 'one', size: 200 }).text).toBeGreaterThan(1000);
  });
});

it('finds the first that passes', () => {
  expect(firstWhere(10, (i) => i >= 7)).toBe(7);
  expect(firstWhere(10, () => false)).toBe(10);
  expect(firstWhere(0, () => true)).toBe(0);
});

it('has a zone at either side', () => {
  expect([0, 93, 100, 281, 282].map((x) => zoneAt(x, 375))).toEqual(['back', 'back', 'middle', 'middle', 'forward']);
});

describe('paragraphExtras', () => {
  it('keeps what sets a scene or a title apart', () => {
    expect(paragraphExtras([0, 0, 3, 0, 1, 0.06, 0])).toEqual([0, 0, 3, 0, 1, 0, 0]);
    expect(paragraphExtras([1, 1, 2.5, 1.1])).toEqual([0, 0, 1.5, 0]);
  });

  it('keeps lines together that the book has closer than its paragraphs', () => {
    expect(paragraphExtras([1, 1, 0, 0, 1])).toEqual([0, 0, null, null, 0]);
  });

  it('takes no break for the usual gap', () => {
    expect(paragraphExtras([3, 3])).toEqual([3, 3]);
    expect(paragraphExtras([])).toEqual([]);
  });
});

describe('swipeTurn', () => {
  it('turns for a long drag or a flick', () => {
    expect(swipeTurn(-150, 0, 375)).toBe(1);
    expect(swipeTurn(150, 0, 375)).toBe(-1);
    expect(swipeTurn(-20, -0.8, 375)).toBe(1);
  });

  it('does nothing for a short one, or one that goes back', () => {
    expect(swipeTurn(-30, 0, 375)).toBe(0);
    expect(swipeTurn(-150, 0.8, 375)).toBe(0);
    expect(swipeTurn(-5, -2, 375)).toBe(0);
  });
});

describe('WheelPages', () => {
  it('turns one page for a flick on a trackpad, however long it runs out', () => {
    const wheel = new WheelPages();
    const turns = [4, 30, 80, 60, 50, 40, 30, 20, 10, 5, 3, 1].map((delta, i) => wheel.turn(delta, i * 16));
    expect(turns.filter(Boolean)).toEqual([1]);
  });

  it('turns again after a pause, and the other way', () => {
    const wheel = new WheelPages();
    expect([wheel.turn(100, 0), wheel.turn(100, 60), wheel.turn(100, 400), wheel.turn(-100, 800)]).toEqual([1, 0, 1, -1]);
  });

  it('turns again for another flick while the last one runs out', () => {
    const wheel = new WheelPages();
    expect(wheel.turn(90, 0)).toBe(1);
    for (let i = 1; i < 30; i++) expect(wheel.turn(90 - 3 * i, i * 16)).toBe(0);
    expect(wheel.turn(70, 480)).toBe(1);
  });
});

describe('shiftFor', () => {
  const clear = { top: 50, bottom: 450 };
  it('leaves the page where it is when the line can be seen', () => {
    expect(shiftFor({ top: 60, bottom: 100 }, clear, 0)).toBe(0);
    expect(shiftFor({ top: 100, bottom: 140 }, clear, -40)).toBe(-40);
  });
  it('moves the line out from under the header or the controls', () => {
    expect(shiftFor({ top: 0, bottom: 40 }, clear, 0)).toBe(50);
    expect(shiftFor({ top: 440, bottom: 500 }, clear, 50)).toBe(-50);
  });
  it('goes back to where it was when that will do', () => {
    expect(shiftFor({ top: 60, bottom: 100 }, clear, -50)).toBe(0);
  });
  it('gives up on what is too high to be seen whole', () => {
    expect(shiftFor({ top: 0, bottom: 600 }, clear, 0)).toBe(0);
  });
});
