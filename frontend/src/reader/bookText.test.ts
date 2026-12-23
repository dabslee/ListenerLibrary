import { describe, expect, it } from 'vitest';
import type { EbookChapter, EbookContent, EbookDocument } from '../api/types';
import {
  bookText, chapterAt, chaptersOf, describePlace, documentOf, fractionOf, LOCATION_CHARS, locationCount, locationOf, MOST_MATCHES, placeOf, searchBook,
  sentenceAtFraction, sentenceAtLocation, shorten,
} from './bookText';

const page = (first: number, count: number, html: string): EbookDocument => ({ html, root: {}, body: {}, styles: [], first, count });
const s = (n: number, text: string) => `<x-s data-s="${n}">${text}</x-s>`;
const book = (documents: EbookDocument[], more: Partial<EbookContent> = {}): EbookContent => ({ id: 1, documents, styles: [], fonts: [], files: 0, ...more });

const rain = book([
  page(0, 0, '<img data-file="0" alt="Cover">'),
  page(0, 2, `<h1>${s(0, 'One')}</h1><p>${s(1, 'It was ')}<i>${s(1, 'very')}</i><sup><a>1</a></sup>${s(1, ' late &amp;\n dark &lt;3')}</p>`),
  page(2, 0, '<img data-file="1" alt="Map">'),
  page(2, 2, `<p>${s(2, 'Rain fell on the keeper\u2019s roof.')} ${s(3, 'It stop\u00adped.')}</p>`),
]);
/** `count` sentences of 50 characters. */
const even = (count: number) =>
  book([page(0, count, Array.from({ length: count }, (_, i) => s(i, `${i}`.padStart(50, 'x'))).join(' '))]);

describe('bookText', () => {
  it('reads the sentences, also those in pieces', () => {
    expect(bookText(rain)).toEqual({
      sentences: ['One', 'It was very late & dark <3', 'Rain fell on the keeper\u2019s roof.', 'It stopped.'],
      before: [0, 3, 29, 60, 71],
    });
    expect(bookText(rain)).toBe(bookText(rain));
  });

  it('keeps words apart that a line break is between', () => {
    expect(bookText(book([page(0, 1, `${s(0, '***')}<br>${s(0, 'Later')}`)])).sentences).toEqual(['*** Later']);
  });

  it('is quick for a long book', () => {
    const words = 'The old keeper carried a brass lantern up the three hundred steps of the tower. ';
    const documents = Array.from({ length: 100 }, (_, d) =>
      page(d * 1000, 1000, Array.from({ length: 1000 }, (_x, i) => `<p>${s(d * 1000 + i, words)}</p>`).join('')),
    );
    const long = book(documents);
    const from = performance.now();
    const text = bookText(long);
    expect(text.sentences).toHaveLength(100_000);
    searchBook(text, 'nothing like it');
    const ready = performance.now();
    searchBook(text, 'also not in it');
    // Far more than it takes: this is about not being quadratic.
    expect(ready - from).toBeLessThan(5000);
    expect(performance.now() - ready).toBeLessThan(500);
  });
});

describe('places', () => {
  it('counts locations', () => {
    const text = bookText(even(9)); // three to a location
    expect(LOCATION_CHARS).toBe(150);
    expect(locationCount(text)).toBe(3);
    expect([0, 2, 3, 8, 99, -1].map((n) => locationOf(text, n))).toEqual([1, 1, 2, 3, 3, 1]);
    expect([1, 2, 3, 0, 99].map((n) => sentenceAtLocation(text, n))).toEqual([0, 3, 6, 0, 6]);
  });

  it('is in the middle of a sentence longer than a location', () => {
    const text = bookText(book([page(0, 3, s(0, 'a'.repeat(100)) + s(1, 'b'.repeat(400)) + s(2, 'c'.repeat(20)))]));
    expect([1, 2, 3, 4].map((n) => sentenceAtLocation(text, n))).toEqual([0, 1, 1, 2]);
  });

  it('goes from a sentence to a fraction and back', () => {
    const text = bookText(even(700));
    expect(fractionOf(text, 0)).toBe(0);
    expect(fractionOf(text, 350)).toBe(0.5);
    for (let n = 0; n < 700; n++) expect(sentenceAtFraction(text, fractionOf(text, n))).toBe(n);
    expect(sentenceAtFraction(text, 1)).toBe(699);
    expect(sentenceAtFraction(text, 7)).toBe(699);
  });

  it('copes with a book without text', () => {
    const text = bookText(book([page(0, 0, '<img data-file="0">')]));
    expect([locationCount(text), locationOf(text, 0), sentenceAtLocation(text, 1), fractionOf(text, 0), sentenceAtFraction(text, 0.5)]).toEqual([1, 1, 0, 0, 0]);
  });

  it('finds the document a sentence is in', () => {
    expect([0, 1, 2, 3].map((n) => documentOf(rain.documents, n))).toEqual([1, 1, 3, 3]);
    expect(documentOf([], 0)).toBe(0);
    expect(documentOf([page(0, 1, ''), page(1, 0, '')], 1)).toBe(0);
    expect(placeOf(rain, 2)).toEqual({ document: 3, sentence: 2 });
  });
});

