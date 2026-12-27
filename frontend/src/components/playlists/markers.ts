// Which friends share a marker on a progress bar (FriendMarkers.tsx).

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
const ofBook = (place: BookPlace) => place.elapsed / place.duration;

/** Friends whose pictures would lie on top of each other on a bar this wide are put together. */
export function clusterMarkers(places: readonly BookPlace[], width: number, fractionOf: (place: BookPlace) => number = ofBook): Cluster[] {
  const clusters: Cluster[] = [];
  const at = (place: BookPlace) => Math.min(1, fractionOf(place));
  const sorted = [...places].sort((a, b) => at(a) - at(b));
  for (const place of sorted) {
    clusters.push({ people: [place], at: at(place) });
    // Two that become one are wider, and may reach the one before.
    while (clusters.length > 1) {
      const [a, b] = clusters.slice(-2);
      if ((b.at - a.at) * width >= (widthOf(a.people.length) + widthOf(b.people.length)) / 2) break;
      const people = [...a.people, ...b.people];
      clusters.splice(-2, 2, { people, at: people.reduce((sum, p) => sum + at(p), 0) / people.length });
    }
  }
  return clusters;
}
