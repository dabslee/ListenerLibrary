import { afterEach, describe, expect, it } from 'vitest';
import type { EbookContent } from '../api/types';
import { DrawnDocument } from './pageDocument';
import { DEFAULT_READER_PREFS } from './prefs';

const p = (sentence: number, style: string, tag = 'p') => `<${tag} style="display:block;${style}"><x-s data-s="${sentence}">Text.</x-s></${tag}>`;
const draw = (html: string, paragraphs: 'book' | 'loose') => {
  const content = {
    id: 1, title: '', author: '', contents: [], styles: [], fonts: [], documents: [{ html, root: {}, body: {}, styles: [], first: 0, count: 9 }],
  } as unknown as EbookContent;
  const doc = new DrawnDocument(content, 0, { ...DEFAULT_READER_PREFS, paragraphs });
  document.body.append(doc.host);
  doc.fit(300, 0);
  return doc;
};
/** Per sentence: what it has on top of the reader's spacing, or null when the book's stays. */
const extras = (doc: DrawnDocument) =>
  doc.numbers.map((n) => {
    const el = doc.sentences.get(n)![0].parentElement!;
    return el.hasAttribute('data-gap') ? el.style.getPropertyValue('--reader-extra') : null;
  });

describe('the gaps between paragraphs', () => {
  afterEach(() => document.body.replaceChildren());

  it('are found, with the larger one of a new scene', () => {
    const doc = draw(p(0, 'margin-top:48px') + p(1, '') + p(2, '') + p(3, 'margin-top:48px') + p(4, ''), 'loose');
    expect(extras(doc)).toEqual([null, '', '', '3em', '']);
    expect(doc.root.querySelectorAll('[data-gap-below]')).toHaveLength(4);
  });

  it('are only those between two paragraphs, also when they are divs', () => {
    const doc = draw(`<h2>Title</h2>${p(0, '', 'div')}${p(1, '', 'div')}<div>${p(2, '')}</div><p> </p>${p(3, '')}`, 'loose');
    expect(extras(doc)).toEqual([null, '', null, null]);
  });

  it("are left alone until the reader picks another than the book's", () => {
    const doc = draw(p(0, '') + p(1, ''), 'book');
    expect(extras(doc)).toEqual([null, null]);
    doc.setPrefs({ ...DEFAULT_READER_PREFS, paragraphs: 'tight' });
    doc.fit(300, 0);
    expect(extras(doc)).toEqual([null, '']);
  });
});