describe('chapters', () => {
  const chapter = (title: string, document: number, sentence: number, level = 0): EbookChapter => ({ title, level, document, sentence });

  it('are the first sentences of a book without a table of contents', () => {
    expect(chaptersOf(rain)).toEqual([chapter('One', 1, 0), chapter('Rain fell on the keeper\u2019s roof.', 3, 2)]);
    expect(chaptersOf(rain)).toBe(chaptersOf(rain));
    const contents = [chapter('Rain', 3, 2)];
    expect(chaptersOf({ ...rain, contents })).toBe(contents);
    expect(chaptersOf({ ...rain, contents: [] })).toHaveLength(2);
  });

  it('finds the one a place is in, in any order', () => {
    const chapters = [chapter('Two', 3, 2), chapter('Part', 1, 0), chapter('One', 1, 0, 1), chapter('Map', 2, 2)];
    const at = (document: number, sentence: number) => chapterAt(chapters, { document, sentence });
    expect(at(0, 0)).toBe(-1);
    expect(at(1, 0)).toBe(2); // the last of those that share it
    expect(at(1, 1)).toBe(2);
    expect(at(2, 2)).toBe(3);
    expect(at(3, 3)).toBe(0);
    expect(chapterAt([], { document: 0, sentence: 0 })).toBe(-1);
  });

  it('says where a sentence is', () => {
    expect(describePlace(rain, 3)).toEqual({ chapter: 'Rain fell on the keeper\u2019s roof.', location: 1 });
    expect(describePlace({ ...rain, contents: [chapter('Two', 3, 2)] }, 0)).toEqual({ chapter: '', location: 1 });
  });

  it('shortens a title at a word', () => {
    expect(shorten('Short', 10)).toBe('Short');
    expect(shorten('Once upon a time, there was', 18)).toBe('Once upon a time…');
    expect(shorten('x'.repeat(30), 10)).toBe(`${'x'.repeat(10)}…`);
  });
});

describe('searchBook', () => {
  const text = bookText(rain);
  const found = (query: string) => searchBook(text, query).matches.map((m) => [m.sentence, m.match]);

  it('ignores capitals, curly quotes and spaces', () => {
    expect(found("KEEPER'S  roof")).toEqual([[2, 'keeper\u2019s roof']]);
    expect(found(' it ')).toEqual([[1, 'It'], [3, 'It']]);
    expect(found('stopped')).toEqual([[3, 'stopped']]);
    expect(found('<3')).toEqual([[1, '<3']]);
    expect(found('nowhere')).toEqual([]);
    expect(searchBook(text, '  ')).toEqual({ matches: [], total: 0 });
  });

  it('goes on in the next sentence', () => {
    expect(searchBook(text, 'roof. it').matches).toEqual([
      { sentence: 2, before: '…& dark <3 Rain fell on the keeper\u2019s ', match: 'roof. It', after: ' stopped.' },
    ]);
    const japanese = bookText(book([page(0, 2, s(0, '\u96e8\u3060\u3002') + s(1, '\u591c\u3060\u3002'))]));
    expect(searchBook(japanese, '\u3060\u3002\u591c').matches[0].sentence).toBe(0);
  });

  it('gives a match in a letter that is longer in small letters its place', () => {
    const turkish = bookText(book([page(0, 1, s(0, '\u0130\u0130\u0130 stanbul'))]));
    expect(searchBook(turkish, 'STAN').matches[0]).toMatchObject({ before: '\u0130\u0130\u0130 ', match: 'stan', after: 'bul' });
  });

  it('shows whole words around it, and counts beyond the limit', () => {
    const many = bookText(book([page(0, 1, s(0, 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi'))]));
    const [match] = searchBook(many, 'kappa').matches;
    expect(match).toMatchObject({ before: '…gamma delta epsilon zeta eta theta iota ', after: ' lambda mu nu xi omicron pi rho sigma…' });
    expect(searchBook(many, 'a', 2)).toMatchObject({ matches: [{}, {}], total: 16 });
    const same = bookText(book([page(0, 1, s(0, 'na '.repeat(MOST_MATCHES + 10)))]));
    expect(searchBook(same, 'na').total).toBe(MOST_MATCHES);
  });
});
