// Which friends share a marker on a book's progress bar (FriendMarkers.tsx).

import type { BookPlace } from '../../api/types';

/** Pixels across a friend's picture. */
export const MARKER_SIZE = 26;
/** How far apart those of one marker are. */
export const STACK_STEP = 15;
/** At most this many are drawn for a marker, the last one for all who are left. */
export const STACKED = 3;

interface Cluster {
  people: BookPlace[];
  /** 0 to 1. */
  at: number;
}

const widthOf = (count: number) => MARKER_SIZE + STACK_STEP * (Math.min(count, STACKED) - 1);
const middle = (people: BookPlace[]) => people.reduce((sum, p) => sum + p.elapsed / p.duration, 0) / people.length;

/** Friends whose pictures would lie on top of each other on a bar this wide are put together. */
export function clusterMarkers(places: readonly BookPlace[], width: number): Cluster[] {
  const clusters: Cluster[] = [];
  const sorted = [...places].sort((a, b) => a.elapsed / a.duration - b.elapsed / b.duration);
  for (const place of sorted) {
    clusters.push({ people: [place], at: Math.min(1, place.elapsed / place.duration) });
    // Two that become one are wider, and may reach the one before.
    while (clusters.length > 1) {
      const [a, b] = clusters.slice(-2);
      if ((b.at - a.at) * width >= (widthOf(a.people.length) + widthOf(b.people.length)) / 2) break;
      const people = [...a.people, ...b.people];
      clusters.splice(-2, 2, { people, at: Math.min(1, middle(people)) });
    }
  }
  return clusters;
}
