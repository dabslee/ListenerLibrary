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
  if (typeof MediaMetadata !== 'undefined') {
    if (!track) {
      ms.metadata = null;
    } else {
      const iconUrl = cleanIconUrl(track.icon_url);
      ms.metadata = new MediaMetadata({
        title: track.name,
        artist: track.artist || '',
        album: playlist ? playlist.name : 'ListenerLibrary',
        artwork: iconUrl ? ARTWORK_SIZES.map((sizes) => ({ src: iconUrl, sizes })) : [],
      });
    }
  }
  // A new Now Playing item can drop the skip handlers on iOS, which then
  // shows greyed-out previous/next buttons: register the whole set again
  // after every change, not just the track buttons.
  if (handlers) setMediaHandlers(handlers);
  else applyTrackButtons(ms);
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
let lastRegistered = 0;

/** How often keepMediaHandlers registers the handlers again during playback. */
export const MEDIA_HANDLER_REFRESH_MS = 5000;

/**
 * Previous/next track for songs; none for podcasts and audiobooks, which get
 * 15-second skip buttons instead. iOS shows either the seek pair or the track
 * pair: the skip buttons while seekbackward/seekforward handlers are
 * registered and there are no track handlers, and greyed-out previous/next
 * when neither pair has handlers (what it shows once WebKit has dropped the
 * seek handlers, hence keepMediaHandlers).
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
  applyTrackButtons(ms);
  setHandler(ms, 'seekbackward', h ? (d) => h.seekBy(-(d.seekOffset || 15)) : null);
  setHandler(ms, 'seekforward', h ? (d) => h.seekBy(d.seekOffset || 15) : null);
  setHandler(ms, 'seekto', h ? (d) => d.seekTime != null && h.seekTo(d.seekTime, !!d.fastSeek) : null);
  lastRegistered = Date.now();
}

/**
 * Register the current handlers again. iOS ignores handlers set before the
 * audio became its Now Playing item (it then shows disabled previous/next
 * buttons), so this runs every time playback starts.
 */
export function refreshMediaHandlers(): void {
  if (handlers) setMediaHandlers(handlers);
}

/**
 * Called on every timeupdate: registers the handlers again at most every
 * MEDIA_HANDLER_REFRESH_MS. WebKit drops them when its Now Playing session
 * restarts (a new source, the page coming back from the background), and not
 * always before the 'playing' event, so the lock screen heals itself within
 * a few seconds whenever that happens.
 */
export function keepMediaHandlers(now = Date.now()): void {
  if (now - lastRegistered >= MEDIA_HANDLER_REFRESH_MS) refreshMediaHandlers();
}
