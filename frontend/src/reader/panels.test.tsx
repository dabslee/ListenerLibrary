import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EbookAnnotation, EbookContent } from '../api/types';
import { ToastProvider } from '../components/Toasts';
import { bookText } from './bookText';
import { sentenceFor } from './ContentsPanel';
import type { BookNotes } from './notes';
import { ContentsPanel, FootnotePanel, LookupPanel, NotebookPanel, SearchPanel, SelectionMenu, SettingsPanel } from './panels';
import { DEFAULT_READER_PREFS, getReaderPrefs, reloadReaderPrefs, setReaderPrefs } from './prefs';
import { menuPlace } from './SelectionMenu';

const s = (n: number, text: string) => `<x-s data-s="${n}">${text}</x-s>`;
/** Four chapters of ten sentences, each 150 characters: a location. */
const content: EbookContent = {
  id: 1, title: 'The Lamp', author: 'E. Example', styles: [], fonts: [], files: 0,
  documents: [0, 1, 2, 3].map((d) => ({
    html: Array.from({ length: 10 }, (_, i) => s(d * 10 + i, `Lantern ${d * 10 + i} `.padEnd(149, 'x') + '.')).join(' '),
    root: {}, body: {}, styles: [], first: d * 10, count: 10,
  })),
  contents: [0, 1, 2, 3].map((d) => ({ title: `Chapter ${d + 1}`, level: d === 2 ? 1 : 0, document: d, sentence: d * 10 })),
};
const show = (panel: ReactElement) => render(<ToastProvider>{panel}</ToastProvider>);
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const onClose = vi.fn();
const onGo = vi.fn();

beforeEach(() => {
  localStorage.clear();
  reloadReaderPrefs();
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('a panel', () => {
  it('takes the focus and gives it back, and closes', () => {
    const above = vi.fn();
    const opener = (open: boolean) => (
      <div onClick={above} onKeyDown={above}>
        <button>Open</button>
        {open && <SettingsPanel onClose={onClose} />}
      </div>
    );
    const view = render(opener(false));
    button('Open').focus();
    view.rerender(opener(true));
    const dialog = screen.getByRole('dialog', { name: 'Display' });
    expect(document.activeElement).toBe(dialog);
    fireEvent.click(button('Close'));
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(3);
    fireEvent.keyDown(dialog, { key: 'ArrowRight' });
    expect(above).not.toHaveBeenCalled();
    view.rerender(opener(false));
    expect(document.activeElement).toBe(button('Open'));
  });
});

describe('SettingsPanel', () => {
  it('changes how the page looks', () => {
    show(<SettingsPanel onClose={onClose} />);
    fireEvent.click(button('Larger text'));
    expect(screen.getByText('110%')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'Sepia' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Merriweather' }));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Margins' })).getByRole('radio', { name: 'Wide' }));
    fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Paragraph spacing' })).getByRole('radio', { name: 'Loose' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Bold' }));
    fireEvent.click(screen.getByRole('switch', { name: 'Highlight the sentence being read' }));
    expect(getReaderPrefs()).toMatchObject({ size: 110, theme: 'sepia', font: 'merriweather', margins: 'wide', spacing: 'book', paragraphs: 'loose', bold: true, markSpoken: false });
    fireEvent.click(screen.getByRole('radio', { name: 'Scroll' }));
    expect(screen.queryByRole('radiogroup', { name: 'Columns' })).toBeNull();
  });

  it('stops at the largest text', () => {
    setReaderPrefs({ size: 300 });
    show(<SettingsPanel onClose={onClose} />);
    fireEvent.click(button('Larger text'));
    expect(getReaderPrefs().size).toBe(300);
    expect(button('Larger text').getAttribute('aria-disabled')).toBe('true');
  });

  it('goes back to the defaults, but stays in the reader', () => {
    setReaderPrefs({ view: 'reader', size: 70, tapToPlay: true });
    show(<SettingsPanel onClose={onClose} />);
    fireEvent.click(button('Reset'));
    expect(getReaderPrefs()).toEqual({ ...DEFAULT_READER_PREFS, view: 'reader' });
    expect(button('Reset').getAttribute('aria-disabled')).toBe('true');
  });
});

