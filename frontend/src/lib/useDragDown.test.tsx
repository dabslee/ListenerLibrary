import { useRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDragDown } from './useDragDown';

const onClose = vi.fn();
const onPress = vi.fn();

function Sheet({ link = true }: { link?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useDragDown(ref, onClose);
  return (
    <div ref={ref} data-testid="sheet">
      <div data-testid="scroller">
        <button onClick={onPress}>Close</button>
        <p>Title</p>
        {link && <a href="/x">Playlist</a>}
        <input type="range" />
        <section data-keeps-drag="">
          <p>Page</p>
        </section>
      </div>
    </div>
  );
}

let sheet: ReturnType<typeof render>;
/** One touch event at [y, ms]; false when the browser was told not to scroll. */
function touch(type: string, target: Element, [y, t]: [number, number], { x = 50, cancelable = true } = {}) {
  const e = new Event(type, { bubbles: true, cancelable });
  const finger = { identifier: 1, clientX: x, clientY: y };
  Object.defineProperties(e, {
    timeStamp: { value: t },
    touches: { value: /end|cancel/.test(type) ? [] : [finger] },
    changedTouches: { value: [finger] },
  });
  return fireEvent(target, e);
}

/** Drag through [y, ms] points, the first being where it is touched. */
function drag(points: Array<[number, number]>, { on = screen.getByText('Title') as Element, end = 'touchend' } = {}) {
  touch('touchstart', on, points[0]);
  for (const p of points.slice(1)) touch('touchmove', on, p);
  touch(end, on, points[points.length - 1]);
}
const settle = () => act(() => void vi.advanceTimersByTime(1000));

beforeEach(() => {
  vi.useFakeTimers();
  sheet = render(<Sheet />);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('useDragDown', () => {
  it('closes after a long drag, once the sheet has slid away', () => {
    drag([[10, 0], [100, 300], [200, 900]]);
    expect(onClose).not.toHaveBeenCalled();
    settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('closes after a short flick', () => {
    drag([[10, 0], [30, 20], [70, 50]]);
    settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a short, slow drag', [[10, 0], [40, 300], [70, 900]], {}],
    ['a drag that was on its way back up', [[10, 0], [300, 500], [260, 550]], {}],
    ['a drag the system took over', [[10, 0], [100, 300], [300, 900]], { end: 'touchcancel' }],
    ['a drag upward', [[300, 0], [100, 300]], {}],
  ] as Array<[string, Array<[number, number]>, object]>)('stays open after %s', (_name, points, options) => {
    drag(points, options);
    settle();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('sheet').style.transform).toBe('');
    expect(screen.getByTestId('sheet').className).toBe('');
  });

  it('presses what is touched only when it was a tap', () => {
    const button = screen.getByRole('button');
    drag([[10, 0], [40, 300], [70, 900]], { on: button });
    fireEvent.click(button);
    expect(onPress).not.toHaveBeenCalled();
    drag([[10, 2000], [12, 2050]], { on: button });
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('does not close a page that was left while it slid away', () => {
    drag([[10, 0], [100, 300], [200, 900]]);
    cleanup();
    settle();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('leaves a slider and the pages of the e-reader alone', () => {
    drag([[10, 0], [100, 300], [300, 900]], { on: screen.getByRole('slider') });
    drag([[10, 1000], [100, 1300], [300, 1900]], { on: screen.getByText('Page') });
    settle();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('lets what is scrolled down scroll back up first', () => {
    const scroller = screen.getByTestId('scroller');
    scroller.scrollTop = 40;
    drag([[10, 0], [100, 300], [300, 900]]);
    settle();
    expect(onClose).not.toHaveBeenCalled();
    scroller.scrollTop = 0;
    drag([[10, 2000], [100, 2300], [300, 2900]]);
    settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps the browser from scrolling only while it drags down', () => {
    const on = screen.getByText('Title');
    touch('touchstart', on, [100, 0]);
    expect(touch('touchmove', on, [103, 10])).toBe(false);
    touch('touchend', on, [103, 20]);
    touch('touchstart', on, [100, 1000]);
    expect(touch('touchmove', on, [80, 1010])).toBe(true);
    // Turning around doesn't start a drag: the browser is scrolling.
    expect(touch('touchmove', on, [300, 1100])).toBe(true);
    touch('touchend', on, [300, 1200]);
    settle();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ignores a swipe sideways', () => {
    const on = screen.getByText('Title');
    touch('touchstart', on, [100, 0]);
    touch('touchmove', on, [110, 50], { x: 150 });
    touch('touchmove', on, [400, 100], { x: 160 });
    touch('touchend', on, [400, 120], { x: 160 });
    settle();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('goes on when what was touched is gone', () => {
    const link = screen.getByRole('link');
    touch('touchstart', link, [10, 0]);
    touch('touchmove', link, [60, 100]);
    sheet.rerender(<Sheet link={false} />);
    touch('touchmove', link, [300, 400]);
    expect(screen.getByTestId('sheet').style.transform).toBe('translateY(290px)');
    touch('touchend', link, [300, 900]);
    settle();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
