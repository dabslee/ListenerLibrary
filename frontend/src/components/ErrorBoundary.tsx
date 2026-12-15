// Error boundaries. Without one, React unmounts the whole root on an
// uncaught render or effect error, which would take the player's <audio>
// element (and so the playback) down with a broken page.
//
// - PageErrorBoundary wraps the routed page in Layout: a page crash shows an
//   inline error and leaves the navbar, the player and the audio running.
//   It resets when `resetKey` changes (navigating to another page).
// - AppErrorBoundary wraps everything in main.tsx as a last resort, so a crash
//   outside the page shows a reload prompt instead of a blank screen.

import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** Clear the error when this changes (e.g. the location's pathname). */
  resetKey?: unknown;
  fallback: (reset: () => void) => ReactNode;
}

interface State {
  error: unknown;
  /** resetKey the error happened on. */
  errorKey: unknown;
  hasError: boolean;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, errorKey: undefined, hasError: false };

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error, hasError: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    // Remember the key the error happened on; once it changes, clear it.
    if (!state.hasError) return state.errorKey === props.resetKey ? null : { errorKey: props.resetKey };
    if (state.errorKey !== props.resetKey) return { error: null, hasError: false, errorKey: props.resetKey };
    return null;
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('Uncaught error:', error, info.componentStack);
  }

  reset = (): void => this.setState({ error: null, hasError: false });

  render(): ReactNode {
    return this.state.hasError ? this.props.fallback(this.reset) : this.props.children;
  }
}

export function PageErrorBoundary({ children, resetKey }: { children: ReactNode; resetKey: unknown }) {
  return (
    <ErrorBoundary
      resetKey={resetKey}
      fallback={(reset) => (
        <div className="alert alert-danger" role="alert">
          <h4 className="alert-heading">Something went wrong</h4>
          <p>This page hit an error. Playback is not affected.</p>
          <div className="d-flex gap-2">
            <button type="button" className="btn btn-outline-danger btn-sm" onClick={reset}>
              Try again
            </button>
            <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => window.history.back()}>
              Go back
            </button>
            <button type="button" className="btn btn-outline-secondary btn-sm" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}

export function AppErrorBoundary({ children }: { children: ReactNode }) {
  return (
    <ErrorBoundary
      fallback={() => (
        <div className="container mt-5">
          <div className="alert alert-danger" role="alert">
            <h4 className="alert-heading">Something went wrong</h4>
            <p>ListenerLibrary hit an unexpected error.</p>
            <button type="button" className="btn btn-danger" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
