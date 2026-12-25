// Draws a page of a book (EbookDocument) in a shadow root, where its styles
// apply to nothing else and the app's don't apply to it. The server has taken
// everything out of the HTML and CSS that runs, links or loads something.

import { ebookFileUrl } from '../api/endpoints';
import type { EbookContent, EbookDocument } from '../api/types';

/** Is written in a font of its own, which says what it is. */
const CODE = 'pre, code, kbd, samp, tt';

/**
 * CSS for a book in another font than its own; bold, italics and the like stay.
 * In a layer, as an `!important` there also wins from the book's own.
 */
export const fontCss = (stack: string): string =>
  `@layer { html, body, body *:not(${CODE}, :is(${CODE}) *) { font-family: ${stack} !important; } }`;

const BEFORE = `
html, body { display: block; margin: 0; }
/* As wide as the box at most. The server puts the same limit in the book's own. */
:where(html *) { max-width: 100%; box-sizing: border-box; }
:where(img[width][height]) { height: auto; }
`;
/** After the book's own styles: the colors and the font are the app's, as in the transcript. */
const AFTER = `
${fontCss('var(--ll-font)')}
html, body { width: auto !important; height: auto !important; max-height: none !important; overflow: visible !important; }
pre { white-space: pre-wrap; }
[data-wide] { width: auto !important; min-width: 0 !important; }
table[data-wide] { display: block !important; overflow: auto hidden !important; }
img { object-fit: contain; }
img[data-tall] { height: auto !important; min-height: 0 !important; }
[data-s] { border-radius: 3px; transition: color 0.2s; }
[data-play] { cursor: pointer; }
[data-play]:hover, [data-s]:focus-visible { color: var(--ll-text); }
[data-s]:focus-visible { outline: 2px solid var(--ll-accent); }
[data-now] {
  color: var(--ll-text);
  background: color-mix(in srgb, var(--ll-accent) 26%, transparent);
  -webkit-box-decoration-break: clone;
  box-decoration-break: clone;
}
[data-match] { background: #ffe27a; color: #1c1600; }
`;

function withAttributes(tag: 'html' | 'body', attributes: Record<string, string>): HTMLElement {
  const el = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) el.setAttribute(name, value);
  return el;
}

function withText(css: string): HTMLStyleElement {
  const el = document.createElement('style');
  el.textContent = css;
  return el;
}

/** Sentence number -> the elements its text is in (more than one when part of it is in italics, say). */
export type SentenceElements = Map<number, HTMLElement[]>;

/** How a page is drawn elsewhere than in the transcript box. */
export interface PageLook {
  /** CSS before the book's own styles, and after them. */
  before: string;
  after: string;
  /** What becomes of the book's own CSS: a style sheet, or what is in a `style` attribute. */
  rewrite: (css: string) => string;
}

/** Draw `page` in `host`, and add its sentences to `sentences`. */
export function drawPage(host: HTMLElement, page: EbookDocument, book: EbookContent, sentences: SentenceElements, look?: PageLook): void {
  const template = document.createElement('template');
  template.innerHTML = page.html;
  for (const img of template.content.querySelectorAll<HTMLImageElement>('img[data-file]')) {
    img.src = ebookFileUrl(book.id, Number(img.dataset.file));
  }
  const root = withAttributes('html', page.root);
  const body = withAttributes('body', page.body);
  body.append(document.importNode(template.content, true));
  root.append(body);
  if (look) {
    for (const el of [root, ...root.querySelectorAll('[style]')]) {
      const style = el.getAttribute('style');
      if (style) el.setAttribute('style', look.rewrite(style));
    }
  }
  body.addEventListener('load', (e) => fitPicture(e.target as HTMLImageElement), true);
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  shadow.replaceChildren(
    withText(look?.before ?? BEFORE),
    ...page.styles.map((n) => withText(look ? look.rewrite(book.styles[n]) : book.styles[n])),
    withText(look?.after ?? AFTER),
    root,
  );
  for (const el of body.querySelectorAll<HTMLElement>('[data-s]')) {
    const number = Number(el.dataset.s);
    const others = sentences.get(number);
    if (others) others.push(el);
    else sentences.set(number, [el]);
  }
}

/** No blank space above and below a picture that had to be made less wide. */
function fitPicture(img: HTMLImageElement): void {
  if (img.naturalWidth && img.offsetHeight * img.naturalWidth > img.offsetWidth * img.naturalHeight * 1.02) img.dataset.tall = '';
}

/**
 * Make what sticks out of the pages fit. `boxes` are what they are in: each
 * scrolls sideways, and holds the element a page is drawn in.
 */
export function fitPages(boxes: Iterable<Element>): void {
  const pages = Array.from(boxes, (box) => ({ box, root: box.firstElementChild?.shadowRoot }));
  for (const { root } of pages) {
    root?.querySelectorAll('[data-wide]').forEach((el) => el.removeAttribute('data-wide'));
    root?.querySelectorAll('img').forEach(fitPicture);
  }
  // Going through all of a page is slow, and hardly any need it.
  const wide = pages
    .filter(({ box }) => box.scrollWidth > box.clientWidth)
    .flatMap(({ box, root }) => {
      const { right } = box.getBoundingClientRect();
      // A table that is too wide scrolls as a whole.
      return [...(root?.querySelectorAll('body *') ?? [])].filter(
        (el) => !el.parentElement!.closest('table') && el.getBoundingClientRect().right > right + 0.5,
      );
    });
  for (const el of wide) el.setAttribute('data-wide', '');
}

/** Make the book's own fonts available; returns what takes them away again. */
export function addFonts(book: EbookContent): () => void {
  if (typeof FontFace === 'undefined' || !document.fonts) return () => {};
  const added: FontFace[] = [];
  for (const { family, file, weight, style, stretch, 'unicode-range': unicodeRange } of book.fonts) {
    try {
      // They are only fetched once something is written in them.
      const font = new FontFace(family, `url("${ebookFileUrl(book.id, file)}")`, { weight, style, stretch, unicodeRange, display: 'swap' });
      document.fonts.add(font);
      added.push(font);
    } catch {
      /* a weight or range that isn't one: the next font in the list is used */
    }
  }
  return () => added.forEach((font) => document.fonts.delete(font));
}
