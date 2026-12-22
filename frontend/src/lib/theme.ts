// Color themes: the palettes in themes.css, which keys off html[data-theme].
// Which one is chosen is part of the look (lib/look.ts); this module knows
// the palettes and puts one on the page. index.html does the same before the
// first paint.

export const THEMES = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'light-blue', label: 'Light blue' },
  { value: 'sepia', label: 'Sepia' },
  { value: 'dark', label: 'Dark' },
  { value: 'dark-blue', label: 'Dark blue' },
  { value: 'black', label: 'Black' },
] as const;

export type Theme = (typeof THEMES)[number]['value'];
export type Palette = Exclude<Theme, 'system'>;

const DARK: readonly Theme[] = ['dark', 'dark-blue', 'black'];

export const isDark = (theme: Theme): boolean => DARK.includes(theme);

const darkQuery = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;

/** Light or dark, as the device is set right now. */
export const deviceTheme = (): 'light' | 'dark' => (darkQuery?.matches ? 'dark' : 'light');

/** Called when the device switches between light and dark. */
export function onDeviceTheme(fn: () => void): void {
  darkQuery?.addEventListener?.('change', fn);
}

/** The palette a choice shows right now. */
export const resolveTheme = (theme: Theme): Palette => (theme === 'system' ? deviceTheme() : theme);

// The same three steps as the inline script in index.html.
export function paintTheme(theme: Theme): void {
  const root = document.documentElement;
  const palette = resolveTheme(theme);
  root.setAttribute('data-theme', palette);
  root.setAttribute('data-bs-theme', isDark(palette) ? 'dark' : 'light');
  const color = getComputedStyle(root).getPropertyValue('--ll-bg').trim();
  if (color) document.querySelector('meta[name="theme-color"]')?.setAttribute('content', color);
}
