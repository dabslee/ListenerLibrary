// The fonts to choose from. They are served by the app itself, and declared
// from here rather than in a stylesheet: the service worker downloads every
// font a stylesheet names, and most people use one or none of these.

import atkinson from '@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-wght-normal.woff2?url';
import atkinsonExt from '@fontsource-variable/atkinson-hyperlegible-next/files/atkinson-hyperlegible-next-latin-ext-wght-normal.woff2?url';
import inter from '@fontsource-variable/inter/files/inter-latin-wght-normal.woff2?url';
import interExt from '@fontsource-variable/inter/files/inter-latin-ext-wght-normal.woff2?url';
import literata from '@fontsource-variable/literata/files/literata-latin-wght-normal.woff2?url';
import literataExt from '@fontsource-variable/literata/files/literata-latin-ext-wght-normal.woff2?url';
import nunito from '@fontsource-variable/nunito/files/nunito-latin-wght-normal.woff2?url';
import nunitoExt from '@fontsource-variable/nunito/files/nunito-latin-ext-wght-normal.woff2?url';
import grotesk from '@fontsource-variable/space-grotesk/files/space-grotesk-latin-wght-normal.woff2?url';
import groteskExt from '@fontsource-variable/space-grotesk/files/space-grotesk-latin-ext-wght-normal.woff2?url';

const SANS = 'var(--bs-font-sans-serif)';
const LATIN =
  'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT =
  'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';

interface FontOption {
  value: string;
  label: string;
  stack: string;
  file?: { family: string; latin: string; ext: string; weight: string };
}

export const FONTS = [
  { value: 'system', label: 'Device', stack: SANS },
  {
    value: 'inter',
    label: 'Inter',
    stack: `'LL Inter', ${SANS}`,
    file: { family: 'LL Inter', latin: inter, ext: interExt, weight: '100 900' },
  },
  {
    value: 'nunito',
    label: 'Nunito',
    stack: `'LL Nunito', ${SANS}`,
    file: { family: 'LL Nunito', latin: nunito, ext: nunitoExt, weight: '200 1000' },
  },
  {
    value: 'literata',
    label: 'Literata',
    stack: `'LL Literata', Georgia, serif`,
    file: { family: 'LL Literata', latin: literata, ext: literataExt, weight: '200 900' },
  },
  {
    value: 'grotesk',
    label: 'Space Grotesk',
    stack: `'LL Space Grotesk', ${SANS}`,
    file: { family: 'LL Space Grotesk', latin: grotesk, ext: groteskExt, weight: '300 700' },
  },
  {
    value: 'atkinson',
    label: 'Atkinson',
    stack: `'LL Atkinson', ${SANS}`,
    file: { family: 'LL Atkinson', latin: atkinson, ext: atkinsonExt, weight: '200 800' },
  },
] as const satisfies readonly FontOption[];

export type FontName = (typeof FONTS)[number]['value'];

const declared = new Set<string>();

/** Make a font available; the browser downloads it once text uses it. */
export function declareFont(name: FontName): void {
  const { file }: FontOption = FONTS.find((f) => f.value === name) ?? FONTS[0];
  if (!file || declared.has(name) || typeof FontFace === 'undefined' || !document.fonts) return;
  declared.add(name);
  for (const [url, unicodeRange] of [
    [file.latin, LATIN],
    [file.ext, LATIN_EXT],
  ]) {
    document.fonts.add(new FontFace(file.family, `url(${url}) format('woff2')`, { weight: file.weight, unicodeRange, display: 'swap' }));
  }
}

export const fontStack = (name: FontName): string => (FONTS.find((f) => f.value === name) ?? FONTS[0]).stack;