describe('ContentsPanel', () => {
  const open = () => show(<ContentsPanel content={content} place={{ document: 1, sentence: 13 }} onGo={onGo} onClose={onClose} />);

  it('lists the chapters, and goes to one', () => {
    open();
    const current = screen.getAllByRole('button', { current: true });
    expect(current.map((b) => b.textContent)).toEqual(['Chapter 225%']);
    expect(screen.getByText('Location 14 of 40')).toBeTruthy();
    fireEvent.click(button(/Chapter 3/));
    expect(onGo).toHaveBeenCalledWith({ document: 2, sentence: 20 });
  });

  it('goes to a percentage or location, and says when there is none', () => {
    open();
    const field = screen.getByRole('textbox', { name: 'Go to' });
    const submit = (value: string) => {
      fireEvent.change(field, { target: { value } });
      fireEvent.click(button('Go'));
    };
    submit('nonsense');
    expect(screen.getByRole('alert').textContent).toBe('Enter a percentage up to 100%, or a location from 1 to 40.');
    expect(document.activeElement).toBe(field);
    expect(onGo).not.toHaveBeenCalled();
    submit('75%');
    expect(onGo).toHaveBeenLastCalledWith({ document: 3, sentence: 30 });
    submit('12');
    expect(onGo).toHaveBeenLastCalledWith({ document: 1, sentence: 11 });
  });

  it('understands how a place can be written', () => {
    const text = bookText(content);
    expect(['50%', ' 50 % ', '50,0%', 'Location 21', 'loc. 21', '1', '40', '0%'].map((v) => sentenceFor(text, v))).toEqual([20, 20, 20, 20, 20, 0, 39, 0]);
    expect(['', '%', '101%', '0', '41', '1.5', '-3', '3 apples'].map((v) => sentenceFor(text, v))).toEqual(Array(8).fill(null));
    // 1,200 is over this book's end, but is a number.
    expect(sentenceFor({ sentences: Array(2000).fill('x'.repeat(150)), before: Array.from({ length: 2001 }, (_, i) => i * 150) }, '1,200')).toBe(1199);
  });
});

describe('SearchPanel', () => {
  it('finds text as it is typed, and goes there', async () => {
    show(<SearchPanel content={content} onGo={onGo} onClose={onClose} />);
    const field = screen.getByRole('searchbox');
    expect(document.activeElement).toBe(field);
    expect(screen.getByRole('status').textContent).toBe('');
    fireEvent.change(field, { target: { value: 'lantern 1' } });
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('11 results'));
    const results = within(screen.getByRole('list', { name: 'Results' })).getAllByRole('button');
    expect(results).toHaveLength(11);
    expect(results[0].querySelector('mark')?.textContent).toBe('Lantern 1');
    expect(results[1].textContent).toContain('Chapter 2Location 11');
    fireEvent.click(results[1]);
    expect(onGo).toHaveBeenCalledWith({ document: 1, sentence: 10 }, { flash: 10 });
    cleanup();
    // Opened again to go to the next one.
    show(<SearchPanel content={content} onGo={onGo} onClose={onClose} />);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('lantern 1');
  });

  it('starts with what was selected', () => {
    show(<SearchPanel content={content} initialQuery="nowhere" onGo={onGo} onClose={onClose} />);
    expect(screen.getByRole('status').textContent).toBe('No results');
    cleanup();
    show(<SearchPanel content={content} onGo={onGo} onClose={onClose} />);
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('nowhere');
  });
});

