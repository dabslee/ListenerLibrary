// App-wide toasts: short messages at the bottom of the screen, above the
// player. Use `useToast()`:
//   const toast = useToast(); toast('Saved', 'success');

import { createContext, useCallback, useContext, useState, type ReactNode } from 'react';
import { Toast, ToastContainer } from 'react-bootstrap';

export type ToastKind = 'info' | 'success' | 'error' | 'warning';

interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

type ShowToast = (message: string, kind?: ToastKind) => void;

const ToastContext = createContext<ShowToast>(() => {});

const iconFor: Record<ToastKind, string> = {
  info: 'fa-circle-info',
  success: 'fa-circle-check',
  error: 'fa-circle-exclamation',
  warning: 'fa-triangle-exclamation',
};

const TOAST_DELAY_MS = 5000;
/** Older ones make way: they would cover the page. */
const MAX_TOASTS = 3;

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const show = useCallback<ShowToast>((message, kind = 'info') => {
    const id = nextId++;
    // The same message again (a repeated action) replaces the first.
    setToasts((t) => [...t.filter((x) => x.message !== message).slice(1 - MAX_TOASTS), { id, message, kind }]);
  }, []);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  return (
    <ToastContext.Provider value={show}>
      {children}
      <ToastContainer className="position-fixed p-2">
        {toasts.map((t) => (
          <Toast key={t.id} className={`toast-${t.kind}`} onClose={() => dismiss(t.id)} delay={t.kind === 'error' ? 2 * TOAST_DELAY_MS : TOAST_DELAY_MS} autohide>
            <i className={`fas ${iconFor[t.kind]}`} aria-hidden="true"></i>
            <span className="flex-grow-1 min-w-0">{t.message}</span>
            <button type="button" className="icon-btn icon-btn-sm" aria-label="Close" onClick={() => dismiss(t.id)}>
              <i className="fas fa-xmark" aria-hidden="true"></i>
            </button>
          </Toast>
        ))}
      </ToastContainer>
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToast {
  return useContext(ToastContext);
}
