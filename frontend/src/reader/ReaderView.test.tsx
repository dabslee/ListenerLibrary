import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EbookAnnotation, EbookContent, EbookDocument, EbookReading, EbookSync } from '../api/types';
import { endJumpBack, getJumpBack } from '../player/jumpBack';
import { bookText, fractionOf } from './bookText';
import { reloadReaderPrefs, setReaderPrefs } from './prefs';
import { forgetOpenAt, openNextAt } from './openAt';
import { GuestContext } from '../sessions/context';
import ReaderView from './ReaderView';
import { IDLE_MS } from './useIdleHide';

const mocks = vi.hoisted(() => ({
  player: {} as Record<string, unknown>,
  time: { position: 0, duration: 100 },
  notes: {} as Record<string, unknown>,
  listBookmarks: vi.fn(),
  deleteBookmark: vi.fn(),
}));
vi.mock('../api/endpoints', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/endpoints')>()),
  listBookmarks: mocks.listBookmarks,
  deleteBookmark: mocks.deleteBookmark,
}));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 1 } }) }));
vi.mock('../player/context', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../player/context')>()),
  usePlayer: () => mocks.player,
  usePlayerTime: () => mocks.time,
}));
vi.mock('../player/Controls', () => ({
  RemoteDeviceNote: () => null, SpeedSelect: () => <select aria-label="Playback speed" />, Transport: () => null, SleepButton: () => null,
}));
vi.mock('./notes', async (importOriginal) => ({ ...(await importOriginal<typeof import('./notes')>()), useBookNotes: () => mocks.notes }));
vi.mock('./panels', () => {
  const panel = (name: string) => ({ onClose, html }: { onClose: () => void; html?: string }) => (
    <section role="dialog" aria-label={name}>
      {html}
      <button onClick={onClose}>close {name}</button>
    </section>
  );
  return {
    ContentsPanel: ({ onGo }: { onGo: (place: object, options?: object) => void }) => (
      <button onClick={() => onGo({ document: 2, sentence: 24 }, { flash: 24 })}>go to 24</button>
    ),
    FootnotePanel: panel('footnote'), LookupPanel: panel('lookup'), NotebookPanel: panel('notebook'), SearchPanel: panel('search'),
    SelectionMenu: panel('menu'), SettingsPanel: panel('settings'),
  };
});

const WIDTH = 400;
const PER_PAGE = 4;
const document_ = (first: number, count: number, links = ''): EbookDocument => ({
  html: `<h1 id="d${first}"></h1>${links}${Array.from({ length: count }, (_, i) => `<p><x-s data-s="${first + i}">Sentence number ${first + i}.</x-s></p>`).join('')}`,
  root: {}, body: {}, styles: [], first, count,
});
// Three pages, a picture, two pages, a note.
const documents = [
  document_(0, 10, '<a data-to="3#n1">1</a><a data-to="2#d10">the next part</a>'),
  { html: '<img data-file="0" alt="Map">', root: {}, body: {}, styles: [], first: 10, count: 0 },
  document_(10, 20),
  { html: '<p id="n1"><x-s data-s="30">A note.</x-s></p>', root: {}, body: {}, styles: [], first: 30, count: 1 },
];
const content: EbookContent = { id: 5, title: 'Rain', documents, styles: [], fonts: [], files: 1 };
// The first document is read by one track, and most of the last one by the other.
const sync: EbookSync = {
  id: 5,
  waiting: [],
  tracks: [
    { track_id: 1, cues: Array.from({ length: 10 }, (_, i) => [i, i * 10]) },
    { track_id: 2, cues: Array.from({ length: 12 }, (_, i) => [10 + i, i * 10]) },
  ],
};
const queue = [1, 2].map((id) => ({ id, name: `Track ${id}`, type: 'audiobook', artist: null, duration: id * 100 + 20 }));

/** jsdom lays nothing out: PER_PAGE sentences below each other on a page, and the pages next to each other. */
function rectOf(node: Node): DOMRect[] {
  const el = node instanceof Element ? node : node.parentElement!;
  const s = el.closest<HTMLElement>('[data-s]');
  if (!s) return el.matches('img, a, h1') ? [new DOMRect(20, 0, 300, 20)] : [];
  const number = Number(s.dataset.s);
  const at = number - documents.find((d) => number >= d.first && number < d.first + d.count)!.first;
  return [new DOMRect(Math.floor(at / PER_PAGE) * WIDTH + 20, (at % PER_PAGE) * 100, 300, 20)];
}