describe('NotebookPanel', () => {
  const note = (id: string, sentence: number, changes: Partial<EbookAnnotation>): EbookAnnotation => ({
    id, kind: 'highlight', start: [sentence, 0], end: [sentence, 5], color: 'yellow', note: '', text: id, created_at_ms: 1, updated_at_ms: 1, ...changes,
  });
  const annotations = [note('a bookmark', 0, { kind: 'bookmark' }), note('plain', 5, {}), note('noted', 25, { note: 'Look this up', color: 'pink' })];
  const notes = (list = annotations): BookNotes => ({
    annotations: list, opened: null, elsewhere: null, gone: false, problem: null, addHighlight: vi.fn(), addBookmark: vi.fn(), change: vi.fn(), remove: vi.fn(), setReading: vi.fn(),
  });
  const open = (all = notes()) => {
    show(<NotebookPanel content={content} notes={all} onGo={onGo} onClose={onClose} />);
    return all;
  };
  const entries = () => screen.queryAllByRole('listitem');
  const filter = (name: string) => fireEvent.click(button(name));

  it('shows and filters them, and goes to one', () => {
    open();
    expect(entries()).toHaveLength(3);
    filter('Highlights');
    expect(entries()).toHaveLength(2);
    filter('Notes');
    expect(entries().map((e) => e.querySelector('.notebook-note')?.textContent)).toEqual(['Look this up']);
    expect(screen.getByText('Chapter 3')).toBeTruthy();
    filter('Bookmarks');
    fireEvent.click(button(/a bookmark/));
    expect(onGo).toHaveBeenCalledWith({ document: 0, sentence: 0 }, { flash: 0 });
  });

  it('has the bookmarks made in the player, without a note to change', () => {
    const audio = { id: 9, name: 'Good part', track: { id: 1, name: 'Track' }, position: 75, playlist: null, shuffle: false };
    const all = { ...notes(), annotations: [...annotations, { ...note('audio-9', 30, { kind: 'bookmark', note: 'Good part', text: 'Lantern 30' }), audio }] };
    open(all);
    const last = within(entries()[3]);
    last.getByText('Good part');
    expect(entries()[3].textContent).toContain('From the player, at 1:15');
    expect(last.queryByRole('button', { name: 'Edit note' })).toBeNull();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(last.getByRole('button', { name: 'Delete' }));
    expect(confirm).toHaveBeenCalledWith('Delete the bookmark "Good part"?');
    expect(all.remove).toHaveBeenCalledWith('audio-9');
    filter('Notes');
    expect(entries()).toHaveLength(1);
    filter('Bookmarks');
    expect(entries()).toHaveLength(2);
  });

  it('changes the color and the note', () => {
    const { change } = open();
    const last = within(entries()[2]);
    expect(last.getByRole('button', { name: 'Pink' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(last.getByRole('button', { name: 'Blue' }));
    expect(change).toHaveBeenCalledWith('noted', { color: 'blue' });
    fireEvent.click(last.getByRole('button', { name: 'Edit note' }));
    const field = last.getByRole('textbox', { name: 'Note' }) as HTMLTextAreaElement;
    expect(field.value).toBe('Look this up');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(change).toHaveBeenCalledTimes(1);
    fireEvent.click(last.getByRole('button', { name: 'Edit note' }));
    fireEvent.change(last.getByRole('textbox', { name: 'Note' }), { target: { value: ' Done that ' } });
    fireEvent.click(last.getByRole('button', { name: 'Done' }));
    expect(change).toHaveBeenLastCalledWith('noted', { note: 'Done that' });
  });

  it('asks before it deletes', () => {
    const { remove } = open();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    const last = within(entries()[2]).getByRole('button', { name: 'Delete' });
    fireEvent.click(last);
    expect(confirm).toHaveBeenCalledWith('Delete this highlight and its note?');
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(last);
    expect(remove).toHaveBeenCalledWith('noted');
    expect(document.activeElement).toBe(screen.getByRole('list', { name: 'Notebook' }));
    filter('Bookmarks');
    fireEvent.click(button('Delete'));
    expect(document.activeElement).toBe(screen.getByRole('dialog'));
  });

  it('saves them as a file', async () => {
    let file!: File;
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (f: File) => ((file = f), 'blob:x'), revokeObjectURL: vi.fn() }));
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    open();
    await act(async () => fireEvent.click(button('Save as file')));
    expect(click).toHaveBeenCalled();
    expect((click.mock.contexts[0] as HTMLAnchorElement).download).toBe('The Lamp - notes.md');
    expect(await file.text()).toContain('## Chapter 3\n\n**Pink highlight** · Location 26\n\n> noted\n\nLook this up');
  });

  it('says when there are none', () => {
    open(notes([]));
    expect(screen.getByText('Nothing marked yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Save as file' })).toBeNull();
  });
});

