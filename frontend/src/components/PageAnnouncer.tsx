// What a full page load does by itself and a client-side one doesn't: name the
// page in the browser tab, tell a screen reader about it, and move the
// keyboard focus into it.

import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { pageUnder } from '../lib/pageCover';
import { setPageTitle } from '../lib/pageTitle';

/** The page's heading, without small print such as a count. */
function headingOf(main: Element): string {
  const h1 = main.querySelector('h1');
  if (!h1) return '';
  return [...h1.childNodes]
    .filter((n) => !(n instanceof HTMLElement && n.tagName === 'SMALL'))
    .map((n) => n.textContent)
    .join('')
    .trim();
}

export default function PageAnnouncer() {
  const location = useLocation();
  const { pathname } = location;
  // The player's own, not that of the page it covers.
  const mainOf = pageUnder(location).covered ? 'main.focus, main.reader' : 'main';
  const [name, setName] = useState('');
  const first = useRef(pathname);

  // Follows the heading, which can come later (a playlist's name) or change.
  useEffect(() => {
    const observer = new MutationObserver(read);
    let main: Element | null = null;
    function read() {
      if (!main?.isConnected) {
        main = document.querySelector(mainOf);
        // The full-screen player's comes once the login is checked, and
        // makes way for the e-reader's.
        observer.disconnect();
        if (main) {
          observer.observe(main, { subtree: true, childList: true, characterData: true });
          if (main.parentElement) observer.observe(main.parentElement, { childList: true });
        } else observer.observe(document.body, { subtree: true, childList: true });
      }
      const heading = main ? headingOf(main) : '';
      setPageTitle(heading);
      setName(heading);
    }
    read();
    return () => observer.disconnect();
  }, [pathname, mainOf]);

  useEffect(() => {
    if (first.current === pathname) return;
    first.current = '';
    const main = document.querySelector<HTMLElement>(mainOf);
    // Unless the page has put it somewhere itself (a search box).
    if (main && !main.contains(document.activeElement)) main.focus({ preventScroll: true });
  }, [pathname, mainOf]);

  return (
    <div className="visually-hidden" aria-live="polite">
      {name}
    </div>
  );
}
