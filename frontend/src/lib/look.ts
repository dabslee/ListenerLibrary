// How the app looks: color theme (lib/theme.ts), accent color, background,
// surfaces, buttons, corners and text. The values become data attributes and
// custom properties on <html>, which styles/look.css turns into tokens.
//
// The look belongs to the account. localStorage keeps a copy, so the next
// start paints right away and changes made offline aren't lost: they stay
// marked as unsaved until the server has them. An account without a look yet
// starts with the default one in the device's light or dark. Signed out, the
// page shows the default look and follows the device.

import { useSyncExternalStore } from 'react';
import { deleteBackground, putAppearance, uploadBackground } from '../api/endpoints';
import { ApiError } from '../api/client';
import type { User } from '../api/types';
import { companion, deriveAccent } from './accent';
import { declareFont, FONTS, fontStack, type FontName } from './fonts';
import { deviceTheme, isDark, onDeviceTheme, paintTheme, resolveTheme, THEMES, type Theme } from './theme';

export const BACKGROUNDS = [
  { value: 'plain', label: 'Plain' },
  { value: 'gradient', label: 'Gradient' },
  { value: 'glow', label: 'Glow' },
  { value: 'dots', label: 'Dots' },
  { value: 'cover', label: 'Now playing' },
  { value: 'photo', label: 'Your picture' },
] as const;
export const SURFACES = [
  { value: 'solid', label: 'Solid' },
  { value: 'frosted', label: 'Frosted' },
  { value: 'glossy', label: 'Glossy' },
] as const;
export const BUTTONS = [
  { value: 'flat', label: 'Flat' },
  { value: 'glossy', label: 'Glossy' },
  { value: 'raised', label: 'Raised' },
  { value: 'soft', label: 'Soft' },
  { value: 'outline', label: 'Outline' },
] as const;
export const SHAPES = [
  { value: 'pill', label: 'Pill' },
  { value: 'rounded', label: 'Rounded' },
  { value: 'square', label: 'Square' },
] as const;
export const CORNERS = [
  { value: 'sharp', label: 'Sharp' },
  { value: 'normal', label: 'Normal' },
  { value: 'round', label: 'Round' },
] as const;
export const TEXT_SIZES = [
  { value: 90, label: 'Small' },
  { value: 100, label: 'Normal' },
  { value: 112, label: 'Large' },
  { value: 125, label: 'Largest' },
] as const;

export interface Look {
  theme: Theme;
  /** '#rrggbb', or null for the theme's own. */
  accent: string | null;
  background: (typeof BACKGROUNDS)[number]['value'];
  /** How much of the page color covers a cover or picture background, in %. */
  fade: number;
  /** Blur of a picture background, in px. */
  blur: number;
  surface: (typeof SURFACES)[number]['value'];
  button: (typeof BUTTONS)[number]['value'];
  shape: (typeof SHAPES)[number]['value'];
  corners: (typeof CORNERS)[number]['value'];
  font: FontName;
  textSize: (typeof TEXT_SIZES)[number]['value'];
  /** Color playlist and player pages from the cover. */
  tint: boolean;
}

/** Below this much page color, text on a busy picture gets hard to read. */
export const FADE_RANGE = [70, 95] as const;
export const BLUR_RANGE = [0, 40] as const;

export const DEFAULT_LOOK: Look = {
  theme: 'system',
  accent: null,
  background: 'plain',
  fade: 80,
  blur: 0,
  surface: 'solid',
  button: 'flat',
  shape: 'pill',
  corners: 'normal',
  font: 'system',
  textSize: 100,
  tint: true,
};

export const ACCENTS = [
  { value: '#e5484d', label: 'Red' },
  { value: '#ef7a1a', label: 'Orange' },
  { value: '#d99a00', label: 'Gold' },
  { value: '#2f9e55', label: 'Green' },
  { value: '#0d9aa8', label: 'Teal' },
  { value: '#2b6fe0', label: 'Blue' },
  { value: '#7656e8', label: 'Violet' },
  { value: '#d6409f', label: 'Pink' },
] as const;

/** What a preset decides besides the theme; text size stays as the user set it. */
type PresetLook = Omit<Look, 'textSize' | 'fade' | 'blur' | 'theme'>;

/** "system" in a preset: light or dark, whichever the device is in when it is picked. */
export const PRESETS: ReadonlyArray<{ name: string; theme: Theme; look: PresetLook }> = [
  { name: 'Classic', theme: 'system', look: preset({}) },
  { name: 'Glass', theme: 'dark', look: preset({ accent: '#7656e8', background: 'glow', surface: 'frosted', corners: 'round' }) },
  { name: 'Now playing', theme: 'dark', look: preset({ background: 'cover', surface: 'frosted', button: 'soft', font: 'inter' }) },
  { name: 'Paperback', theme: 'sepia', look: preset({ button: 'outline', shape: 'rounded', font: 'literata' }) },
  { name: 'Candy', theme: 'light', look: preset({ accent: '#d6409f', background: 'gradient', surface: 'glossy', button: 'glossy', corners: 'round', font: 'nunito' }) },
  { name: 'Arcade', theme: 'black', look: preset({ accent: '#2f9e55', background: 'dots', button: 'raised', shape: 'square', corners: 'sharp', font: 'grotesk' }) },
];

