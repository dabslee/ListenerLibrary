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

const bgFor: Record<ToastKind, string> = {
  info: 'secondary',
  success: 'success',
  error: 'danger',
  warning: 'warning',
};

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
      <ToastContainer position="top-start" className="p-3 position-fixed" style={{ zIndex: 1100, top: '3rem' }}>
        {toasts.map((t) => (
          <Toast key={t.id} bg={bgFor[t.kind]} onClose={() => dismiss(t.id)} delay={3000} autohide>
            <Toast.Body className={t.kind === 'warning' ? 'text-dark' : 'text-white'}>{t.message}</Toast.Body>
          </Toast>
        ))}
      </ToastContainer>
    </ToastContext.Provider>
  );
}

export function useToast(): ShowToast {
  return useContext(ToastContext);
}
