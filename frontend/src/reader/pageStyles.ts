// How the pages of a book look in the e-reader: the reader's text settings on
// top of the book's own CSS, and what keeps that CSS from getting in the way of
// cutting the text into pages.

import type { EbookContent } from '../api/types';
import { fontStack } from '../lib/fonts';
import type { PageLook } from '../player/bookPage';
import type { ReaderPrefs } from './prefs';

const SCALE = 'var(--reader-scale,1)';
/** What the browser takes the words for, in px. `smaller` and `larger` go by the text around them. */
const SIZE_WORDS: Record<string, number> = {
  'xx-small': 9, 'x-small': 10, small: 13, medium: 16, large: 18, 'x-large': 24, 'xx-large': 32, 'xxx-large': 48,
};
/** A length that doesn't go by the size of the text around it. */
const ABSOLUTE = /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px|pt|pc|in|cm|mm|q|rem|rlh|[sld]?v(?:w|h|i|b|min|max))$/i;
const RELATIVE = /^\+?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:%|em|ex|ch|cap|ic|lh)$|^(?:smaller|larger)$/i;
const HAS_ABSOLUTE = /\d(?:px|pt|pc|in|cm|mm|q|rem|rlh|[sld]?v(?:w|h|i|b|min|max))\b/i;
const HAS_RELATIVE = /\d(?:%|(?:em|ex|ch|cap|ic|lh)\b)/i;

/** A font size or line height, scaled when it is absolute. */
function scaled(size: string): string {
  const word = SIZE_WORDS[size.toLowerCase()];
  if (word) return `calc(${word}px*${SCALE})`;
  const isSum = size.includes('(') && HAS_ABSOLUTE.test(size) && !HAS_RELATIVE.test(size);
  return ABSOLUTE.test(size) || isSum ? `calc(${size}*${SCALE})` : size;
}

/** `italic 12px/1.5 Some Font`: the size is the first word that can be one. */
function scaledFont(value: string): string {
  const words = value.replace(/\s*\/\s*/g, '/').split(' ');
  for (let i = 0; i < words.length; i++) {
    const [size, height] = words[i].split('/');
    if (RELATIVE.test(size) || ABSOLUTE.test(size) || SIZE_WORDS[size.toLowerCase()]) {
      words[i] = scaled(size) + (height === undefined ? '' : `/${scaled(height)}`);
      break;
    }
  }
  return words.join(' ');
}

const BLOCKS: Record<string, string> = {
  flex: 'block', grid: 'block', '-webkit-box': 'block', '-webkit-flex': 'block', '-ms-flexbox': 'block',
  'inline-flex': 'inline-block', 'inline-grid': 'inline-block',
};

/** Negative lengths: out of the column, and onto the one next to it. */
const NEGATIVE = /(^|\s)-(?=[\d.])[^\s()]+/g;

/**
 * The book's CSS (or a `style` attribute), with absolute text sizes that go by
 * the reader's, and what can't be cut into pages, or would stick out of them, as
 * plain blocks. The server
 * wrote it as `name:value;`.
 */
export function readerCss(css: string): string {
  return css.replace(/(^|[;{])(font-size|line-height|font|display|text-align|position|left|right|margin|margin-left|margin-right|white-space|text-wrap):([^;{}]*)(?=[;}]|$)/gi, (all, start: string, name: string, raw: string) => {
    const important = /\s*!important\s*$/i.exec(raw)?.[0] ?? '';
    const value = raw.slice(0, raw.length - important.length).trim();
    const property = name.toLowerCase();
    let changed = value;
    if (property === 'font') changed = scaledFont(value);
    else if (property === 'display') changed = BLOCKS[value.toLowerCase()] ?? value;
    else if (property === 'text-align') {
      // Only running text is aligned another way: a title stays centered.
      if (/^justify$/i.test(value)) changed = 'var(--reader-justified,justify)';
      else if (/^(?:left|start)$/i.test(value)) changed = `var(--reader-ragged,${value})`;
    } else if (property === 'position') changed = /^(?:absolute|fixed|(?:-webkit-)?sticky)$/i.test(value) ? 'static' : value;
    else if (property === 'left' || property === 'right') changed = 'auto';
    else if (property.startsWith('margin')) changed = value.replace(NEGATIVE, '$10');
    else if (property === 'white-space') changed = ({ nowrap: 'normal', pre: 'pre-wrap' } as Record<string, string>)[value.toLowerCase()] ?? value;
    else if (property === 'text-wrap') changed = /nowrap/i.test(value) ? 'wrap' : value;
    else changed = scaled(value);
    return changed === value ? all : `${start}${name}:${changed}${important}`;
  });
}

/** Per book, as every one of its documents uses the same few style sheets. */
const rewritten = new WeakMap<EbookContent, Map<string, string>>();

const BEFORE = `
html, body { display: block; margin: 0; }
html {
  font-family: Georgia, 'Iowan Old Style', serif;
  font-size: 100%;
  line-height: 1.5;
  text-align: var(--reader-ragged, start);
  -webkit-hyphens: auto;
  hyphens: auto;
  orphans: 2;
  widows: 2;
}
:where(h1, h2, h3, h4, h5, h6) { break-after: avoid; break-inside: avoid; -webkit-hyphens: manual; hyphens: manual; }
:where(html *) { max-width: 100%; box-sizing: border-box; }
:where(img[width][height]) { height: auto; }
:where(sup, sub) { line-height: 0; }
${[10, 13, 16, 18, 24, 32, 48].map((px, i) => `font[size="${i + 1}"] { font-size: calc(${px}px * ${SCALE}); }`).join('\n')}
`;