const root = () => document.querySelector('.reader-sheet > div')!.shadowRoot!;
const classes = () => [...screen.getByRole('main').classList];
const footer = () => document.querySelector('.reader-info')!.textContent;
/** The document and page that are shown. */
const place = () => {
  const first = root().querySelector<HTMLElement>('[data-s]')?.dataset.s ?? 'picture';
  return `${first} ${document.querySelector('.reader-box')!.scrollLeft / WIDTH}`;
};
const marked = () => [...root().querySelectorAll<HTMLElement>('[data-now]')].map((el) => Number(el.dataset.s));
const button = (name: string) => screen.getByRole('button', { name });
const press = (key: string, more: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...more });

const slider = () => screen.getByLabelText<HTMLInputElement>('Place in the book');
/** All sentences are about as long. */
const dragTo = (sentence: number) => fireEvent.input(slider(), { target: { value: String(fractionOf(bookText(content), sentence)) } });
const drop = () => fireEvent.pointerUp(slider());

function draw(book = content) {
  const props = { content: book, sync, onClose: vi.fn(), onLeave: vi.fn(), onGone: vi.fn() };
  const view = render(<ReaderView {...props} />);
  const again = () => view.rerender(<ReaderView {...props} />);
  return {
    ...props,
    again,
    /** The audio goes on. */
    async playTo(position: number, changes: object = {}) {
      mocks.time = { ...mocks.time, position };
      mocks.player = { ...mocks.player, ...changes };
      again();
      await act(() => new Promise((resolve) => setTimeout(resolve, 40)));
    },
  };
}

it('leaves the place alone while a friend leads through the book in a shared session', async () => {
  mocks.notes.opened = { document: 2, sentence: 25, following: false, recorded_at_ms: 1 };
  const guest = {
    sessionId: 7, host: { id: 2, username: 'ann', avatar_url: null, avatar_color: '#000' }, canControl: false, listeners: [], book: 'Rain', hasChapters: true,
    blocked: false, failed: false, isPlaying: true, listen() {}, leave() {},
  };
  const props = { content, sync, onClose: vi.fn(), onLeave: vi.fn(), onGone: vi.fn() };
  const page = (value: typeof guest | null) => <GuestContext value={value}><ReaderView {...props} /></GuestContext>;
  const view = render(page(guest));
  mocks.time = { ...mocks.time, position: 85 };
  view.rerender(page(guest));
  await waitFor(() => expect(marked()).toEqual([8]));
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  // Nor when they turn a page themselves, or leave: with their own audio paused elsewhere in the book.
  press('ArrowLeft');
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  mocks.player = { ...mocks.player, isPlaying: false };
  mocks.time = { ...mocks.time, position: 5 };
  view.rerender(page(null));
  await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
  expect(mocks.notes.setReading).not.toHaveBeenCalled();
  // They are back where they had read to.
  expect(place()).toBe('10 3');
});

beforeEach(() => {
  mocks.listBookmarks.mockResolvedValue([]);
  mocks.time = { position: 0, duration: 120 };
  mocks.player = {
    currentTrack: queue[0], playlist: { id: 1, name: 'Rain' }, queue, isPlaying: true, playbackRate: 1,
    seek: vi.fn(), play: vi.fn(), jumpTo: vi.fn(), togglePlay: vi.fn(),
  };
  mocks.notes = {
    annotations: [] as EbookAnnotation[], opened: null as EbookReading | null, setReading: vi.fn(),
    addHighlight: vi.fn(), addBookmark: vi.fn(), change: vi.fn(), remove: vi.fn(),
  };
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
    return rectOf(this) as unknown as DOMRectList;
  });
  Range.prototype.getClientRects = function (this: Range) {
    return rectOf(this.startContainer.nodeType === Node.TEXT_NODE ? this.startContainer : this.startContainer.childNodes[0] ?? this.startContainer) as unknown as DOMRectList;
  };
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(WIDTH);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
  setReaderPrefs({ animate: false });
});
afterEach(() => {
  cleanup();
  endJumpBack();
  localStorage.clear();
  reloadReaderPrefs();
  forgetOpenAt();
  vi.restoreAllMocks();
});

