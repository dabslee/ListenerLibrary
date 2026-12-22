// Lock-screen / OS media controls (Media Session API).

import type { PlaylistRef } from '../api/types';
import { isSpoken } from '../lib/media';
import type { PlayableTrack } from './context';
import { cleanIconUrl } from './logic';

const ARTWORK_SIZES = ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'];

function session(): MediaSession | null {
  return typeof navigator !== 'undefined' && 'mediaSession' in navigator ? navigator.mediaSession : null;
}

export function updateMediaMetadata(track: PlayableTrack | null, playlist: PlaylistRef | null): void {
  const ms = session();
  if (!ms) return;
  isPodcast = isSpoken(track?.type);
  applyTrackButtons(ms);
  if (typeof MediaMetadata === 'undefined') return;
  if (!track) {
    ms.metadata = null;
    return;
  }
  const iconUrl = cleanIconUrl(track.icon_url);
  ms.metadata = new MediaMetadata({
    title: track.name,
    artist: track.artist || '',
    album: playlist ? playlist.name : 'ListenerLibrary',
    artwork: iconUrl ? ARTWORK_SIZES.map((sizes) => ({ src: iconUrl, sizes })) : [],
  });
}

export function setMediaPlaybackState(state: MediaSessionPlaybackState): void {
  const ms = session();
  if (ms) ms.playbackState = state;
}

export interface MediaHandlers {
  seekBy(deltaSeconds: number): void;
  seekTo(seconds: number, fastSeek: boolean): void;
  previous(): void;
  next(): void;
}

function setHandler(ms: MediaSession, action: MediaSessionAction, handler: MediaSessionActionHandler | null): void {
  try {
    ms.setActionHandler(action, handler);
  } catch {
    /* action not supported by this browser */
  }
}

let handlers: MediaHandlers | null = null;
let isPodcast = false;

/**
 * Previous/next track for songs; none for podcasts. iOS shows its skip
 * back/forward buttons (seekbackward/seekforward) only when there are no
 * track handlers, so a podcast gets the same skip controls as in the app.
 */
function applyTrackButtons(ms: MediaSession): void {
  const h = isPodcast ? null : handlers;
  setHandler(ms, 'previoustrack', h ? () => h.previous() : null);
  setHandler(ms, 'nexttrack', h ? () => h.next() : null);
}

/** Install the handlers (null removes them). */
export function setMediaHandlers(h: MediaHandlers | null): void {
  const ms = session();
  if (!ms) return;
  handlers = h;
  // Leave play/pause to the browser's built-in handling. iOS freezes a
  // backgrounded page's JS shortly after audio pauses, so a JS 'play'
  // handler may not run until the page is reopened; the default action
  // drives the <audio> element directly.
  setHandler(ms, 'play', null);
  setHandler(ms, 'pause', null);
  setHandler(ms, 'seekbackward', h ? (d) => h.seekBy(-(d.seekOffset || 15)) : null);
  setHandler(ms, 'seekforward', h ? (d) => h.seekBy(d.seekOffset || 15) : null);
  applyTrackButtons(ms);
  setHandler(ms, 'seekto', h ? (d) => d.seekTime != null && h.seekTo(d.seekTime, !!d.fastSeek) : null);
}

/**
 * Register the current handlers again. iOS ignores handlers set before the
 * audio became its Now Playing item (it then shows disabled previous/next
 * buttons), so this runs every time playback starts.
 */
export function refreshMediaHandlers(): void {
  if (handlers) setMediaHandlers(handlers);
}
