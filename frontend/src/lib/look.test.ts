import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { companion, contrast, deriveAccent, parseColor } from './accent';
import type { User } from '../api/types';
import { ACCENTS, DEFAULT_LOOK, parseLook } from './look';

// The page and panel colors of themes.css, light and dark.
const THEMES = [
  { bg: '#f3f5f8', surface: '#ffffff', dark: false },
  { bg: '#dcebf9', surface: '#f5faff', dark: false },
  { bg: '#f4ead7', surface: '#fcf6ea', dark: false },
  { bg: '#121519', surface: '#1b1f25', dark: true },
  { bg: '#0b1826', surface: '#132538', dark: true },
  { bg: '#000000', surface: '#101113', dark: true },
];

describe('deriveAccent', () => {
  it('keeps every accent readable in every theme, and text on it too', () => {
    const extremes = ['#ffffff', '#000000', '#ffff00', '#0000ff', '#808080'];
    for (const seed of [...ACCENTS.map((a) => a.value), ...extremes]) {
      for (const { bg, surface, dark } of THEMES) {
        const t = deriveAccent(seed, bg, surface, dark)!;
        const accent = parseColor(t.accent)!;
        for (const behind of [bg, surface, t.soft]) {
          expect(contrast(accent, parseColor(behind)!), `${seed} on ${behind}`).toBeGreaterThanOrEqual(4.4);
        }
        for (const fill of [t.accent, t.strong]) {
          expect(contrast(parseColor(t.on)!, parseColor(fill)!), `text on ${fill}`).toBeGreaterThanOrEqual(4.4);
        }
      }
    }
  });

  it('leaves a color that already works alone', () => {
    expect(deriveAccent('#1f4bb3', '#f3f5f8', '#ffffff', false)?.accent).toBe('#1f4bb3');
  });

  it('gives up on what is not a color', () => {
    expect(deriveAccent('red', '#fff', '#fff', false)).toBeNull();
    expect(deriveAccent('#ff0000', '', '', false)).toBeNull();
  });
});

describe('companion', () => {
  it('turns the hue and leaves grays gray', () => {
    expect(companion('#2b5fd9')).not.toBe('#2b5fd9');
    expect(companion('#808080')).toBe('#808080');
  });
});

describe('parseLook', () => {
  it('replaces anything missing or invalid with its default', () => {
    for (const raw of [null, undefined, 'nope', 3]) expect(parseLook(raw)).toEqual(DEFAULT_LOOK);
    expect(
      parseLook({ theme: 'neon', accent: 'red;}', background: 'x', fade: 0, font: 'Comic', textSize: 300, button: 'raised' }),
    ).toEqual({ ...DEFAULT_LOOK, button: 'raised' });
  });
});

const put = vi.hoisted(() => vi.fn(async (_look: object) => ({ success: true })));
vi.mock('../api/endpoints', () => ({ putAppearance: put, uploadBackground: vi.fn(), deleteBackground: vi.fn() }));

const device = { dark: false };
const user = (id: number, appearance: User['appearance'], background_url: string | null = null): User => ({ id, username: `u${id}`, appearance, background_url });
const stored = () => JSON.parse(localStorage.getItem('ll-look')!);
const onPage = () => document.documentElement.dataset;