describe('LookupPanel', () => {
  const lamp = {
    other: [{ partOfSpeech: 'Noun', language: 'Middle English', definitions: [{ definition: 'a lamp of old' }] }],
    en: [
      { partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: '<style>.x{}</style>A <a href="/wiki/light">light</a><img src=x onerror="hacked()">.' }, { definition: '' }] },
      { partOfSpeech: 'Verb', language: 'English', definitions: [{ definition: 'To give light.' }] },
      { partOfSpeech: 'Noun', language: 'English', definitions: [{ definition: 'Something else.' }] },
    ],
  };
  const answers = (pages: Record<string, unknown>) => {
    const fetching = vi.fn(async (url: string, _init?: RequestInit) => {
      const [, kind, term] = url.match(/page\/(definition|summary)\/(.*)$/)!;
      const page = pages[`${kind} ${decodeURIComponent(term)}`];
      return new Response(JSON.stringify(page ?? {}), { status: page ? 200 : 404 });
    });
    vi.stubGlobal('fetch', fetching);
    return fetching;
  };

  it('says what a word means, and what it is', async () => {
    const fetching = answers({ 'definition lamp': lamp, 'summary Lamp': { type: 'standard', title: 'Lamp', extract: 'A lamp is a device.' } });
    show(<LookupPanel text={' \u201cLamp,\u201d'} onClose={onClose} />);
    expect(screen.getByRole('dialog', { name: 'Lamp' })).toBeTruthy();
    expect(await screen.findByText('A light.')).toBeTruthy();
    expect(screen.getAllByText('Noun')).toHaveLength(2); // English together, and Middle English
    expect(screen.getByText('Something else.')).toBeTruthy();
    expect(await screen.findByText('A lamp is a device.')).toBeTruthy();
    expect(screen.getByRole('dialog').querySelector('img')).toBeNull();
    for (const [, init] of fetching.mock.calls) expect(init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer' });
    const translate = screen.getByRole('link', { name: 'Translate' }) as HTMLAnchorElement;
    expect(translate.href).toBe('https://translate.google.com/?sl=auto&tl=en&text=Lamp');
    expect([translate.target, translate.rel]).toEqual(['_blank', 'noopener noreferrer']);
  });

  it('tries other spellings, and leaves out lists of articles', async () => {
    const fetching = answers({ 'definition Paris': { en: [{ partOfSpeech: 'Proper noun', language: 'English', definitions: [{ definition: 'A city.' }] }] }, 'summary Paris': { type: 'disambiguation', title: 'Paris', extract: 'May refer to' } });
    show(<LookupPanel text={'Paris\u2019s'} onClose={onClose} />);
    expect(await screen.findByText('A city.')).toBeTruthy();
    expect(fetching.mock.calls.map(([url]) => url.split('/page/')[1])).toContain("definition/paris");
    await waitFor(() => expect(screen.queryByText('Loading…')).toBeNull());
    expect(screen.queryByText('May refer to')).toBeNull();
  });

  it('says when it finds nothing, or fails', async () => {
    answers({});
    show(<LookupPanel text="qqq" onClose={onClose} />);
    expect(await screen.findByText('No definition found')).toBeTruthy();
    cleanup();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    show(<LookupPanel text="lamp" onClose={onClose} />);
    expect((await screen.findByRole('alert')).textContent).toContain("You're offline.");
    answers({ 'definition lamp': lamp });
    fireEvent.click(button('Try again'));
    expect(await screen.findByText('A light.')).toBeTruthy();
  });

  it('stops asking when it closes', () => {
    let signal!: AbortSignal;
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => ((signal = init.signal!), new Promise(() => {})));
    show(<LookupPanel text="lamp" onClose={onClose} />).unmount();
    expect(signal.aborted).toBe(true);
  });
});

describe('FootnotePanel', () => {
  it('shows the note apart from the app, with nothing in it to press', () => {
    show(<FootnotePanel html={'<style>p{display:none}</style><p>See <a data-to="1#x">the map</a>.<img data-file="1"></p>'} onGo={onGo} onClose={onClose} />);
    const root = document.querySelector('.footnote-text')!.shadowRoot!;
    expect(root.querySelector('p')?.innerHTML).toBe('See the map.');
    expect(root.querySelectorAll('style')).toHaveLength(1);
    fireEvent.click(button('Go to the note'));
    expect(onGo).toHaveBeenCalled();
  });
});

