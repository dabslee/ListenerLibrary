import { useRef } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useDragDown } from './useDragDown';

const onClose = vi.fn();
const onPress = vi.fn();

function Sheet() {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} data-testid="sheet">
      <div data-testid="bar" {...useDragDown(ref, onClose)}>
        <button onClick={onPress}>Close</button>
      </div>
    </div>
  );
}

/** Drag through [y, ms] points, the first being where it is touched. */
function drag(points: Array<[number, number]>, { pointerType = 'touch', end = 'pointerup' } = {}) {
  const bar = screen.getByTestId('bar');
  const send = (type: string, [y, t]: [number, number]) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 50, clientY: y });
    Object.defineProperties(e, { pointerId: { value: 1 }, pointerType: { value: pointerType }, timeStamp: { value: t } });
    fireEvent(bar, e);
  };
  send('pointerdown', points[0]);
  for (const p of points.slice(1)) send('pointermove', p);
  send(end, points[points.length - 1]);
}
const settle = () => act(() => void vi.advanceTimersByTime(1000));

beforeEach(() => {
  vi.useFakeTimers();
  render(<Sheet />);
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
    ['a drag the system took over', [[10, 0], [100, 300], [300, 900]], { end: 'pointercancel' }],
    ['a mouse', [[10, 0], [100, 300], [300, 900]], { pointerType: 'mouse' }],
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
    drag([[10, 0], [40, 300], [70, 900]]);
    fireEvent.click(button);
    expect(onPress).not.toHaveBeenCalled();
    drag([[10, 2000], [12, 2050]]);
    fireEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('does not close a page that was left while it slid away', () => {
    drag([[10, 0], [100, 300], [200, 900]]);
    cleanup();
    settle();
    expect(onClose).not.toHaveBeenCalled();
  });
});
