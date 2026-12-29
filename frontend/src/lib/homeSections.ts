// The home page's sections, which the user can reorder and hide (Settings).

import type { HomeArrangement } from '../api/types';

const SECTIONS = [
  { id: 'continue', label: 'Continue listening' },
  { id: 'recent', label: 'Recently played' },
  { id: 'audiobooks', label: 'Audiobooks' },
  { id: 'episodes', label: 'New episodes' },
  { id: 'songs', label: 'Recent songs' },
  { id: 'added', label: 'Recently added' },
] as const;

export type HomeSectionId = (typeof SECTIONS)[number]['id'];
export interface HomeSection {
  id: HomeSectionId;
  label: string;
  shown: boolean;
}

/** Every section, in the user's order. One added since they arranged them comes last, and shows. */
export function arrangeHome(saved: HomeArrangement | null | undefined): HomeSection[] {
  const order = saved?.order ?? [];
  const place = (id: string) => {
    const at = order.indexOf(id);
    return at < 0 ? order.length : at;
  };
  return [...SECTIONS]
    .sort((a, b) => place(a.id) - place(b.id))
    .map((s) => ({ ...s, shown: !saved?.hidden.includes(s.id) }));
}

export const toArrangement = (sections: readonly HomeSection[]): HomeArrangement => ({
  order: sections.map((s) => s.id),
  hidden: sections.filter((s) => !s.shown).map((s) => s.id),
});