/**
 * After the book's own styles. Whatever has a height or scrolls can't go on on
 * the next page, and the margins around the text are the reader's to choose.
 */
const AFTER = `
html, body {
  display: block !important; float: none !important; position: static !important; columns: auto !important;
  width: auto !important; min-width: 0 !important; max-width: none !important;
  height: auto !important; min-height: 0 !important; max-height: none !important;
  margin: 0 !important; padding: 0 !important; border: 0 !important; overflow: visible !important;
}
html, body, body * {
  writing-mode: horizontal-tb !important; contain: none !important; content-visibility: visible !important; container-type: normal !important;
  -webkit-user-select: text !important; user-select: text !important;
}
body * {
  min-width: 0 !important; columns: auto !important; zoom: 1 !important;
  transform: none !important; translate: none !important; rotate: none !important; scale: none !important;
}
body *:not(img, hr, :empty) {
  height: auto !important; min-height: 0 !important; max-height: none !important; aspect-ratio: auto !important;
  overflow: visible !important; -webkit-line-clamp: none !important;
}
:empty:not(img) { max-height: calc(var(--reader-h) / 3) !important; }
/* A line has some room below what stands on it. */
img {
  max-width: 100% !important; max-height: calc(var(--reader-h) - 1.5em) !important; min-height: 0 !important;
  object-fit: contain; break-inside: avoid;
}
img[data-tall] { height: auto !important; }
pre { white-space: pre-wrap; }
/* Found by fitting (pageDocument.ts). */
[data-wide] { width: 100% !important; font-size: 0.8em !important; }
[data-wide] * { width: auto !important; overflow-wrap: anywhere !important; }
[data-tight] { margin-left: 0 !important; margin-right: 0 !important; padding-left: 0 !important; padding-right: 0 !important; width: auto !important; }
[data-whole] { display: block !important; float: none !important; width: auto !important; }

[data-s] { border-radius: 3px; }
a[data-to] { color: var(--ll-accent); text-decoration: underline; text-underline-offset: 0.15em; cursor: pointer; }
a[data-to]:focus-visible, x-h:focus-visible { outline: 2px solid var(--ll-accent); outline-offset: 1px; }
x-h {
  --mark: var(--mark-yellow);
  background: color-mix(in srgb, var(--mark) var(--mark-strength, 50%), transparent);
  -webkit-box-decoration-break: clone; box-decoration-break: clone;
  cursor: pointer;
}
x-h[data-color=blue] { --mark: var(--mark-blue); }
x-h[data-color=pink] { --mark: var(--mark-pink); }
x-h[data-color=orange] { --mark: var(--mark-orange); }
/* Over the space to the next sentence, which is in the highlight too. */
x-h[data-on] { padding-right: 0.24em; margin-right: -0.24em; }
x-h[data-note] { text-decoration: underline dotted 2px; text-underline-offset: 0.18em; }
[data-now] {
  background: color-mix(in srgb, var(--ll-accent) 26%, transparent);
  -webkit-box-decoration-break: clone; box-decoration-break: clone;
}
[data-now] x-h { background: color-mix(in srgb, var(--mark) var(--mark-strength, 50%), color-mix(in srgb, var(--ll-accent) 26%, transparent)); }
[data-flash], [data-flash] x-h { background: #ffe27a; color: #1c1600; }
::selection { background: color-mix(in srgb, var(--ll-accent) 38%, transparent); }
`;

export function pageLook(content: EbookContent): PageLook {
  let known = rewritten.get(content);
  if (!known) rewritten.set(content, (known = new Map()));
  const all = known;
  return {
    before: BEFORE,
    after: AFTER,
    rewrite: (css) => {
      let changed = all.get(css);
      if (changed === undefined) all.set(css, (changed = readerCss(css)));
      return changed;
    },
  };
}

const LINE_HEIGHTS = { tight: 1.25, normal: 1.5, loose: 1.85 } as const;
/** In em. What the book has more than usual above a paragraph (paragraphExtras) is added. */
const PARAGRAPH_GAPS = { tight: 0, normal: 0.6, loose: 1.2 } as const;
/** Is written in a font of its own, which says what it is. */
const CODE = 'pre, code, kbd, samp, tt';

/** The reader's text settings, as CSS that comes last. */
export function settingsCss({ size, font, bold, spacing, paragraphs, align }: ReaderPrefs): string {
  // On what the page is in: many books set `html { font-size: 100% }`.
  const rules = [`:host { --reader-scale: ${size / 100}; font-size: ${(18 * size) / 100}px; }`];
  if (align === 'left') rules.push('html { --reader-justified: left; }');
  if (align === 'justify') rules.push('html { --reader-ragged: justify; }');
  if (font !== 'book') rules.push(`html, body, body *:not(${CODE}, :is(${CODE}) *) { font-family: ${fontStack(font)} !important; }`);
  if (bold) {
    rules.push('html, body, body * { font-weight: 700 !important; }');
    rules.push(':is(h1, h2, h3, h4, h5, h6, b, strong), :is(h1, h2, h3, h4, h5, h6, b, strong) * { font-weight: 900 !important; }');
  }
  if (spacing !== 'book') {
    rules.push(`html, body, body * { line-height: ${LINE_HEIGHTS[spacing]} !important; }`);
    rules.push('sup, sub, sup *, sub * { line-height: 0 !important; }');
  }
  if (paragraphs !== 'book') {
    // Marked in pageDocument.ts.
    rules.push(`[data-gap] { margin-top: calc(${PARAGRAPH_GAPS[paragraphs]}em + var(--reader-extra, 0em)) !important; }`);
    rules.push('[data-gap-below] { margin-bottom: 0 !important; }');
  }
  return rules.join('\n');
}
