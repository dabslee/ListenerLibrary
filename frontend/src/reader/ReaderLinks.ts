// What a link in the book leads to: a footnote is shown next to the page, and
// anything else is gone to.

/** The number or sign of a footnote. */
const NOTE_SIGN = /^[\s([]*(?:\d{1,4}|[*†‡§¶]{1,4}|[a-z])[\s)\].]*$/i;
/** Longer than this it is part of the book, not a note. */
const NOTE_CHARS = 1500;
/** The link in a note that leads back to its number. */
const WAY_BACK = /^\s*(?:[^\p{L}\p{N}]*|back|return)\s*$/iu;
const BLOCKS = 'aside, li, dd, p, td, blockquote, div, section';

/** What there is to read at `el`: an address is often on something empty at the start of the note. */
function noteAt(el: Element): Element {
  const block = el.closest('dt')?.nextElementSibling ?? el.closest(BLOCKS) ?? el;
  // `<li id><p>`, or `<aside><p><a id>`: all of it.
  const whole = block.matches('p') ? block.closest('li, aside, dd') : null;
  return whole && (whole.textContent?.length ?? 0) <= NOTE_CHARS ? whole : block;
}

/** Whether a link reading `label` to `el` is to a footnote, where the book doesn't say so. */
export function seemsNote(el: Element, label: string): boolean {
  if (!NOTE_SIGN.test(label) || el.closest('h1, h2, h3, h4, h5, h6')) return false;
  const { length } = noteAt(el).textContent?.trim() ?? '';
  return length > 0 && length <= NOTE_CHARS;
}

/** The note at `el`; '' when there is nothing in it, or too much. */
export function noteHtml(el: Element): string {
  const note = noteAt(el).cloneNode(true) as Element;
  if (!note.textContent?.trim() || note.textContent.length > NOTE_CHARS * 4 || note.querySelector('h1, h2')) return '';
  // As it is in the page, some of it may be marked.
  for (const mark of note.querySelectorAll('x-h')) mark.replaceWith(...mark.childNodes);
  for (const s of note.querySelectorAll('x-s')) for (const name of ['data-now', 'data-flash', 'aria-current']) s.removeAttribute(name);
  for (const a of note.querySelectorAll('a[data-to]')) if (WAY_BACK.test(a.textContent ?? '')) a.remove();
  return note.innerHTML;
}
