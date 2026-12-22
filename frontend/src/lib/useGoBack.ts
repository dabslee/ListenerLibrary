import { useCallback } from 'react';
import { useLocation, useNavigate } from 'react-router';

/** Back to the page this one was opened from, or to `fallback` when it was opened directly. */
export function useGoBack(fallback: string): () => void {
  const navigate = useNavigate();
  const { key } = useLocation();
  return useCallback(() => {
    if (key !== 'default') navigate(-1);
    else navigate(fallback, { replace: true });
  }, [key, fallback, navigate]);
}