describe('turning pages', () => {
  it('goes from one document to the next, and back to the last page of the one before', () => {
    draw();
    expect(place()).toBe('0 0');
    const seen = [];
    for (let i = 0; i < 5; i++) {
      press('ArrowRight');
      seen.push(place());
    }
    expect(seen).toEqual(['0 1', '0 2', 'picture 0', '10 0', '10 1']);
    for (let i = 0; i < 3; i++) press('PageUp');
    expect(place()).toBe('0 2');
    expect(footer()).toBe('Page 3 of 3');
    press('Home');
    expect(place()).toBe('0 0');
    press('End');
    press('End');
    expect(place()).toBe('picture 0');
  });

  it('stops at the ends of the book', () => {
    draw();
    expect(button('Previous page')).toHaveProperty('disabled', true);
    for (let i = 0; i < 12; i++) press('ArrowRight');
    expect(place()).toBe('30 0');
    expect(button('Next page')).toHaveProperty('disabled', true);
  });

  it('leaves the arrows with Shift to the selection', () => {
    draw();
    const player = vi.fn();
    window.addEventListener('keydown', player);
    expect(press('ArrowRight', { shiftKey: true })).toBe(true);
    window.removeEventListener('keydown', player);
    expect(place()).toBe('0 0');
    expect(player).not.toHaveBeenCalled();
  });

  it('keeps the arrows from the player, but not those of a slider', () => {
    draw();
    const skip = vi.fn((e: KeyboardEvent) => void e.defaultPrevented);
    window.addEventListener('keydown', skip);
    press('ArrowRight');
    expect(skip.mock.calls[0][0].defaultPrevented).toBe(true);
    const slider = screen.getByLabelText('Place in the book');
    slider.focus();
    press('End');
    expect(place()).toBe('0 1');
    window.removeEventListener('keydown', skip);
  });
});

