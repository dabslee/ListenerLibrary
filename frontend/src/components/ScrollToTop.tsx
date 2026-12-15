// Scroll to the top on navigation, as the old full page loads did.
// BrowserRouter has no <ScrollRestoration> (that needs a data router), so
// without this a page opened from far down a list (pagination at the bottom
// of Tracks, Edit from deep in a playlist) would open scrolled down.
//
// - PUSH (links, navigate()): always to the top.
// - REPLACE: only when the path changes (redirects). In-page filters rewrite
//   the query with replace while the user types, which must not jump.
// - POP (back/forward): left to the browser.

import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';

export default function ScrollToTop() {
  const { pathname, key } = useLocation();
  const navigationType = useNavigationType();
  const last = useRef(pathname);

  useLayoutEffect(() => {
    const pathChanged = last.current !== pathname;
    last.current = pathname;
    if (navigationType === 'PUSH' || (navigationType === 'REPLACE' && pathChanged)) window.scrollTo(0, 0);
    // location.key is new on every navigation, and only then.
  }, [key, pathname, navigationType]);

  return null;
}
