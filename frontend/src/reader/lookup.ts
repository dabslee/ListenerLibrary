// What a word means and who or what it is, from Wiktionary and Wikipedia.
// Nothing but the word goes to them, and of their answers only the text is used.

import { plain } from './bookText';

const WIKTIONARY = 'https://en.wiktionary.org';
const WIKIPEDIA = 'https://en.wikipedia.org';
const TIMEOUT_MS = 10_000;
const LONGEST = 100;

export interface Meaning {
  language: string;
  parts: Array<{ part: string; senses: string[] }>;
}
export interface Summary {
  title: string;
  extract: string;
}

/** The word without the punctuation around it. */
export function cleanTerm(text: string): string {
  const term = plain(text).trim();
  return (term.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') || term).slice(0, LONGEST);
}

/** The JSON at `url`; null when there is no such page. */
async function ask(url: string, signal: AbortSignal): Promise<unknown> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop);
  const timer = setTimeout(stop, TIMEOUT_MS);
  try {
    const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return await response.json();
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', stop);
  }
}

function textOf(html: string): string {
  const page = new DOMParser().parseFromString(html, 'text/html');
  page.querySelectorAll('style, script').forEach((el) => el.remove());
  // The items of a list in a definition would run together.
  page.querySelectorAll('li, dd, br').forEach((el) => el.before(' '));
  return (page.body.textContent ?? '').replace(/\s+/g, ' ').trim();
}

interface WiktionaryPart {
  partOfSpeech?: string;
  language?: string;
  definitions?: Array<{ definition?: string }>;
}

function meaningsIn(answer: unknown): Meaning[] {
  const byLanguage = new Map<string, Meaning>();
  // Keys are 'en', 'fr', … and 'other'.
  for (const parts of Object.values((answer ?? {}) as Record<string, WiktionaryPart[]>)) {
    if (!Array.isArray(parts)) continue;
    for (const { partOfSpeech = '', language = '', definitions = [] } of parts) {
      const senses = definitions.map((d) => textOf(d.definition ?? '')).filter(Boolean);
      if (!senses.length) continue;
      const meaning = byLanguage.get(language) ?? { language, parts: [] };
      const same = meaning.parts.find((p) => p.part === partOfSpeech);
      if (same) same.senses.push(...senses);
      else meaning.parts.push({ part: partOfSpeech, senses });
      byLanguage.set(language, meaning);
    }
  }
  return [...byLanguage.values()].sort((a, b) => Number(b.language === 'English') - Number(a.language === 'English'));
}

const withoutPossessive = (term: string) => term.replace(/'s$/i, '');
const pathOf = (term: string) => encodeURIComponent(term.replace(/ /g, '_'));

/** English first; [] when it isn't in Wiktionary. */
export async function define(term: string, signal: AbortSignal): Promise<Meaning[]> {
  // "Lantern" at the start of a sentence is "lantern"; "Paris" is only itself.
  const spellings = new Set([term.toLowerCase(), term, withoutPossessive(term.toLowerCase()), withoutPossessive(term)]);
  let found: Meaning[] = [];
  for (const spelling of spellings) {
    const meanings = meaningsIn(await ask(`${WIKTIONARY}/api/rest_v1/page/definition/${pathOf(spelling)}`, signal));
    if (meanings[0]?.language === 'English') return meanings;
    if (!found.length) found = meanings;
  }
  return found;
}

/** null when there is no article with this title. */
export async function summarize(term: string, signal: AbortSignal): Promise<Summary | null> {
  for (const title of new Set([term, withoutPossessive(term)])) {
    const answer = (await ask(`${WIKIPEDIA}/api/rest_v1/page/summary/${pathOf(title)}`, signal)) as { type?: string; title?: string; extract?: string } | null;
    if (answer?.type === 'standard' && answer.extract) return { title: answer.title ?? title, extract: answer.extract };
  }
  return null;
}

/** Straight to the page with this title, if there is one. */
const searchUrl = (site: string, term: string) => `${site}/wiki/Special:Search?search=${encodeURIComponent(term)}`;

export function lookupLinks(term: string): Array<{ label: string; url: string }> {
  const { language = 'en' } = navigator;
  // Only these come in kinds that are written differently.
  const to = /^(zh|pt)-/i.test(language) ? language : language.split('-')[0];
  return [
    { label: 'Wiktionary', url: searchUrl(WIKTIONARY, term) },
    { label: 'Wikipedia', url: searchUrl(WIKIPEDIA, term) },
    { label: 'Translate', url: `https://translate.google.com/?sl=auto&tl=${encodeURIComponent(to)}&text=${encodeURIComponent(term)}` },
  ];
}