describe('the audio', () => {
  it('marks the sentence and turns the page', async () => {
    const { playTo } = draw();
    await playTo(25);
    expect([marked(), place()]).toEqual([[2], '0 0']);
    await playTo(41);
    expect([marked(), place()]).toEqual([[4], '0 1']);
    setReaderPrefs({ markSpoken: false });
    await playTo(85);
    expect([marked(), place()]).toEqual([[], '0 2']);
  });

  it('is still on the page in the other layout', async () => {
    setReaderPrefs({ flow: 'scroll' });
    const { playTo } = draw();
    await playTo(85);
    act(() => setReaderPrefs({ flow: 'pages' }));
    expect([marked(), place()]).toEqual([[8], '0 2']);
  });

  it('goes on with the next track', async () => {
    const { playTo } = draw();
    await playTo(5, { currentTrack: queue[1] });
    expect([marked(), place()]).toEqual([[10], '10 0']);
  });

  it('is left alone by someone who reads elsewhere, until they come back', async () => {
    const { playTo } = draw();
    press('ArrowRight');
    await playTo(15);
    expect(place()).toBe('0 1');
    fireEvent.click(screen.getAllByRole('button', { name: 'Back to the audio' })[0]);
    expect(place()).toBe('0 0');
    expect(screen.queryByRole('button', { name: 'Back to the audio' })).toBeNull();
    await playTo(45);
    expect(place()).toBe('0 1');
  });

  it('goes along again when the page being read is turned back to', async () => {
    const { playTo } = draw();
    press('ArrowRight');
    expect(screen.getAllByRole('button', { name: 'Back to the audio' })).not.toHaveLength(0);
    press('ArrowLeft');
    expect(screen.queryByRole('button', { name: 'Back to the audio' })).toBeNull();
    await playTo(45);
    expect(place()).toBe('0 1');
  });

  it('leaves a page that was turned in the middle of a sentence', async () => {
    // The second half of sentence 3 is on the next page.
    const isSplit = (node: Node) => (node instanceof Element ? node : node.parentElement!).closest<HTMLElement>('[data-s]')?.dataset.s === '3';
    const halves = [new DOMRect(20, 500, 300, 20), new DOMRect(WIDTH + 20, 0, 300, 20)];
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      return (isSplit(this) ? halves : rectOf(this)) as unknown as DOMRectList;
    });
    const plain = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function (this: Range) {
      if (!isSplit(this.startContainer)) return plain.call(this);
      return [halves[this.startOffset < 9 ? 0 : 1]] as unknown as DOMRectList;
    };
    const { playTo } = draw();
    const isFollowing = () => !screen.queryAllByRole('button', { name: 'Back to the audio' }).length;
    await playTo(33);
    expect(place()).toBe('0 0');
    // A little before the narrator.
    press('ArrowRight');
    await playTo(34);
    expect([place(), isFollowing()]).toEqual(['0 1', true]);
    await playTo(37);
    expect(place()).toBe('0 1');
    // Back, while the narrator is on this page.
    press('ArrowLeft');
    await playTo(38);
    expect([place(), isFollowing()]).toEqual(['0 0', false]);
    fireEvent.click(screen.getAllByRole('button', { name: 'Back to the audio' })[0]);
    expect(place()).toBe('0 1');
    await playTo(41);
    expect(place()).toBe('0 1');
  });

  it('moves the page only when the slider is dragged to a sentence the controls hide', async () => {
    // The controls begin 300 down the page; the sentences are 100 apart.
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.matches('.reader-controls') ? 300 : 0;
    });
    const { playTo } = draw();
    const area = document.querySelector<HTMLElement>('.reader-area')!;
    for (const time of [5, 35]) {
      await playTo(time);
      expect(area.style.transform).toBe('');
    }
    dragTo(2);
    dragTo(3);
    await playTo(35);
    expect(area.style.transform).toBe('translateY(-26px)');
    drop();
    await playTo(36);
    expect(area.style.transform).toBe('translateY(-26px)');
    fireEvent.click(button('Hide the controls'));
    expect(area.style.transform).toBe('');
    // Nor on the next page, when they are shown there.
    fireEvent.click(button('Show the controls'));
    await playTo(75);
    expect(area.style.transform).toBe('');
  });

  it('moves the page on when buttons come into the controls', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (this: HTMLElement) {
      return this.matches('.reader-controls') ? (this.querySelector('.reader-audio-buttons') ? 190 : 230) : 0;
    });
    const { playTo } = draw();
    dragTo(24); // 200 down the page, without audio
    await playTo(1);
    const area = document.querySelector<HTMLElement>('.reader-area')!;
    expect(area.style.transform).toBe('');
    drop();
    expect(area.style.transform).toBe('translateY(-36px)');
  });

  it('plays from the page, with a way back', () => {
    draw();
    press('ArrowRight');
    fireEvent.click(screen.getAllByRole('button', { name: 'Play from here' })[0]);
    expect(mocks.player.seek).toHaveBeenCalledWith(40);
    expect(getJumpBack()?.point).toEqual({ kind: 'audio', trackId: 1, position: 0 });
  });

  it('plays the track that has the page', () => {
    draw();
    for (let i = 0; i < 4; i++) press('ArrowRight');
    fireEvent.click(screen.getAllByRole('button', { name: 'Play from here' })[0]);
    expect(mocks.player.jumpTo).toHaveBeenCalledWith(1, 'queue', { position: 0, exactPosition: true, autoplay: true });
  });

  it('is dragged through the whole book with the text, and only jumps when that is let go', async () => {
    const { playTo } = draw();
    dragTo(8);
    await playTo(1);
    expect([marked(), place()]).toEqual([[8], '0 2']);
    // Nobody reads there yet.
    expect(mocks.notes.setReading).not.toHaveBeenCalledWith(expect.objectContaining({ sentence: 8 }));
    dragTo(15);
    await playTo(2);
    expect([marked(), place()]).toEqual([[15], '10 1']);
    expect([mocks.player.seek, mocks.player.jumpTo].map((f) => vi.mocked(f as () => void).mock.calls.length)).toEqual([0, 0]);
    dragTo(8);
    drop();
    expect(mocks.player.seek).toHaveBeenCalledWith(80);
    expect(mocks.player.play).not.toHaveBeenCalled();
    expect(getJumpBack()?.point).toEqual({ kind: 'audio', trackId: 1, position: 0 });
    await playTo(80);
    expect([marked(), place()]).toEqual([[8], '0 2']);
    expect(screen.queryByRole('button', { name: 'Back to the audio' })).toBeNull();
    // It goes on with the narration.
    await playTo(95);
    expect(Number(slider().value)).toBeCloseTo(fractionOf(bookText(content), 9), 5);
  });

  it('is brought to someone who reads elsewhere, with the way back to both', async () => {
    Object.assign(mocks.player, { isPlaying: false });
    const { playTo } = draw();
    await playTo(25);
    for (let i = 0; i < 4; i++) press('ArrowRight');
    expect(place()).toBe('10 0');
    dragTo(15);
    drop();
    await playTo(50, { currentTrack: queue[1] });
    // Looking for the place, they drag again.
    dragTo(19);
    drop();
    await playTo(90);
    expect([marked(), place()]).toEqual([[19], '10 2']);
    act(() => (getJumpBack()!.point as { go: () => void }).go());
    expect(mocks.player.jumpTo).toHaveBeenLastCalledWith(0, 'queue', { position: 25, exactPosition: true, autoplay: false });
    await playTo(25, { currentTrack: queue[0] });
    expect(place()).toBe('10 0');
    expect(screen.getAllByRole('button', { name: 'Back to the audio' })).not.toHaveLength(0);
  });

  it('is not taken to a sentence that began on the page before', async () => {
    // Sentence 21, the last with audio, goes on on the page with 22 to 25.
    const halves = [new DOMRect(2 * WIDTH + 20, 500, 300, 20), new DOMRect(3 * WIDTH + 20, 0, 300, 20)];
    const isSplit = (node: Node) => (node instanceof Element ? node : node.parentElement!).closest<HTMLElement>('[data-s]')?.dataset.s === '21';
    vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
      return (isSplit(this) ? halves : rectOf(this)) as unknown as DOMRectList;
    });
    const plain = Range.prototype.getClientRects;
    Range.prototype.getClientRects = function (this: Range) {
      if (!isSplit(this.startContainer)) return plain.call(this);
      return [halves[this.startOffset < 9 ? 0 : 1]] as unknown as DOMRectList;
    };
    const { playTo } = draw();
    dragTo(23);
    drop();
    await playTo(1);
    expect(place()).toBe('10 3');
    expect(mocks.player.jumpTo).not.toHaveBeenCalled();
  });

  it('is let go for good, also when the browser rounds the value of the slider', () => {
    draw();
    dragTo(5);
    drop();
    fireEvent.change(slider(), { target: { value: '0.123' } });
    expect(mocks.player.seek).toHaveBeenCalledTimes(1);
    expect(document.querySelector('.reader-slider output')!.className).toBe('visually-hidden');
  });

  it('is dragged into another track, and stays paused', async () => {
    Object.assign(mocks.player, { isPlaying: false });
    const { playTo } = draw();
    dragTo(15);
    drop();
    expect(mocks.player.jumpTo).toHaveBeenCalledWith(1, 'queue', { position: 50, exactPosition: true, autoplay: false });
    await playTo(50, { currentTrack: queue[1] });
    expect([marked(), place()]).toEqual([[15], '10 1']);
  });

  it('stays where it is when the slider is let go where there is none, or not let go', async () => {
    const { playTo } = draw();
    await playTo(25);
    dragTo(26);
    drop();
    expect(place()).toBe('10 4');
    expect(mocks.player.seek).not.toHaveBeenCalled();
    expect(mocks.player.jumpTo).not.toHaveBeenCalled();
    await playTo(26);
    expect(place()).toBe('10 4');
    // As the slider said: sentence 2, not the first on the page.
    expect(getJumpBack()!.point).toHaveProperty('label', `${Math.floor(fractionOf(bookText(content), 2) * 100)}%`);
    act(() => (getJumpBack()!.point as { go: () => void }).go());
    await playTo(27);
    expect([marked(), place()]).toEqual([[2], '0 0']);
    dragTo(15);
    await playTo(28);
    expect(place()).toBe('10 1');
    fireEvent.pointerCancel(slider());
    await playTo(29);
    expect([marked(), place()]).toEqual([[2], '0 0']);
    expect(mocks.player.jumpTo).not.toHaveBeenCalled();
  });

  it('counts the time left in the chapter being read, also when that begins further down the page', async () => {
    setReaderPrefs({ footer: 'chapter-time' });
    const chapters = [0, 2].map((sentence) => ({ title: `Chapter ${sentence}`, level: 0, document: 0, sentence }));
    const { playTo } = draw({ ...content, contents: chapters });
    await playTo(5);
    expect(footer()).toBe('20 sec left in chapter');
    await playTo(25);
    // Sentences 2 to 9, and the rest of the book, which is the last chapter's.
    expect(footer()).toMatch(/^\d+ min left in chapter$/);
  });

  it('waits while something is open', async () => {
    const { playTo } = draw();
    fireEvent.click(button('Highlights, notes and bookmarks'));
    await playTo(45);
    expect(place()).toBe('0 0');
    fireEvent.click(button('close notebook'));
    await playTo(46);
    expect(place()).toBe('0 1');
  });
});

