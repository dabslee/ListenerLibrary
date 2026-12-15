import type { ReactNode } from 'react';

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** `text` with case-insensitive matches of `query` wrapped in yellow <mark>s. */
export function highlightText(text: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return text;
  // The capture group keeps the matches in split()'s output at odd indexes.
  const parts = text.split(new RegExp(`(${escapeRegExp(q)})`, 'gi'));
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <mark key={i} className="p-0" style={{ backgroundColor: 'yellow' }}>
        {part}
      </mark>
    ) : (
      part
    ),
  );
}
