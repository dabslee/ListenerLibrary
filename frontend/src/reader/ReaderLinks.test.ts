import { describe, expect, it } from 'vitest';
import { noteHtml, seemsNote } from './ReaderLinks';

function find(html: string, id = 'n') {
  const box = document.createElement('div');
  box.innerHTML = html;
  return box.querySelector(`[id="${id}"]`)!;
}

describe('noteHtml', () => {
  it('has all of the note, wherever in it the link leads', () => {
    expect(noteHtml(find('<ol><li id="n"><p>One.</p><p>Two.</p></li></ol>'))).toBe('<p>One.</p><p>Two.</p>');
    expect(noteHtml(find('<aside><p><a id="n"></a>One.</p><p>Two.</p></aside>'))).toBe('<p><a id="n"></a>One.</p><p>Two.</p>');
    expect(noteHtml(find('<dl><dt id="n">1</dt><dd>One.</dd></dl>'))).toBe('One.');
  });

  it('leaves out the way back, and what is marked on the page', () => {
    const html = '<p id="n"><x-s data-s="1" data-now=""><x-h data-h="a">On</x-h>e.</x-s> <a data-to="2#c">Back</a><a data-to="2#c">↩</a> See <a data-to="3#x">there</a></p>';
    expect(noteHtml(find(html))).toBe('<x-s data-s="1">One.</x-s>  See <a data-to="3#x">there</a>');
  });

  it('is empty for a chapter', () => {
    expect(noteHtml(find('<div id="n"><h1>2</h1><p>It began.</p></div>'))).toBe('');
    expect(noteHtml(find('<p id="n"></p>'))).toBe('');
  });
});

it('takes a number that leads to something short for a footnote', () => {
  const note = find('<p id="n">1. A ledger.</p>');
  for (const label of ['1', '[12]', '*', '†', ' a ']) expect(seemsNote(note, label)).toBe(true);
  for (const label of ['Chapter 1', 'here', '']) expect(seemsNote(note, label)).toBe(false);
  expect(seemsNote(find(`<p id="n">${'long '.repeat(400)}</p>`), '1')).toBe(false);
  expect(seemsNote(find('<h2 id="n">1</h2>'), '1')).toBe(false);
});