describe('the look on the page', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    localStorage.clear();
    vi.resetModules();
    put.mockReset().mockResolvedValue({ success: true });
    device.dark = false;
    window.matchMedia = ((query: string) => ({ matches: device.dark, media: query, addEventListener() {} })) as unknown as typeof window.matchMedia;
    document.documentElement.removeAttribute('style');
  });
  afterEach(() => vi.useRealTimers());

  it('is applied when the module loads', async () => {
    localStorage.setItem('ll-look', JSON.stringify({ theme: 'sepia', background: 'glow', glass: true, textSize: 125, tint: false }));
    await import('./look');
    const { theme, surface, button, tint } = onPage();
    expect([theme, surface, button, tint, document.documentElement.style.fontSize]).toEqual(['sepia', 'glass', 'flat', 'off', '125%']);
  });

  it.each([true, false])('gives a new account the theme its device is in (dark: %s), for good', async (dark) => {
    device.dark = dark;
    const look = await import('./look');
    look.syncLook(null, look.lookVersion());
    expect(onPage().theme).toBe(dark ? 'dark' : 'light');
    look.syncLook(user(1, null), look.lookVersion());
    await vi.runAllTimersAsync();
    expect(put).toHaveBeenCalledExactlyOnceWith({ ...DEFAULT_LOOK, theme: dark ? 'dark' : 'light' });
    device.dark = !dark;
    look.setLook({ corners: 'round' });
    expect(onPage().theme).toBe(dark ? 'dark' : 'light');
  });

  it('keeps a theme picked before looks were kept in the account', async () => {
    localStorage.setItem('theme', 'dark-blue');
    const look = await import('./look');
    expect(onPage().theme).toBe('dark-blue');
    look.syncLook(user(1, null), look.lookVersion());
    expect(put.mock.calls[0][0]).toMatchObject({ theme: 'dark-blue' });
    expect(localStorage.getItem('theme')).toBeNull();
  });

  it("shows the account's look on another device", async () => {
    localStorage.setItem('theme', 'dark');
    const look = await import('./look');
    look.syncLook(user(1, { theme: 'sepia', button: 'outline', background: 'photo' }, '/media/b.webp'), look.lookVersion());
    expect([onPage().theme, onPage().button, stored().photo]).toEqual(['sepia', 'outline', '/media/b.webp']);
    await vi.runAllTimersAsync();
    expect(put).not.toHaveBeenCalled();
  });

  it('saves a burst of changes once', async () => {
    const look = await import('./look');
    look.syncLook(user(1, { theme: 'light' }), look.lookVersion());
    look.setLook({ fade: 60 });
    look.setLook({ fade: 70 });
    expect(stored()).toMatchObject({ fade: 70, unsaved: ['fade'] });
    await vi.runAllTimersAsync();
    expect(put).toHaveBeenCalledOnce();
    // Alone, so nothing another device changed meanwhile is undone.
    expect(put).toHaveBeenCalledWith({ fade: 70 });
    expect(stored()).toMatchObject({ fade: 70, unsaved: [] });
  });

  it('does not lose changes made offline, or to an older answer', async () => {
    const look = await import('./look');
    const saved = { theme: 'light' };
    look.syncLook(user(1, saved), look.lookVersion());
    put.mockRejectedValue(new TypeError('offline'));
    const asked = look.lookVersion();
    look.setLook({ shape: 'square' });
    await vi.runAllTimersAsync();
    expect(stored().unsaved).toEqual(['shape']);
    put.mockResolvedValue({ success: true });
    look.syncLook(user(1, saved), asked);
    await vi.runAllTimersAsync();
    expect(look.getLook().shape).toBe('square');
    expect(put.mock.lastCall![0]).toMatchObject({ shape: 'square' });
    // Saved by now, but this answer is from before.
    look.syncLook(user(1, saved), asked);
    expect(look.getLook().shape).toBe('square');
    look.syncLook(user(1, saved), look.lookVersion());
    expect(look.getLook().shape).toBe('pill');
  });

  it('takes what another device changed, and keeps what is unsaved here', async () => {
    const look = await import('./look');
    look.syncLook(user(1, { theme: 'light' }), look.lookVersion());
    put.mockRejectedValue(new TypeError('offline'));
    look.setLook({ shape: 'square' });
    await vi.runAllTimersAsync();
    put.mockResolvedValue({ success: true });
    look.syncLook(user(1, { theme: 'sepia', button: 'soft', shape: 'pill' }), look.lookVersion());
    expect(look.getLook()).toMatchObject({ theme: 'sepia', button: 'soft', shape: 'square' });
    await vi.runAllTimersAsync();
    expect(put).toHaveBeenLastCalledWith({ shape: 'square' });
  });

  it("shows nobody else one user's look", async () => {
    const look = await import('./look');
    look.syncLook(user(1, { theme: 'black', background: 'photo' }, '/media/mine.webp'), look.lookVersion());
    // The session expired: their look stays stored, but isn't shown.
    look.syncLook(null, look.lookVersion());
    expect([onPage().theme, onPage().background]).toEqual(['light', 'plain']);
    look.syncLook(user(2, null), look.lookVersion());
    expect(stored()).toMatchObject({ theme: 'light', background: 'plain', photo: null, owner: 2 });
    look.forgetLook();
    expect(stored()).toMatchObject({ theme: 'system', photo: null, owner: null });
  });

  it('goes back to the default in the light or dark of the device', async () => {
    const look = await import('./look');
    look.setLook({ theme: 'sepia', textSize: 112, background: 'dots', glass: true });
    expect(look.isDefaultLook(look.getLook())).toBe(false);
    look.resetLook();
    expect(look.getLook()).toEqual({ ...DEFAULT_LOOK, theme: 'light' });
    expect(look.isDefaultLook(look.getLook())).toBe(true);
  });

  it('keeps panels solid on a plain page', async () => {
    const look = await import('./look');
    look.setLook({ glass: true });
    expect(onPage().surface).toBe('solid');
    look.setLook({ background: 'gradient' });
    expect(onPage().surface).toBe('glass');
  });

  it('follows another tab', async () => {
    const look = await import('./look');
    window.dispatchEvent(new StorageEvent('storage', { key: 'll-look', newValue: '{"corners":"round","theme":"black"}' }));
    expect(look.getLook().corners).toBe('round');
    expect([onPage().corners, onPage().theme]).toEqual(['round', 'black']);
  });
});
