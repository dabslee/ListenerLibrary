import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ScrollingLine from './ScrollingLine';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ScrollingLine', () => {
  // jsdom lays nothing out: 10 pixels a letter, on a line of 100.
  const measure = () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.textContent!.length * 10;
    });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(100);
  };
  const line = () => document.querySelector<HTMLElement>('.scrolling-line')!;

  it('scrolls only what is too long, past its end', () => {
    measure();
    const view = render(<ScrollingLine id="title">Short</ScrollingLine>);
    expect([line().id, line().className, line().style.length]).toEqual(['title', 'scrolling-line', 0]);
    view.rerender(<ScrollingLine className="more">A title of thirty characters..</ScrollingLine>);
    expect(line().className).toBe('scrolling-line scrolls more');
    expect(line().style.getPropertyValue('--by')).toBe('-216px');
    expect(line().style.getPropertyValue('--time')).toBe('19.4s');
    expect(line().style.getPropertyValue('--pace')).toBe('linear(0 0%, 0 12.9%, 1 50%, 1 62.9%, 0 100%)');
    // It is there once, for screen readers and the page's search.
    expect(screen.getAllByText('A title of thirty characters..')).toHaveLength(1);
    view.rerender(<ScrollingLine>Short</ScrollingLine>);
    expect(line().className).toBe('scrolling-line');
  });
});
