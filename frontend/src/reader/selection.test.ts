import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SentenceElements } from '../player/bookPage';
import { paintMarks } from './marks';
import { domPoint, pointsOf, selectedRange, unionRect } from './selection';

let host: HTMLElement;
let root: ShadowRoot;
let sentences: SentenceElements;

beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = host.attachShadow({ mode: 'open' });
  root.innerHTML =
    '<h1>1</h1><p id="p"><x-s data-s="4">It was </x-s><i><x-s data-s="4">late</x-s></i><x-s data-s="4"> then.</x-s><sup>7</sup> <x-s data-s="5">Rain fell.</x-s></p><hr>';
  sentences = new Map();
  for (const el of root.querySelectorAll<HTMLElement>('x-s')) sentences.set(Number(el.dataset.s), [...(sentences.get(Number(el.dataset.s)) ?? []), el]);
});
afterEach(() => {
  host.remove();
  vi.restoreAllMocks();
});

const range = (startContainer: Node, startOffset: number, endContainer: Node, endOffset: number) => ({ startContainer, startOffset, endContainer, endOffset });
const text = (n: number, i = 0) => sentences.get(n)![i].firstChild!;

describe('pointsOf', () => {
  it('counts through the elements of a sentence', () => {
    expect(pointsOf(range(text(4), 3, text(4, 1), 2), sentences)).toEqual({ start: [4, 3], end: [4, 9], text: 'was la' });
    expect(pointsOf(range(text(4, 1), 0, text(5), 4), sentences)).toEqual({ start: [4, 7], end: [5, 4], text: 'late then. Rain' });
  });

  it('leaves out the space around a word', () => {
    expect(pointsOf(range(text(4), 2, text(4), 7), sentences)).toEqual({ start: [4, 3], end: [4, 6], text: 'was' });
  });

  it('keeps to the sentences when it begins or ends between them', () => {
    const p = root.querySelector('p')!;
    expect(pointsOf(range(root.querySelector('h1')!.firstChild!, 0, root.querySelector('hr')!, 0), sentences)).toEqual({
      start: [4, 0], end: [5, 10], text: 'It was late then. Rain fell.',
    });
    expect(pointsOf(range(p, 3, p, 4), sentences)).toBeNull();
    expect(pointsOf(range(root.querySelector('h1')!, 0, p, 0), sentences)).toBeNull();
  });

  it('counts the same with highlights in the text', () => {
    paintMarks(sentences, [{ id: 'a', kind: 'highlight', start: [4, 1], end: [4, 5], color: 'blue', note: '', text: '', created_at_ms: 0, updated_at_ms: 0 }]);
    const end = domPoint(sentences.get(4)!, 6)!;
    expect(pointsOf(range(sentences.get(4)![0].firstChild!, 1, ...end), sentences)).toEqual({ start: [4, 1], end: [4, 6], text: 't was' });
  });
});

it('finds the text a place is in', () => {
  expect(domPoint(sentences.get(4)!, 8)).toEqual([text(4, 1), 1]);
  expect(domPoint(sentences.get(4)!, 99)).toEqual([text(4, 2), 6]);
  expect(domPoint([], 0)).toBeNull();
});

describe('selectedRange', () => {
  const found = () => range(text(4), 0, text(4), 2);

  it('asks the way the browser knows', () => {
    const selection = (more: object) => vi.spyOn(document, 'getSelection').mockReturnValue({ rangeCount: 0, ...more } as unknown as Selection);
    // The standard, and Chrome.
    selection({ getComposedRanges: (o: { shadowRoots?: ShadowRoot[] }) => (o.shadowRoots ? [found()] : []) });
    expect(selectedRange([root])).toMatchObject(found());
    // Safari 17
    selection({
      getComposedRanges: (r: unknown) => {
        if (!(r instanceof ShadowRoot)) throw new TypeError();
        return [found()];
      },
    });
    expect(selectedRange([root])).toMatchObject(found());
    // Older Chrome
    selection({});
    Object.assign(root, { getSelection: () => ({ rangeCount: 1, getRangeAt: found }) });
    expect(selectedRange([root])).toMatchObject(found());
  });

  it('is null for a caret, and for what is selected elsewhere', () => {
    const selection = (r: object) => vi.spyOn(document, 'getSelection').mockReturnValue({ rangeCount: 1, getRangeAt: () => r } as unknown as Selection);
    selection(range(text(4), 1, text(4), 1));
    expect(selectedRange([root])).toBeNull();
    selection(range(document.body, 0, document.body, 1));
    expect(selectedRange([root])).toBeNull();
  });
});

it('only counts the rects that can be seen', () => {
  const view = { top: 0, bottom: 100, left: 0, right: 100 };
  const rects = [new DOMRect(10, 90, 50, 20), new DOMRect(5, 20, 20, 10), new DOMRect(110, 0, 40, 10), new DOMRect(0, 0, 0, 10)];
  expect(unionRect(rects, view)).toEqual({ top: 20, bottom: 100, left: 5, right: 60 });
  expect(unionRect(rects.slice(2), view)).toBeNull();
});
