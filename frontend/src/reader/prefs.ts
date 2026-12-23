// How the e-reader looks and behaves, kept on this device: what is
// comfortable to read depends on the screen.

import { useSyncExternalStore } from 'react';
import { FONTS, type FontName } from '../lib/fonts';

const KEY = 'll-reader';

/** 'app' is the app's own theme. The others set the tokens in styles/reader.css. */
export const READER_THEMES = [
  { value: 'app', label: 'App' },
  { value: 'white', label: 'White' },
  { value: 'sepia', label: 'Sepia' },
  { value: 'green', label: 'Green' },
  { value: 'gray', label: 'Gray' },
  { value: 'black', label: 'Black' },
] as const;
/** Between lines, and between paragraphs. */
export const SPACINGS = [
  { value: 'book', label: 'Book default' },
  { value: 'tight', label: 'Tight' },
  { value: 'normal', label: 'Normal' },
  { value: 'loose', label: 'Loose' },
] as const;
export const MARGINS = [
  { value: 'narrow', label: 'Narrow' },
  { value: 'normal', label: 'Normal' },
  { value: 'wide', label: 'Wide' },
] as const;
export const ALIGNS = [
  { value: 'book', label: 'Book default' },
  { value: 'left', label: 'Left' },
  { value: 'justify', label: 'Justified' },
] as const;
export const FLOWS = [
  { value: 'pages', label: 'Pages' },
  { value: 'scroll', label: 'Scroll' },
] as const;
export const COLUMNS = [
  { value: 'auto', label: 'Automatic' },
  { value: 'one', label: 'One' },
] as const;
/** What the line at the bottom says. Tapping it goes to the next. */
export const FOOTERS = [
  { value: 'page', label: 'Page in chapter' },
  { value: 'chapter-time', label: 'Time left in chapter' },
  { value: 'book-time', label: 'Time left in book' },
  { value: 'location', label: 'Location' },
  { value: 'none', label: 'Nothing' },
] as const;
/** Text sizes, in % of normal. */
export const SIZES = [70, 80, 90, 100, 110, 120, 135, 150, 170, 200, 240, 300] as const;

const FONT_VALUES = ['book', ...FONTS.map((f) => f.value)] as const;

export interface ReaderPrefs {
  /** Which of the two the full-screen player shows when there is a book. */
  view: 'player' | 'reader';
  theme: (typeof READER_THEMES)[number]['value'];
  /** 'book' keeps the book's own fonts. */
  font: 'book' | FontName;
  size: (typeof SIZES)[number];
  bold: boolean;
  spacing: (typeof SPACINGS)[number]['value'];
  paragraphs: (typeof SPACINGS)[number]['value'];
  margins: (typeof MARGINS)[number]['value'];
  align: (typeof ALIGNS)[number]['value'];
  flow: (typeof FLOWS)[number]['value'];
  columns: (typeof COLUMNS)[number]['value'];
  footer: (typeof FOOTERS)[number]['value'];
  /** Highlight the sentence being read. */
  markSpoken: boolean;
  /** Tapping a sentence plays from there (else it shows or hides the controls). */
  tapToPlay: boolean;
  /** Slide from page to page. */
  animate: boolean;
}

export const DEFAULT_READER_PREFS: ReaderPrefs = {
  view: 'player',
  theme: 'app',
  font: 'book',
  size: 100,
  bold: false,
  spacing: 'book',
  paragraphs: 'book',
  margins: 'normal',
  align: 'book',
  flow: 'pages',
  columns: 'auto',
  footer: 'page',
  markSpoken: true,
  tapToPlay: false,
  animate: true,
};

/** Preferences from storage; anything missing or invalid gets its default. */
export function parseReaderPrefs(raw: unknown): ReaderPrefs {
  const saved = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof ReaderPrefs, unknown>>;
  const d = DEFAULT_READER_PREFS;
  const pick = <T>(values: readonly T[], value: unknown, fallback: T): T => values.find((v) => v === value) ?? fallback;
  const from = <T>(options: ReadonlyArray<{ value: T }>, value: unknown, fallback: T): T => pick(options.map((o) => o.value), value, fallback);
  return {
    view: pick(['player', 'reader'] as const, saved.view, d.view),
    theme: from(READER_THEMES, saved.theme, d.theme),
    font: pick(FONT_VALUES, saved.font, d.font),
    size: pick(SIZES, saved.size, d.size),
    bold: saved.bold === true,
    spacing: from(SPACINGS, saved.spacing, d.spacing),
    paragraphs: from(SPACINGS, saved.paragraphs, d.paragraphs),
    margins: from(MARGINS, saved.margins, d.margins),
    align: from(ALIGNS, saved.align, d.align),
    flow: from(FLOWS, saved.flow, d.flow),
    columns: from(COLUMNS, saved.columns, d.columns),
    footer: from(FOOTERS, saved.footer, d.footer),
    markSpoken: saved.markSpoken !== false,
    tapToPlay: saved.tapToPlay === true,
    animate: saved.animate !== false,
  };
}

function load(): ReaderPrefs {
  try {
    return parseReaderPrefs(JSON.parse(localStorage.getItem(KEY) ?? 'null'));
  } catch {
    return DEFAULT_READER_PREFS; // storage unavailable or not JSON
  }
}

let prefs: ReaderPrefs | null = null;
const listeners = new Set<() => void>();

export const getReaderPrefs = (): ReaderPrefs => (prefs ??= load());

export function setReaderPrefs(changes: Partial<ReaderPrefs>): void {
  prefs = { ...getReaderPrefs(), ...changes };
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    /* private mode / storage disabled: kept for this page only */
  }
  listeners.forEach((listener) => listener());
}

/** For tests: read localStorage again. */
export function reloadReaderPrefs(): void {
  prefs = null;
  listeners.forEach((listener) => listener());
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

export const useReaderPrefs = (): ReaderPrefs => useSyncExternalStore(subscribe, getReaderPrefs);
