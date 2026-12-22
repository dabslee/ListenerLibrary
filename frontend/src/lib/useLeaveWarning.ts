import { useEffect } from 'react';

export const CANCELS_UPLOAD = 'The upload is not finished. Leave this page and cancel it?';

/**
 * While `question` is set, ask it before a link takes the user off the page
 * (a click on a link with data-leave is not asked about), and have the
 * browser ask before the tab is closed or reloaded. The browser's Back button
 * isn't covered: BrowserRouter can't hold it up.
 */
export function useLeaveWarning(question: string | null): void {
  useEffect(() => {
    if (question === null) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!link || link.dataset.leave !== undefined || link.target === '_blank' || link.hasAttribute('download')) return;
      if (link.origin !== window.location.origin || link.pathname === window.location.pathname) return;
      if (window.confirm(question)) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    // Before React Router sees the click.
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, [question]);
}
