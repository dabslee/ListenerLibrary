// An accent color picked by the user, made to work in the theme on screen:
// readable as text on its surfaces, with matching text on top of it.

type Rgb = [number, number, number];

export interface AccentTokens {
  accent: string;
  strong: string;
  on: string;
  soft: string;
}

export function parseColor(value: string): Rgb | null {
  const hex = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (hex) return [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)) as Rgb;
  const short = /^#([0-9a-f]{3})$/i.exec(value.trim());
  return short ? ([...short[1]].map((c) => parseInt(c + c, 16)) as Rgb) : null;
}

const toHex = (rgb: Rgb) => `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

const mix = (a: Rgb, b: Rgb, amountOfB: number): Rgb => a.map((c, i) => c + (b[i] - c) * amountOfB) as Rgb;

function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const BLACK: Rgb = [0, 0, 0];
const WHITE: Rgb = [255, 255, 255];
const INK: Rgb = [14, 18, 28];
/** WCAG AA for text. */
const READABLE = 4.5;

/** What besides the plain page color can be behind text. */
export interface Backdrop {
  /** Share of the accent itself in the background (gradient, glow). */
  tint?: number;
  /** Share of a picture that shows through its fade. */
  picture?: number;
}

/** A mark that shows on `color`. */
export function tickOn(color: string): string {
  const rgb = parseColor(color);
  return rgb && contrast(rgb, WHITE) < 3 ? toHex(INK) : '#ffffff';
}

/** The tokens for `seed`: moved toward black (light themes) or white (dark ones) until it reads well. */
export function deriveAccent(seed: string, bg: string, surface: string, dark: boolean, { tint = 0, picture = 0 }: Backdrop = {}): AccentTokens | null {
  const base = parseColor(seed);
  const page = parseColor(bg);
  const panel = parseColor(surface);
  if (!base || !page || !panel) return null;
  const toward = dark ? WHITE : BLACK;
  let accent = base;
  let soft = base;
  for (let step = 0; step <= 50; step++) {
    accent = mix(base, toward, step / 50);
    soft = mix(panel, accent, dark ? 0.2 : 0.13);
    const behind = [
      page,
      panel,
      soft,
      // A row under the pointer.
      mix(page, dark ? WHITE : INK, 0.09),
      mix(page, accent, tint),
      // A picture can be anything; reckon with a fairly unhelpful one.
      mix(page, dark ? WHITE : BLACK, picture * 0.6),
    ];
    if (behind.every((c) => contrast(accent, c) >= READABLE)) break;
  }
  const on = contrast(accent, WHITE) >= contrast(accent, INK) ? WHITE : INK;
  return { accent: toHex(accent), strong: toHex(mix(accent, toward, 0.24)), on: toHex(on), soft: toHex(soft) };
}

/** A second color to go with it, further around the color wheel. */
export function companion(color: string, degrees = 70): string | null {
  const rgb = parseColor(color);
  if (!rgb) return null;
  // Rotation about the gray axis (the same matrix as CSS hue-rotate()).
  const a = (degrees * Math.PI) / 180;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const [r, g, b] = rgb;
  const clamp = (v: number) => Math.min(255, Math.max(0, v));
  return toHex([
    clamp(r * (0.213 + cos * 0.787 - sin * 0.213) + g * (0.715 - cos * 0.715 - sin * 0.715) + b * (0.072 - cos * 0.072 + sin * 0.928)),
    clamp(r * (0.213 - cos * 0.213 + sin * 0.143) + g * (0.715 + cos * 0.285 + sin * 0.14) + b * (0.072 - cos * 0.072 - sin * 0.283)),
    clamp(r * (0.213 - cos * 0.213 - sin * 0.787) + g * (0.715 - cos * 0.715 + sin * 0.715) + b * (0.072 + cos * 0.928 + sin * 0.072)),
  ]);
}
