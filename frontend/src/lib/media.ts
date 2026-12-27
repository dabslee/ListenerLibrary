// What the three kinds of audio have in common and where they differ.
// Songs start over each time and are stepped through; podcasts and
// audiobooks ("spoken") remember where the listener is, and are skipped
// through in seconds.

import type { PlaylistKind, TrackType } from '../api/types';

export const TRACK_TYPES: ReadonlyArray<{ value: TrackType; label: string; plural: string; icon: string }> = [
  { value: 'song', label: 'Song', plural: 'Music', icon: 'fa-music' },
  { value: 'podcast', label: 'Podcast', plural: 'Podcasts', icon: 'fa-podcast' },
  { value: 'audiobook', label: 'Audiobook', plural: 'Audiobooks', icon: 'fa-book-open' },
];

export function isTrackType(value: unknown): value is TrackType {
  return TRACK_TYPES.some((t) => t.value === value);
}

/** A stored or legacy type string as a TrackType (anything unknown is a song). */
export function toTrackType(value: unknown): TrackType {
  return isTrackType(value) ? value : 'song';
}

/** Podcasts and audiobooks: the position is saved and playback resumes there. */
export function isSpoken(type: TrackType | null | undefined): boolean {
  return type === 'podcast' || type === 'audiobook';
}

const typeInfo = (type: TrackType) => TRACK_TYPES.find((t) => t.value === type) ?? TRACK_TYPES[0];
export const typeIcon = (type: TrackType): string => typeInfo(type).icon;
export const typeLabel = (type: TrackType): string => typeInfo(type).label;

/** What a playlist is, from the tracks in it. */
export function kindLabel(kind: PlaylistKind | undefined): string {
  if (kind === 'audiobook') return 'Audiobook';
  if (kind === 'podcast') return 'Podcast';
  return 'Playlist';
}

export function kindIcon(kind: PlaylistKind | undefined): string {
  return kind && kind !== 'mixed' ? typeIcon(kind) : 'fa-music';
}

/** "12 segments", "1 episode", "8 tracks". The files of an audiobook need not be its chapters, which their names tell. */
export function countLabel(count: number, kind?: PlaylistKind): string {
  const noun = kind === 'audiobook' ? 'segment' : kind === 'podcast' ? 'episode' : 'track';
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}
