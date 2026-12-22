import { act, fireEvent, render, screen } from '@testing-library/react';
import { useEffect } from 'react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PageErrorBoundary } from './ErrorBoundary';
import ScrollToTop from './ScrollToTop';
import { ToastProvider, useToast } from './Toasts';

describe('PageErrorBoundary', () => {
  beforeEach(() => vi.spyOn(console, 'error').mockImplementation(() => {}));
  afterEach(() => vi.restoreAllMocks());

  function Boom({ when }: { when: 'render' | 'effect' }): null {
    useEffect(() => {
      if (when === 'effect') throw new Error('effect failed');
    }, [when]);
    if (when === 'render') throw new Error('render failed');
    return null;
  }

  it('contains a page crash (render or effect) and keeps its siblings mounted', () => {
    for (const when of ['render', 'effect'] as const) {
      const { unmount } = render(
        <>
          <audio data-testid="player" />
          <PageErrorBoundary resetKey="/a/">
            <Boom when={when} />
          </PageErrorBoundary>
        </>,
      );
      expect(screen.getByRole('alert').textContent).toContain('Something went wrong');
      expect(screen.getByTestId('player')).toBeTruthy();
      unmount();
    }
  });

  it('clears the error when the page changes', () => {
    const { rerender } = render(
      <PageErrorBoundary resetKey="/a/">
        <Boom when="render" />
      </PageErrorBoundary>,
    );
    expect(screen.queryByRole('alert')).toBeTruthy();
    rerender(
      <PageErrorBoundary resetKey="/b/">
        <p>page b</p>
      </PageErrorBoundary>,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('page b')).toBeTruthy();
  });
});

describe('ScrollToTop', () => {
  let scrollTo: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    scrollTo = vi.fn();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
  });

  let go: ReturnType<typeof useNavigate>;
  function Nav() {
    go = useNavigate();
    return null;
  }

  const Scroll = () => <ScrollToTop page={useLocation()} />;

  function setup(initial = '/') {
    render(
      <MemoryRouter initialEntries={[initial]}>
        <Scroll />
        <Nav />
        <Routes>
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>,
    );
  }

  it('does not scroll on the first render', () => {
    setup();
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('scrolls to the top on link navigation, including a new page of the same list', () => {
    setup();
    act(() => void go('/?page=2'));
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
    scrollTo.mockClear();
    act(() => void go('/track/3/edit/'));
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it('leaves in-page query replacements and back/forward alone', () => {
    setup();
    act(() => void go('/?search=ab', { replace: true }));
    expect(scrollTo).not.toHaveBeenCalled();
    act(() => void go('/playlists/'));
    scrollTo.mockClear();
    act(() => void go(-1));
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it('goes back to where the user left a page, once it is long enough', () => {
    let grow = () => {};
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          grow = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    let height = 2000;
    const at = (y: number) => vi.stubGlobal('scrollY', Math.min(y, height));
    scrollTo.mockImplementation((_x: number, y: number) => at(y));
    setup();
    at(900);
    window.dispatchEvent(new Event('scroll'));
    act(() => void go('/playlists/'));
    expect(window.scrollY).toBe(0);
    height = 100; // the list is loading again
    act(() => void go(-1));
    expect(window.scrollY).toBe(100);
    window.dispatchEvent(new Event('scroll'));
    height = 2000;
    grow();
    expect(window.scrollY).toBe(900);
    vi.unstubAllGlobals();
  });

  it('scrolls on a redirect to another page', () => {
    setup();
    act(() => void go('/downloads/', { replace: true }));
    expect(scrollTo).toHaveBeenCalledWith(0, 0);
  });
});

describe('Toasts', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function Trigger() {
    const toast = useToast();
    return (
      <button type="button" onClick={() => toast('Error: could not remove', 'error')}>
        show
      </button>
    );
  }

  it('shows a closable message for 5 s', () => {
    render(
      <ToastProvider>
        <Trigger />
      </ToastProvider>,
    );
    fireEvent.click(screen.getByText('show'));
    expect(document.querySelector('.toast.toast-error')).toBeTruthy();
    expect(screen.getByText('Error: could not remove')).toBeTruthy();

    act(() => void vi.advanceTimersByTime(4000));
    expect(screen.queryByText('Error: could not remove')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Close'));
    act(() => void vi.advanceTimersByTime(1000));
    expect(screen.queryByText('Error: could not remove')).toBeNull();
  });
});
