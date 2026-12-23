import { describe, expect, it } from 'vitest';
import type { EbookContent } from '../api/types';
import { textFinder } from './carry';

const book = (...documents: string[][]): EbookContent => {
  let n = 0;
  return {
    id: 1, styles: [], fonts: [], files: 0,
    documents: documents.map((sentences) => {
      const first = n;
      return { html: sentences.map((s) => `<p><x-s data-s="${n++}">${s}</x-s></p>`).join(''), root: {}, body: {}, styles: [], first, count: sentences.length };
    }),
  };
};

describe('textFinder', () => {
  it('finds text that is printed in another way', () => {
    const find = textFinder(book(['A preface.'], ['\u201cI do\u00adn\u2019t know,\u201d she said.', 'He laughed.']));
    expect(find("I don't know", 0)).toEqual({ start: [1, 1], end: [1, 14] });
    // Over two sentences, from the middle of one.
    expect(find('she said. He laughed.', 0)).toEqual({ start: [1, 17], end: [2, 11] });
    expect(find('laughed', 9)).toEqual({ start: [2, 3], end: [2, 10] });
    expect(find('nothing like it', 0)).toBeNull();
    expect(find('* * *', 0)).toBeNull();
  });

  it('takes the nearest of several', () => {
    const find = textFinder(book(['Yes.', 'No.', 'Yes.', 'No.', 'No.', 'Yes.']));
    expect([0, 2, 3, 9].map((near) => find('Yes.', near)?.start[0])).toEqual([0, 2, 2, 5]);
  });

  it('counts across the elements a sentence is in', () => {
    const content = book(['x']);
    content.documents[0].html = '<p><x-s data-s="0">The <i>old</i></x-s></p><p><x-s data-s="0"> lamp.</x-s></p>';
    expect(textFinder(content)('old lamp', 0)).toEqual({ start: [0, 4], end: [0, 12] });
  });
});
