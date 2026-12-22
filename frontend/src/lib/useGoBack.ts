import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router';

/** Back to the page this one was opened from, or to `fallback` when it was opened directly. */
export function useGoBack(fallback: string): () => void {
  const navigate = useNavigate();
  const { key } = useLocation();
  return useCallback(() => {
    // The first page of this tab can have been replaced: logging in leads on
    // to the page that was asked for. `idx` is the router's own count.
    const first = (window.history.state as { idx?: number } | null)?.idx === 0;
    if (key !== 'default' && !first) navigate(-1);
    else navigate(fallback, { replace: true });
  }, [key, fallback, navigate]);
}