describe('the controls', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
  afterEach(() => void vi.useRealTimers());
  const wait = (ms = IDLE_MS + 10) => act(() => vi.advanceTimersByTime(ms));
  const areShown = () => classes().includes('has-controls');

  it('go by themselves while the audio plays, and not before it does', () => {
    Object.assign(mocks.player, { isPlaying: false });
    const { again } = draw();
    wait(60_000);
    expect(areShown()).toBe(true);
    mocks.player = { ...mocks.player, isPlaying: true };
    again();
    wait(IDLE_MS - 10);
    expect(areShown()).toBe(true);
    wait(20);
    expect(areShown()).toBe(false);
  });

  it('stay while they are used', () => {
    draw();
    wait(IDLE_MS - 10);
    fireEvent.pointerMove(slider());
    wait(IDLE_MS - 10);
    expect(areShown()).toBe(true);
    // Held down, and dragged.
    fireEvent.pointerDown(slider());
    wait(20_000);
    dragTo(5);
    wait(20_000);
    expect(areShown()).toBe(true);
    drop();
    wait(IDLE_MS - 10);
    expect(areShown()).toBe(true);
    wait(20);
    expect(areShown()).toBe(false);
  });

  it('stay while a speed is picked, or a panel is open', () => {
    draw();
    const speeds = screen.getByLabelText('Playback speed');
    fireEvent.pointerDown(speeds);
    fireEvent.pointerUp(speeds);
    wait(20_000);
    expect(areShown()).toBe(true);
    fireEvent.change(speeds);
    wait();
    expect(areShown()).toBe(false);
    // Closed without picking another, which nothing says.
    press('Enter');
    fireEvent.pointerDown(speeds);
    fireEvent.pointerUp(speeds);
    wait(60_000);
    expect(areShown()).toBe(false);
    press('Enter');
    fireEvent.click(button('Text settings'));
    wait(20_000);
    expect(areShown()).toBe(true);
    fireEvent.click(button('close settings'));
    wait();
    expect(areShown()).toBe(false);
  });

  it('go after a press that ended somewhere else', () => {
    draw();
    fireEvent.pointerDown(slider(), { buttons: 1 });
    wait(20_000);
    expect(areShown()).toBe(true);
    fireEvent.pointerMove(document.body, { buttons: 0 });
    wait(IDLE_MS - 10);
    expect(areShown()).toBe(true);
    wait(20);
    expect(areShown()).toBe(false);
  });

  it('stay for the keyboard, a dialog and a menu', () => {
    mocks.notes.annotations = [{ id: 'a', kind: 'highlight', start: [1, 0], end: [1, 8], color: 'pink', note: '', text: 'Sentence', created_at_ms: 1, updated_at_ms: 1 }];
    draw();
    press('Tab');
    button('Contents').focus();
    expect(button('Contents').matches(':focus-visible')).toBe(true);
    wait(20_000);
    expect(areShown()).toBe(true);
    button('Contents').blur();

    const dialog = document.body.appendChild(document.createElement('div'));
    dialog.className = 'modal show';
    wait(20_000);
    expect(areShown()).toBe(true);
    dialog.remove();

    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.matches('.reader-area') ? new DOMRect(0, 0, WIDTH, 600) : (rectOf(this)[0] ?? new DOMRect());
    });
    const mark = root().querySelector('x-h')!;
    fireEvent.pointerDown(mark, { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 200, clientY: 5 });
    fireEvent.click(mark, { clientX: 200, clientY: 5 });
    screen.getByRole('dialog', { name: 'menu' });
    wait(20_000);
    expect(areShown()).toBe(true);
    fireEvent.click(button('close menu'));
    wait();
    expect(areShown()).toBe(false);
  });

  it('stay when a screen reader asked for them', () => {
    draw();
    wait();
    fireEvent.click(button('Show the controls'));
    wait(60_000);
    expect(areShown()).toBe(true);
    fireEvent.click(button('Hide the controls'));
    press('Enter');
    expect(areShown()).toBe(true);
    wait();
    expect(areShown()).toBe(false);
  });
});

