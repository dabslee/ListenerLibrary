// App-wide toasts (replaces static/js/toasts.js). Use `useToast()`:
//   const toast = useToast(); toast('Saved', 'success');

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { Toast, ToastContainer } from 'react-bootstrap';

export type ToastKind = 'info' | 'success' | 'error' | 'warning';

interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

type ShowToast = (message: string, kind?: ToastKind) => void;

const ToastContext = createContext<ShowToast>(() => {});

// As the old toasts.js: a colored header with an icon and a close button,
// a plain body, 5 s before hiding.
const headerFor: Record<ToastKind, { bg: string; icon: string }> = {
  info: { bg: 'bg-secondary', icon: 'fa-info-circle' },
  success: { bg: 'bg-success', icon: 'fa-check-circle' },
  error: { bg: 'bg-danger', icon: 'fa-times-circle' },
  warning: { bg: 'bg-warning', icon: 'fa-exclamation-triangle' },
};

const TOAST_DELAY_MS = 5000;

let nextId = 1;

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const show = useCallback<ShowToast>((message, kind = 'info') => {
    const id = nextId++;
    setToasts((t) => [...t.slice(-4), { id, message, kind }]);
  }, []);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const value = useMemo(() => show, [show]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {/* No `position` prop: its top-0 class is !important and would pin the
          toasts over the navbar instead of 3rem down (the old .toast-container). */}
      <ToastContainer className="position-fixed start-0 p-3" style={{ zIndex: 1100, top: '3rem' }}>
        {toasts.map((t) => (
          <Toast key={t.id} onClose={() => dismiss(t.id)} delay={TOAST_DELAY_MS} autohide>
            <Toast.Header closeVariant="white" className={`${headerFor[t.kind].bg} text-white`}>
              <i className={`fas ${headerFor[t.kind].icon} me-2`}></i>
              <strong className="me-auto">Notification</strong>
            </Toast.Header>
            <Toast.Body>{t.message}</Toast.Body>
          </Toast>
        ))}
      </ToastContainer>
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToast {
  return useContext(ToastContext);
}