function preset(changes: Partial<PresetLook>): PresetLook {
  const { textSize: _textSize, fade: _fade, blur: _blur, theme: _theme, ...rest } = DEFAULT_LOOK;
  return { ...rest, ...changes };
}

const STORAGE_KEY = 'll-look';
/** Where the theme alone was kept before there were looks. */
const OLD_THEME_KEY = 'theme';

/** A look from storage or the server; anything missing or invalid gets its default. */
export function parseLook(raw: unknown): Look {
  const saved = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof Look, unknown>>;
  const pick = <T,>(options: ReadonlyArray<{ value: T }>, value: unknown, fallback: T): T =>
    options.find((o) => o.value === value)?.value ?? fallback;
  const within = ([min, max]: readonly [number, number], value: unknown, fallback: number) =>
    typeof value === 'number' && value >= min && value <= max ? value : fallback;
  const d = DEFAULT_LOOK;
  return {
    theme: pick<Theme>(THEMES, saved.theme, d.theme),
    accent: typeof saved.accent === 'string' && /^#[0-9a-f]{6}$/i.test(saved.accent) ? saved.accent : null,
    background: pick(BACKGROUNDS, saved.background, d.background),
    fade: within(FADE_RANGE, saved.fade, d.fade),
    blur: within(BLUR_RANGE, saved.blur, d.blur),
    surface: pick(SURFACES, saved.surface, d.surface),
    button: pick(BUTTONS, saved.button, d.button),
    shape: pick(SHAPES, saved.shape, d.shape),
    corners: pick(CORNERS, saved.corners, d.corners),
    font: pick<FontName>(FONTS, saved.font, d.font),
    textSize: pick<Look['textSize']>(TEXT_SIZES, saved.textSize, d.textSize),
    tint: saved.tint !== false,
  };
}

/** What localStorage holds: the look's own fields, plus these. */
interface Stored {
  look: Look;
  /** URL of the account's background picture. */
  photo: string | null;
  /** The user it belongs to; null before anyone signed in. */
  owner: number | null;
  /** Changed since the server last had it. */
  unsaved: boolean;
}

function parseStored(raw: string | null): Stored {
  let saved: Record<string, unknown> = {};
  try {
    saved = (JSON.parse(raw ?? '{}') as typeof saved | null) ?? {};
  } catch {
    /* not JSON */
  }
  return {
    look: parseLook(saved),
    photo: typeof saved.photo === 'string' ? saved.photo : null,
    owner: typeof saved.owner === 'number' ? saved.owner : null,
    unsaved: saved.unsaved === true,
  };
}

function load(): Stored {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return parseStored(raw ?? JSON.stringify({ theme: localStorage.getItem(OLD_THEME_KEY) }));
  } catch {
    return parseStored(null);
  }
}

function store() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ ...state.look, photo: state.photo, owner: state.owner, unsaved: state.unsaved }));
    localStorage.removeItem(OLD_THEME_KEY);
  } catch {
    /* storage blocked: the account still has it */
  }
}

let state = load();
/** Nobody is signed in: show the default look, whatever is stored. */
let signedOut = false;
/** Counts changes made here, to notice one that happened during a request. */
let version = 0;
const listeners = new Set<() => void>();

const shown = (): Look => (signedOut ? DEFAULT_LOOK : state.look);

const ACCENT_TOKENS = { accent: '--ll-accent', strong: '--ll-accent-strong', on: '--ll-on-accent', soft: '--ll-accent-soft' } as const;

function paint() {
  const current = shown();
  paintTheme(current.theme);
  const root = document.documentElement;
  const { style, dataset } = root;
  dataset.background = current.background;
  dataset.surface = current.surface;
  dataset.button = current.button;
  dataset.shape = current.shape;
  dataset.corners = current.corners;
  dataset.tint = current.tint ? 'on' : 'off';
  declareFont(current.font);
  style.setProperty('--ll-font', fontStack(current.font));
  style.fontSize = current.textSize === 100 ? '' : `${current.textSize}%`;

  // The theme's own colors first, to read them; then the picked accent.
  Object.values(ACCENT_TOKENS).forEach((name) => style.removeProperty(name));
  const css = getComputedStyle(root);
  const token = (name: string) => css.getPropertyValue(name).trim();
  let accent = token('--ll-accent');
  const { background, fade } = current;
  const backdrop = {
    tint: background === 'gradient' || background === 'glow' ? 0.3 : 0,
    picture: background === 'cover' || background === 'photo' ? 1 - fade / 100 : 0,
  };
  // The themes' own accents are made for their plain page.
  const tokens =
    (current.accent !== null || backdrop.tint || backdrop.picture) &&
    deriveAccent(current.accent ?? accent, token('--ll-bg'), token('--ll-surface'), isDark(resolveTheme(current.theme)), backdrop);
  if (tokens) {
    accent = tokens.accent;
    for (const key of Object.keys(ACCENT_TOKENS) as Array<keyof typeof ACCENT_TOKENS>) {
      style.setProperty(ACCENT_TOKENS[key], tokens[key]);
    }
  }
  const second = companion(accent);
  if (second) style.setProperty('--ll-accent-2', second);
}