describe('where it opens', () => {
  const saved = { document: 2, sentence: 15, following: false } as EbookReading;

  it('is where the reader was, when nothing plays', () => {
    Object.assign(mocks.player, { isPlaying: false });
    mocks.notes.opened = saved;
    draw();
    expect(place()).toBe('10 1');
    expect(screen.getAllByRole('button', { name: 'Back to the audio' })).toHaveLength(1);
    // Only a page that is turned is a new place: this one begins before it.
    expect(mocks.notes.setReading).not.toHaveBeenCalled();
    press('ArrowRight');
    expect(mocks.notes.setReading).toHaveBeenLastCalledWith({ document: 2, sentence: 18, following: false });
  });

  it('is where the reader was, when what plays is not in the book', async () => {
    Object.assign(mocks.player, { currentTrack: { ...queue[0], id: 3 } });
    mocks.notes.opened = undefined;
    const { again } = draw();
    expect(classes()).toContain('is-opening');
    mocks.notes = { ...mocks.notes, opened: saved };
    again();
    expect(place()).toBe('10 1');
    expect(mocks.notes.setReading).not.toHaveBeenCalled();
    cleanup();
    // Also when that is known late, and the audio was followed there.
    mocks.notes = { ...mocks.notes, opened: undefined };
    const late = draw();
    await waitFor(() => expect(classes()).not.toContain('is-opening'), { timeout: 3000 });
    expect(place()).toBe('0 0');
    mocks.notes = { ...mocks.notes, opened: { ...saved, following: true } };
    late.again();
    expect(place()).toBe('10 1');
    expect(mocks.notes.setReading).not.toHaveBeenCalled();
  });

  it('moves to where they have been since on another device', () => {
    Object.assign(mocks.player, { isPlaying: false });
    mocks.notes.opened = { ...saved, sentence: 10 };
    const { again } = draw();
    expect(place()).toBe('10 0');
    mocks.notes = { ...mocks.notes, elsewhere: { ...saved, sentence: 19 } };
    again();
    expect(place()).toBe('10 2');
    expect(mocks.notes.setReading).not.toHaveBeenCalled();
    act(() => (getJumpBack()!.point as { go: () => void }).go());
    expect(place()).toBe('10 0');
  });

  it('asks for the book again when that was replaced', () => {
    const { again, onGone } = draw();
    expect(onGone).not.toHaveBeenCalled();
    mocks.notes = { ...mocks.notes, gone: true };
    again();
    expect(onGone).toHaveBeenCalledTimes(1);
  });

  it('is where the audio is when that plays, or was followed', () => {
    mocks.time.position = 45;
    mocks.notes.opened = saved;
    draw();
    expect(place()).toBe('0 1');
    cleanup();
    Object.assign(mocks.player, { isPlaying: false });
    mocks.notes.opened = { ...saved, following: true };
    draw();
    expect(place()).toBe('0 1');
  });

  it('is known a little later', () => {
    Object.assign(mocks.player, { isPlaying: false });
    mocks.notes.opened = undefined;
    const { again } = draw();
    expect(classes()).toContain('is-opening');
    mocks.notes = { ...mocks.notes, opened: saved };
    again();
    expect(place()).toBe('10 1');
    expect(classes()).not.toContain('is-opening');
  });
});

