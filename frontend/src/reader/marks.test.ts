import { describe, expect, it } from 'vitest';
import type { EbookAnnotation, EbookPoint, HighlightColor } from '../api/types';
import type { SentenceElements } from '../player/bookPage';
import { marksIn, paintMarks } from './marks';

let made = 0;
const highlight = (id: string, start: EbookPoint, end: EbookPoint, color: HighlightColor = 'yellow', note = ''): EbookAnnotation => ({
  id, kind: 'highlight', start, end, color, note, text: '', created_at_ms: ++made, updated_at_ms: 0,
});

/** Sentence 1 in three elements, 2 in one. */
function page() {
  const box = document.createElement('div');
  box.innerHTML = '<p><x-s data-s="1">It was </x-s><i><x-s data-s="1">late</x-s></i><x-s data-s="1"> then.</x-s> <x-s data-s="2">Rain fell.</x-s></p>';
  const sentences: SentenceElements = new Map();
  for (const el of box.querySelectorAll<HTMLElement>('x-s')) sentences.set(Number(el.dataset.s), [...(sentences.get(Number(el.dataset.s)) ?? []), el]);
  const marked = () => [...box.querySelectorAll<HTMLElement>('x-h')].map((el) => `${el.dataset.h}:${el.textContent}`);
  return { box, sentences, marked };
}

describe('marksIn', () => {
  it('takes the part of a highlight that is in the sentence', () => {
    const a = highlight('a', [1, 5], [3, 4]);
    expect(marksIn(1, 10, [a])).toMatchObject([{ from: 5, to: 10, goesOn: true }]);
    expect(marksIn(2, 8, [a])).toMatchObject([{ from: 0, to: 8, goesOn: true }]);
    expect(marksIn(3, 8, [a])).toMatchObject([{ from: 0, to: 4, goesOn: false }]);
    expect(marksIn(4, 8, [a])).toEqual([]);
    expect(marksIn(1, 10, [highlight('b', [1, 2], [2, 0])])).toMatchObject([{ goesOn: false }]);
  });

  it('shows the newest where two overlap', () => {
    const [a, b] = [highlight('a', [1, 0], [1, 9]), highlight('b', [1, 3], [1, 5])];
    expect(marksIn(1, 10, [b, a]).map((m) => [m.annotation.id, m.from, m.to])).toEqual([['a', 0, 3], ['b', 3, 5], ['a', 5, 9]]);
  });
});

describe('paintMarks', () => {
  it('splits the text, also over the elements of a sentence, and puts it back', () => {
    const { box, sentences, marked } = page();
    const before = box.innerHTML;
    paintMarks(sentences, [highlight('a', [1, 3], [1, 9], 'pink', 'Why?')]);
    expect(marked()).toEqual(['a:was ', 'a:la']);
    expect(box.textContent).toBe('It was late then. Rain fell.');
    expect(box.querySelector<HTMLElement>('x-h')!.dataset).toMatchObject({ color: 'pink', note: '' });
    paintMarks(sentences, []);
    expect(box.innerHTML).toBe(before);
  });

  it('marks the space between two sentences', () => {
    const { box, sentences } = page();
    paintMarks(sentences, [highlight('a', [1, 0], [2, 4])]);
    expect([...box.querySelectorAll<HTMLElement>('x-h')].map((el) => 'on' in el.dataset)).toEqual([false, false, true, false]);
  });

  it('leaves alone what stays the same', () => {
    const { box, sentences, marked } = page();
    const a = highlight('a', [1, 0], [1, 2]);
    paintMarks(sentences, [a]);
    const mark = box.querySelector('x-h');
    paintMarks(sentences, [a, highlight('b', [2, 0], [2, 4])]);
    expect(box.querySelector('x-h')).toBe(mark);
    expect(marked()).toEqual(['a:It', 'b:Rain']);
    paintMarks(sentences, [{ ...a, color: 'blue' }]);
    expect(box.querySelector<HTMLElement>('x-h')!.dataset.color).toBe('blue');
  });
});
