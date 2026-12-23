import { useLayoutEffect, useRef } from 'react';
import ReaderPanel from './ReaderPanel';

const STYLE = `
:host { display: block; }
* { max-width: 100%; }
h1, h2, h3, h4, h5, h6, p, ul, ol, blockquote { margin: 0 0 0.6em; font-size: 1em; }
a { color: inherit; text-decoration: none; }
pre { white-space: pre-wrap; }
table { display: block; overflow-x: auto; }
`;

/** The text a footnote's number leads to. `onGo` goes there. */
export function FootnotePanel({ html, onGo, onClose }: { html: string; onGo: () => void; onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement>(null);

  // In a shadow root, like the pages (player/bookPage.ts): the app's styles
  // don't apply to it. Without the book's own, which could hide it here.
  useLayoutEffect(() => {
    const host = hostRef.current!;
    const template = document.createElement('template');
    template.innerHTML = html;
    // Pictures have a number instead of an address, and links lead nowhere here.
    template.content.querySelectorAll('style, link, script, img, image').forEach((el) => el.remove());
    template.content.querySelectorAll('a').forEach((a) => a.replaceWith(...a.childNodes));
    template.content.querySelectorAll('[style]').forEach((el) => el.removeAttribute('style'));
    const style = document.createElement('style');
    style.textContent = STYLE;
    (host.shadowRoot ?? host.attachShadow({ mode: 'open' })).replaceChildren(style, document.importNode(template.content, true));
  }, [html]);

  return (
    <ReaderPanel title="Footnote" className="reader-footnote" onClose={onClose}>
      <div ref={hostRef} className="footnote-text"></div>
      <button type="button" className="btn btn-secondary btn-sm mt-2" onClick={onGo}>
        Go to the note
      </button>
    </ReaderPanel>
  );
}
