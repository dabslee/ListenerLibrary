// Color theme (themes.css keys off html[data-theme]). The choice is kept in
// localStorage 'theme'; index.html applies it before first paint, and this
// module keeps the page and every theme control in sync with it. "System"
// (also what applies until a choice is made) follows the device's light or
// dark setting.

import { useSyncExternalStore } from 'react';

export const THEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'light-blue', label: 'Light blue' },
  { value: 'dark-blue', label: 'Dark blue' },
] as const;

export type Theme = (typeof THEMES)[number]['value'];

const STORAGE_KEY = 'theme';
const DEFAULT_THEME: Theme = 'system';

function isTheme(value: unknown): value is Theme {
  return THEMES.some((t) => t.value === value);
}

function readStoredTheme(): Theme {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return isTheme(saved) ? saved : DEFAULT_THEME;
  } catch {
    return DEFAULT_THEME;
  }
}

const darkQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

/** The palette a choice shows right now. */
function resolveTheme(theme: Theme): Exclude<Theme, 'system'> {
  if (theme !== 'system') return theme;
  return darkQuery?.matches ? 'dark' : 'light';
}

let current: Theme = readStoredTheme();
const listeners = new Set<() => void>();

// The same three steps as the inline script in index.html.
function paint() {
  const root = document.documentElement;
  const resolved = resolveTheme(current);
  root.setAttribute('data-theme', resolved);
  root.setAttribute('data-bs-theme', resolved.startsWith('dark') ? 'dark' : 'light');
  const color = getComputedStyle(root).getPropertyValue('--ll-bg').trim();
  if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
}

function apply(theme: Theme) {
  current = theme;
  paint();
  listeners.forEach((fn) => fn());
}

// The device switched between light and dark.
darkQuery?.addEventListener?.('change', () => {
  if (current === 'system') paint();
});

export function getTheme(): Theme {
  return current;
}

export function setTheme(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* storage unavailable (private mode): still switch for this page */
  }
  apply(theme);
}

// Follow theme changes made in other tabs (one listener while anyone subscribes).
function onStorage(e: StorageEvent) {
  if (e.key === STORAGE_KEY) apply(readStoredTheme());
}

function subscribe(fn: () => void): () => void {
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

/** The chosen theme plus a setter that persists and applies it. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  return [useSyncExternalStore(subscribe, getTheme), setTheme];
}
