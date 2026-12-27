import type { ReactNode } from 'react';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `text` with case-insensitive matches of `query` wrapped in <mark>s. */
export function highlightText(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  // The capture group keeps the matches in split()'s output at odd indexes.
  const pattern = escapeRegExp(q)
    .replace(/['\u2018\u2019\u02bc]/g, "['\u2018\u2019\u02bc]")
    .replace(/["\u201c\u201d]/g, '["\u201c\u201d]')
    .replace(/\s+/g, '\\s+');
  const parts = text.split(new RegExp(`(${pattern})`, 'gi'));
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i}>{part}</mark>
    ) : (
      part
    ),
  );
}
