// Colour theme (themes.css keys off html[data-theme]). The choice is kept in
// localStorage 'theme', as before; index.html applies it before first paint,
// and this module keeps the navbar and profile selects in sync with it.

import { useSyncExternalStore } from 'react';

export const THEMES = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'light-blue', label: 'Light blue' },
  { value: 'dark-blue', label: 'Dark blue' },
] as const;

export type Theme = (typeof THEMES)[number]['value'];

const STORAGE_KEY = 'theme';
const DEFAULT_THEME: Theme = 'light';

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

let current: Theme = readStoredTheme();
const listeners = new Set<() => void>();

function apply(theme: Theme) {
  current = theme;
  document.documentElement.setAttribute('data-theme', theme);
  listeners.forEach((fn) => fn());
}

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

/** The active theme plus a setter that persists and applies it. */
export function useTheme(): [Theme, (theme: Theme) => void] {
  return [useSyncExternalStore(subscribe, getTheme), setTheme];
}

/** Value-to-theme guard for <select> change handlers. */
export function parseTheme(value: string): Theme {
  return isTheme(value) ? value : DEFAULT_THEME;
}
