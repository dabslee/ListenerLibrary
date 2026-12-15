// Lock-screen / OS media controls (Media Session API).

import type { PlaylistRef } from '../api/types';
import type { PlayableTrack } from './context';
import { cleanIconUrl } from './logic';

const ARTWORK_SIZES = ['96x96', '128x128', '192x192', '256x256', '384x384', '512x512'];

function session(): MediaSession | null {
  return typeof navigator !== 'undefined' && 'mediaSession' in navigator ? navigator.mediaSession : null;
}

export function updateMediaMetadata(track: PlayableTrack | null, playlist: PlaylistRef | null): void {
  const ms = session();
  if (!ms || typeof MediaMetadata === 'undefined') return;
  if (!track) {
    ms.metadata = null;
    return;
  }
  const iconUrl = cleanIconUrl(track.icon_url);
  ms.metadata = new MediaMetadata({
    title: track.name,
    artist: track.artist || '',
    album: playlist ? playlist.name : 'ListenerLibrary',
    artwork: iconUrl ? ARTWORK_SIZES.map((sizes) => ({ src: iconUrl, sizes, type: 'image/png' })) : [],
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

/** Install the handlers (null removes them). */
export function setMediaHandlers(h: MediaHandlers | null): void {
  const ms = session();
  if (!ms) return;
  // Leave play/pause to the browser's built-in handling. iOS freezes a
  // backgrounded page's JS shortly after audio pauses, so a JS 'play'
  // handler may not run until the page is reopened; the default action
  // drives the <audio> element directly.
  setHandler(ms, 'play', null);
  setHandler(ms, 'pause', null);
  setHandler(ms, 'seekbackward', h ? (d) => h.seekBy(-(d.seekOffset || 15)) : null);
  setHandler(ms, 'seekforward', h ? (d) => h.seekBy(d.seekOffset || 15) : null);
  setHandler(ms, 'previoustrack', h ? () => h.previous() : null);
  setHandler(ms, 'nexttrack', h ? () => h.next() : null);
  setHandler(ms, 'seekto', h ? (d) => d.seekTime != null && h.seekTo(d.seekTime, !!d.fastSeek) : null);
}
