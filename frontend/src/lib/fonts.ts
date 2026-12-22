// The fonts to choose from. All are open source and served by the app itself,
// so each looks the same on every device; only System follows the device. They
// are declared from here rather than in a stylesheet: the service worker
// downloads every font a stylesheet names, and most people use one or none of
// these.

import baskerville from '@fontsource-variable/libre-baskerville/files/libre-baskerville-latin-wght-normal.woff2?url';
import baskervilleExt from '@fontsource-variable/libre-baskerville/files/libre-baskerville-latin-ext-wght-normal.woff2?url';
import merriweather from '@fontsource-variable/merriweather/files/merriweather-latin-wght-normal.woff2?url';
import merriweatherExt from '@fontsource-variable/merriweather/files/merriweather-latin-ext-wght-normal.woff2?url';
import openSans from '@fontsource-variable/open-sans/files/open-sans-latin-wght-normal.woff2?url';
import openSansExt from '@fontsource-variable/open-sans/files/open-sans-latin-ext-wght-normal.woff2?url';
import roboto from '@fontsource-variable/roboto/files/roboto-latin-wght-normal.woff2?url';
import robotoExt from '@fontsource-variable/roboto/files/roboto-latin-ext-wght-normal.woff2?url';
import lato from '@fontsource/lato/files/lato-latin-400-normal.woff2?url';
import latoExt from '@fontsource/lato/files/lato-latin-ext-400-normal.woff2?url';
import latoBold from '@fontsource/lato/files/lato-latin-700-normal.woff2?url';
import latoBoldExt from '@fontsource/lato/files/lato-latin-ext-700-normal.woff2?url';
import dyslexic from '@fontsource/opendyslexic/files/opendyslexic-latin-400-normal.woff2?url';
import dyslexicBold from '@fontsource/opendyslexic/files/opendyslexic-latin-700-normal.woff2?url';

const SANS = 'var(--bs-font-sans-serif)';
const LATIN =
  'U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD';
const LATIN_EXT =
  'U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF';

interface FontFile {
  url: string;
  weight: string;
  range?: string;
}

interface FontOption {
  value: string;
  label: string;
  stack: string;
  family?: string;
  files?: readonly FontFile[];
}

const pair = (latin: string, ext: string, weight: string): FontFile[] => [
  { url: latin, weight, range: LATIN },
  { url: ext, weight, range: LATIN_EXT },
];

export const FONTS = [
  { value: 'system', label: 'System', stack: SANS },
  {
    value: 'roboto',
    label: 'Roboto',
    stack: `'LL Roboto', ${SANS}`,
    family: 'LL Roboto',
    files: pair(roboto, robotoExt, '100 900'),
  },
  {
    value: 'open-sans',
    label: 'Open Sans',
    stack: `'LL Open Sans', ${SANS}`,
    family: 'LL Open Sans',
    files: pair(openSans, openSansExt, '300 800'),
  },
  {
    value: 'lato',
    label: 'Lato',
    stack: `'LL Lato', ${SANS}`,
    family: 'LL Lato',
    files: [...pair(lato, latoExt, '400'), ...pair(latoBold, latoBoldExt, '700')],
  },
  {
    value: 'merriweather',
    label: 'Merriweather',
    stack: `'LL Merriweather', Georgia, serif`,
    family: 'LL Merriweather',
    files: pair(merriweather, merriweatherExt, '300 900'),
  },
  {
    value: 'baskerville',
    label: 'Libre Baskerville',
    stack: `'LL Baskerville', Georgia, serif`,
    family: 'LL Baskerville',
    files: pair(baskerville, baskervilleExt, '400 700'),
  },
  {
    value: 'opendyslexic',
    label: 'OpenDyslexic',
    stack: `'LL OpenDyslexic', ${SANS}`,
    family: 'LL OpenDyslexic',
    files: [
      { url: dyslexic, weight: '400' },
      { url: dyslexicBold, weight: '700' },
    ],
  },
] as const satisfies readonly FontOption[];

export type FontName = (typeof FONTS)[number]['value'];

const declared = new Set<string>();

/** Make a font available; the browser downloads it once text uses it. */
export function declareFont(name: FontName): void {
  const { family, files }: FontOption = FONTS.find((f) => f.value === name) ?? FONTS[0];
  if (!family || !files || declared.has(family) || typeof FontFace === 'undefined' || !document.fonts) return;
  declared.add(family);
  for (const { url, weight, range } of files) {
    document.fonts.add(
      new FontFace(family, `url(${url}) format('woff2')`, { weight, display: 'swap', ...(range && { unicodeRange: range }) }),
    );
  }
}

export const fontStack = (name: FontName): string => (FONTS.find((f) => f.value === name) ?? FONTS[0]).stack;