describe('links and panels', () => {
  const link = (text: string) => [...root().querySelectorAll('a')].find((a) => a.textContent === text)!;

  it('shows a footnote, and goes along with another link', () => {
    draw();
    fireEvent.click(link('1'));
    expect(screen.getByRole('dialog', { name: 'footnote' }).textContent).toContain('A note.');
    press('Escape');
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(link('the next part'));
    expect(place()).toBe('10 0');
    const { point } = getJumpBack()!;
    act(() => point.kind === 'page' && point.go());
    expect(place()).toBe('0 0');
  });

  it('points out what was looked for', () => {
    draw();
    fireEvent.click(button('Contents'));
    fireEvent.click(button('go to 24'));
    expect(place()).toBe('10 3');
    expect(root().querySelector('[data-flash]')!.textContent).toBe('Sentence number 24.');
  });

  it('opens search with a key, but not while typing', () => {
    draw();
    press('f');
    screen.getByRole('dialog', { name: 'search' });
    fireEvent.click(button('close search'));
    press('f', { ctrlKey: true });
    screen.getByRole('dialog', { name: 'search' });
  });
});

describe('taps', () => {
  /** With a finger. */
  const tap = (x: number, el: Element = document.querySelector('.reader-area')!) => {
    fireEvent.pointerDown(el, { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: x, clientY: 5 });
    fireEvent.click(el, { clientX: x, clientY: 5 });
  };
  beforeEach(() => {
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
      return this.matches('.reader-area') ? new DOMRect(0, 0, WIDTH, 600) : (rectOf(this)[0] ?? new DOMRect());
    });
  });

  it('turns at the sides, and shows the controls in the middle', () => {
    draw();
    expect(classes()).toContain('has-controls');
    tap(390);
    expect(place()).toBe('0 1');
    expect(classes()).not.toContain('has-controls');
    tap(10);
    expect(place()).toBe('0 0');
    tap(200);
    expect(classes()).toContain('has-controls');
  });

  it('turns a page for each of several fast taps', () => {
    draw();
    const area = document.querySelector('.reader-area')!;
    for (const detail of [1, 2]) {
      fireEvent.pointerDown(area, { pointerType: 'touch', isPrimary: true, pointerId: 1, clientX: 390, clientY: 5 });
      fireEvent.click(area, { clientX: 390, clientY: 5, detail });
    }
    expect(place()).toBe('0 2');
    // With the mouse a second click selects a word, but only where there is one.
    expect(fireEvent.mouseDown(area, { detail: 2 })).toBe(false);
    expect(fireEvent.mouseDown(root().querySelector('[data-s="2"]')!, { detail: 2, composed: true })).toBe(true);
  });

  it('plays a sentence when that is on', async () => {
    setReaderPrefs({ tapToPlay: true });
    draw();
    tap(200, root().querySelector('[data-s="2"]')!);
    await waitFor(() => expect(mocks.player.seek).toHaveBeenCalledWith(20));
  });

  it('opens a highlight', () => {
    mocks.notes.annotations = [{ id: 'a', kind: 'highlight', start: [1, 0], end: [1, 8], color: 'pink', note: '', text: 'Sentence', created_at_ms: 1, updated_at_ms: 1 }];
    draw();
    tap(200, root().querySelector('x-h')!);
    screen.getByRole('dialog', { name: 'menu' });
  });
});

