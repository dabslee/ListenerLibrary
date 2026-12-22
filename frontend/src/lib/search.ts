/** A list shorter than this is quicker to read than to search. */
export const SEARCH_FROM = 8;

/** Whether any of `texts` contains `query`. */
export function matches(query: string, ...texts: Array<string | null | undefined>): boolean {
  const q = query.trim().toLowerCase();
  return !q || texts.some((t) => t?.toLowerCase().includes(q));
}