describe('SelectionMenu', () => {
  const handlers = { onHighlight: vi.fn(), onNote: vi.fn(), onRemove: vi.fn(), onLookup: vi.fn(), onSearch: vi.fn() };
  const open = (text = 'brass lantern', more: { annotation?: EbookAnnotation; onPlay?: () => void } = {}) =>
    show(
      <SelectionMenu
        selection={{ start: [1, 0], end: [1, 5], text, rect: { top: 100, bottom: 120, left: 50, right: 150 } }}
        annotation={null}
        onClose={onClose}
        {...handlers}
        {...more}
      />,
    );
  const marked: EbookAnnotation = { id: 'a', kind: 'highlight', start: [1, 0], end: [1, 5], color: 'blue', note: 'Mine', text: 'x', created_at_ms: 1, updated_at_ms: 1 };

  it('highlights, looks up and searches', () => {
    open();
    fireEvent.click(button('Highlight in pink'));
    expect(handlers.onHighlight).toHaveBeenCalledWith('pink');
    fireEvent.click(button('Look up'));
    expect(handlers.onLookup).toHaveBeenCalledWith('brass lantern');
    fireEvent.click(button('Search'));
    expect(handlers.onSearch).toHaveBeenCalledWith('brass lantern');
    expect(onClose).toHaveBeenCalledTimes(3);
    for (const name of ['Play', 'Delete', 'Share']) expect(screen.queryByRole('button', { name })).toBeNull();
    cleanup();
    open('one two three four five', { onPlay: vi.fn() });
    expect(screen.queryByRole('button', { name: 'Look up' })).toBeNull();
    expect(button('Play')).toBeTruthy();
  });

  it('does not take the selection away', () => {
    open();
    expect(fireEvent.mouseDown(button('Copy'))).toBe(false);
    expect(fireEvent.pointerDown(button('Copy'))).toBe(false);
    fireEvent.click(button('Note'));
    expect(fireEvent.mouseDown(screen.getByRole('textbox'))).toBe(true);
  });

  it('writes a note', () => {
    open('x', { annotation: marked });
    expect(button('Highlight in blue').getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button('Note'));
    const field = screen.getByRole('textbox', { name: 'Note' }) as HTMLTextAreaElement;
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('Mine');
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button('Note'));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Yours' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ctrlKey: true });
    expect(handlers.onNote).toHaveBeenCalledWith('Yours');
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps what was written when it closes otherwise', () => {
    const write = (value: string) => {
      const view = open('x', { annotation: marked });
      fireEvent.click(button('Note'));
      fireEvent.change(screen.getByRole('textbox'), { target: { value } });
      return view;
    };
    write('Half a thought').unmount();
    expect(handlers.onNote.mock.calls).toEqual([['Half a thought']]);
    // Not when it is as it was, or empty, or was cancelled.
    write('Mine ').unmount();
    write('').unmount();
    const { unmount } = write('Never mind');
    fireEvent.click(button('Cancel'));
    unmount();
    expect(handlers.onNote).toHaveBeenCalledTimes(1);
  });

  it('asks before a note is deleted with it', () => {
    vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
    open('x', { annotation: marked });
    fireEvent.click(button('Delete'));
    expect(handlers.onRemove).not.toHaveBeenCalled();
    fireEvent.click(button('Delete'));
    expect(handlers.onRemove).toHaveBeenCalledTimes(1);
  });

  it('copies, also without clipboard access', async () => {
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValue(new Error('no'));
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    open();
    await act(async () => fireEvent.click(button('Copy')));
    expect(writeText).toHaveBeenCalledWith('brass lantern');
    expect(screen.getByText('Copied')).toBeTruthy();
    document.execCommand = vi.fn(() => false);
    await act(async () => fireEvent.click(button('Copy')));
    expect(document.execCommand).toHaveBeenCalledWith('copy');
    expect(screen.getByText("Couldn't copy the text.")).toBeTruthy();
    expect(document.querySelector('body > textarea')).toBeNull();
  });

  it('works with the keyboard', () => {
    open();
    const first = button('Highlight in yellow');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(button('Highlight in blue'));
    expect(button('Highlight in blue').tabIndex).toBe(0);
    expect(first.tabIndex).toBe(-1);
    fireEvent.keyDown(document.activeElement!, { key: 'End' });
    expect(document.activeElement).toBe(button('Copy'));
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('goes under the selection, else above it, else over it, within the screen', () => {
    const area = { top: 0, bottom: 600, left: 0, right: 400 };
    const size = { width: 300, height: 100 };
    const place = (top: number, bottom: number, left = 100, right = 300) => menuPlace({ top, bottom, left, right }, size, area);
    expect(place(100, 120)).toEqual({ left: 50, top: 134 });
    expect(place(500, 520).top).toBe(386);
    expect(place(20, 590).top).toBe(492);
    expect(place(100, 120, 0, 20).left).toBe(8);
    expect(place(100, 120, 380, 400).left).toBe(92);
    // Too little room, with a keyboard open: its top stays in view.
    expect(menuPlace({ top: 90, bottom: 110, left: 0, right: 9 }, size, { ...area, bottom: 80 }).top).toBe(8);
  });
});