it('shows the bookmarks made in the player, and deletes them', async () => {
  const bookmark = { id: 9, name: 'Good part', track: { id: 1, name: 'Track 1' }, position: 45, playlist: null, shuffle: false };
  mocks.listBookmarks.mockResolvedValue([bookmark, { ...bookmark, id: 10, track: { id: 99, name: 'Song' } }]);
  mocks.deleteBookmark.mockResolvedValue({});
  mocks.player = { ...mocks.player, isPlaying: false };
  const { again } = draw();
  await waitFor(() => expect(mocks.listBookmarks).toHaveBeenCalled());
  const ribbon = () => button('Bookmark this page').getAttribute('aria-pressed');
  expect(ribbon()).toBe('false');
  // The fifth sentence, which the second page begins with.
  press('ArrowRight');
  await waitFor(() => expect(ribbon()).toBe('true'));
  const ask = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true);
  fireEvent.click(button('Bookmark this page'));
  expect(ask).toHaveBeenCalledWith('Delete the bookmark "Good part"?');
  expect(mocks.deleteBookmark).not.toHaveBeenCalled();
  mocks.notes = { ...mocks.notes, annotations: [{ id: 'b', kind: 'bookmark', start: [5, 0], end: [5, 0], color: 'yellow', note: '', text: '', created_at_ms: 1, updated_at_ms: 1 }] };
  again();
  fireEvent.click(button('Bookmark this page'));
  expect(ask).toHaveBeenLastCalledWith('Delete the 2 bookmarks on this page?');
  expect(mocks.deleteBookmark).toHaveBeenCalledWith(9);
  expect(mocks.notes.remove).toHaveBeenCalledWith('b');
});

describe('opened at a bookmark', () => {
  it('shows its page, whatever is playing', async () => {
    openNextAt(5, [16, 0]);
    mocks.notes = { ...mocks.notes, opened: { document: 0, sentence: 1, following: true, recorded_at_ms: 1 } };
    const { playTo } = draw();
    expect(place()).toBe('10 1');
    await playTo(5);
    expect(place()).toBe('10 1');
    expect(mocks.notes.setReading).toHaveBeenLastCalledWith({ document: 2, sentence: 14, following: false });
    expect(mocks.player.seek).not.toHaveBeenCalled();
    // Only this once.
    cleanup();
    draw();
    expect(place()).toBe('0 0');
  });

  it('offers the way back to where the book was, once that is known', () => {
    openNextAt(5, [16, 0]);
    mocks.player = { ...mocks.player, isPlaying: false };
    mocks.notes = { ...mocks.notes, opened: undefined };
    const { again } = draw();
    expect(getJumpBack()).toBeNull();
    mocks.notes = { ...mocks.notes, opened: { document: 0, sentence: 5, following: false, recorded_at_ms: 1 } };
    again();
    const { point } = getJumpBack()!;
    if (point.kind !== 'page') throw new Error('not a page');
    expect(point.label).toMatch(/^1\d%$/);
    act(() => point.go());
    expect(place()).toBe('0 1');
    // Not when it is on this page anyway.
    cleanup();
    endJumpBack();
    openNextAt(5, [6, 0]);
    draw();
    expect([place(), getJumpBack()]).toEqual(['0 1', null]);
  });

  it('does not wait for what the server knows', () => {
    openNextAt(5, [16, 0]);
    mocks.notes = { ...mocks.notes, opened: undefined };
    mocks.player = { ...mocks.player, isPlaying: false };
    draw();
    expect([place(), classes().includes('is-opening')]).toEqual(['10 1', false]);
  });

  it('is not for another book', () => {
    openNextAt(6, [16, 0]);
    draw();
    expect(place()).toBe('0 0');
  });
});

it('bookmarks the page, and takes the bookmark away', () => {
  const { again } = draw();
  press('ArrowRight');
  fireEvent.click(button('Bookmark this page'));
  expect(mocks.notes.addBookmark).toHaveBeenCalledWith([4, 0], expect.stringMatching(/^Sentence number 4\. Sentence number 5\./));
  mocks.notes = { ...mocks.notes, annotations: [{ id: 'b', kind: 'bookmark', start: [5, 0], end: [5, 0], color: 'yellow', note: '', text: '', created_at_ms: 1, updated_at_ms: 1 }] };
  again();
  expect(button('Bookmark this page').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(button('Bookmark this page'));
  expect(mocks.notes.remove).toHaveBeenCalledWith('b');

  // Not without asking when something was written there.
  const [bookmark] = mocks.notes.annotations as EbookAnnotation[];
  const remove = vi.fn();
  mocks.notes = { ...mocks.notes, remove, annotations: [{ ...bookmark, note: 'Remember' }] };
  again();
  const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
  fireEvent.click(button('Bookmark this page'));
  expect(ask).toHaveBeenCalledWith('Delete this bookmark and its note?');
  expect(remove).not.toHaveBeenCalled();
});