function changed() {
  paint();
  listeners.forEach((fn) => fn());
}

/** How long to wait for more changes (a slider being dragged) before saving. */
const SAVE_DELAY_MS = 600;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** Send an unsaved look to the account. Failing that it stays unsaved, and goes out later. */
async function save(): Promise<void> {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!state.unsaved || state.owner === null || signedOut) return;
  const { owner } = state;
  const sent = version;
  try {
    await putAppearance(state.look);
  } catch {
    return;
  }
  if (version !== sent || state.owner !== owner) return;
  state = { ...state, unsaved: false };
  store();
}

/** Change part of the look: at once here, and soon after in the account. */
export function setLook(changes: Partial<Look>): void {
  version += 1;
  state = { ...state, look: { ...state.look, ...changes }, unsaved: true };
  store();
  changed();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => void save(), SAVE_DELAY_MS);
}

export const lookVersion = (): number => version;

/**
 * The server said who is signed in, and how their app looks. `since`: the
 * lookVersion() when it was asked, so an answer older than a change made here
 * doesn't undo it.
 */
export function syncLook(user: User | null, since: number): void {
  signedOut = user === null;
  // `appearance` is missing in answers from before there were looks.
  if (user && user.appearance !== undefined) {
    const mine = state.owner === user.id;
    const photo = user.background_url ?? null;
    if (mine && (state.unsaved || version !== since)) {
      state = { ...state, photo };
      void save();
    } else if (user.appearance) {
      state = { look: parseLook(user.appearance), photo, owner: user.id, unsaved: false };
    } else {
      // Their first look: what this browser had before looks were kept in
      // the account, or the default, in the device's light or dark.
      const look = state.owner === null || mine ? state.look : DEFAULT_LOOK;
      state = { look: { ...look, theme: resolveTheme(look.theme) }, photo, owner: user.id, unsaved: true };
      void save();
    }
    store();
  }
  changed();
}

/** Before signing out: send what isn't saved yet, while that is still possible. */
export const flushLook = save;

/** Signed out: leave nothing of the user's look in this browser. */
export function forgetLook(): void {
  clearTimeout(saveTimer);
  version += 1;
  state = parseStored(null);
  signedOut = true;
  store();
  changed();
}

export function applyPreset(p: (typeof PRESETS)[number]): void {
  setLook({ ...p.look, theme: resolveTheme(p.theme) });
}

export function resetLook(): void {
  setLook({ ...DEFAULT_LOOK, theme: deviceTheme() });
}

/** The preset on screen, or undefined once anything was changed. */
export function matchPreset(look: Look): (typeof PRESETS)[number] | undefined {
  const sameTheme = (theme: Theme) => (theme === 'system' ? ['system', 'light', 'dark'].includes(look.theme) : theme === look.theme);
  return PRESETS.find((p) => sameTheme(p.theme) && (Object.keys(p.look) as Array<keyof PresetLook>).every((k) => p.look[k] === look[k]));
}

/** Longest side of a background picture; the server keeps no more than this. */
const PHOTO_SIZE = 1920;

/** A photo made small enough to upload quickly. As it is when this browser can't read it: the server says why. */
async function shrink(file: File): Promise<Blob> {
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, PHOTO_SIZE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const ctx = canvas.getContext('2d');
    if (!ctx) return file;
    // JPEG has no transparency; without this it would turn black.
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    return (await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88))) ?? file;
  } catch {
    return file;
  }
}

function setPhotoUrl(photo: string | null, background: Look['background']) {
  state = { ...state, photo };
  setLook({ background });
}

/** Use a picture as the background. Throws an ApiError when the server refuses it. */
export async function setPhoto(file: File): Promise<void> {
  const { user } = await uploadBackground(await shrink(file));
  if (!user.background_url) throw new ApiError(500, "That picture couldn't be used.");
  setPhotoUrl(user.background_url, 'photo');
}

export async function removePhoto(): Promise<void> {
  await deleteBackground();
  setPhotoUrl(null, state.look.background === 'photo' ? 'plain' : state.look.background);
}

if (typeof window !== 'undefined') {
  // Changes made in another tab (which also saves them).
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY) return;
    state = parseStored(e.newValue);
    changed();
  });
  window.addEventListener('online', () => void save());
  // Don't leave a change waiting while the app is in the background.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && saveTimer) void save();
  });
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const getLook = (): Look => shown();
export const useLook = (): Look => useSyncExternalStore(subscribe, shown);
/** The background picture's URL. */
export const useLookPhoto = (): string | null => useSyncExternalStore(subscribe, () => (signedOut ? null : state.photo));

// "System" and the signed-out pages follow the device.
onDeviceTheme(() => {
  if (shown().theme === 'system') changed();
});
paint();
