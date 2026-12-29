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
  if (handlers) refreshMediaHandlers();
  else applyTrackButtons(ms);
}

// Never set mediaSession.playbackState: browsers know from the <audio> element.
// Since iOS 27, 'playing' makes WebKit start a media session of the page's own
// (MediaSession::setPlaybackState), which can't be seeked. Set on 'play', it came
// after the audio's and so became the current one, and the lock screen lost its
// skip buttons until the next pause and play.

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
/** Instead of the browser's own (setListenerHandlers). */
let listener: { play(): void; pause(): void } | null = null;
let isPodcast = false;
let renewTimer: ReturnType<typeof setTimeout> | undefined;
let renewals: number[] = [];
let nextRenewal = 0;

/** Long enough for WebKit's processes to have seen the change before. */
export const RENEW_GAP_MS = 300;
/** The waits before keepMediaHandlers does it again; it goes on with the last one. */
export const RENEWALS_MS = [1000, 1000, 2000, 4000, 8000, 15_000, 30_000];

/**
 * Previous/next track for songs; none for podcasts and audiobooks, which get
 * 15-second skip buttons instead. iOS shows either the seek pair or the track
 * pair: the skip buttons while seekbackward/seekforward handlers are
 * registered and there are no track handlers, and greyed-out previous/next
 * when it has neither (see refreshMediaHandlers).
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
  clearTimeout(renewTimer);
  // Leave play/pause to the browser's built-in handling. iOS freezes a
  // backgrounded page's JS shortly after audio pauses, so a JS 'play'
  // handler may not run until the page is reopened; the default action
  // drives the <audio> element directly.
  setHandler(ms, 'play', listener && (() => listener?.play()));
  setHandler(ms, 'pause', listener && (() => listener?.pause()));
  applyTrackButtons(ms);
  setHandler(ms, 'seekbackward', h ? (d) => h.seekBy(-(d.seekOffset || 15)) : null);
  setHandler(ms, 'seekforward', h ? (d) => h.seekBy(d.seekOffset || 15) : null);
  setHandler(ms, 'seekto', h ? (d) => d.seekTime != null && h.seekTo(d.seekTime, !!d.fastSeek) : null);
}

/**
 * The buttons of who listens along in a shared session, in place of
 * setMediaHandlers' (null for those): play goes on listening, and pause does
 * nothing, as only the host pauses. Unless they may, too: with `controls`.
 */
export function setListenerHandlers(listen: (() => void) | null, controls: (MediaHandlers & { play(): void; pause(): void }) | null = null): void {
  listener = listen && (controls ?? { play: listen, pause() {} });
  setMediaHandlers(listen && controls);
}

/**
 * Make iOS show the buttons of the current handlers.
 *
 * WebKit leaves out the skip buttons and the scrubber as long as it doesn't
 * know that the audio can be seeked, and once it does, it only registers them
 * if the set of actions is another than before (RemoteCommandListenerCocoa::
 * updateSupportedCommands; the same goes for its media process when that was
 * restarted). Until then the lock screen has greyed-out previous/next buttons.
 * Setting the same handlers again changes nothing, and neither does removing
 * and setting one at once, as changes are gathered. So the set is changed for a
 * moment: without the scrubber, which is the least noticeable.
 */
export function refreshMediaHandlers(): void {
  if (!handlers) return;
  setMediaHandlers(handlers);
  renewTimer = setTimeout(() => {
    const ms = session();
    if (ms) setHandler(ms, 'seekto', null);
    renewTimer = setTimeout(() => handlers && setMediaHandlers(handlers), RENEW_GAP_MS);
  }, RENEW_GAP_MS);
}

/**
 * Playback starts, or the phone is locked while it goes on. That may be before
 * iOS knows that the audio can be seeked, and nothing tells when it does, so
 * keepMediaHandlers tries again, often at first.
 */
export function renewMediaHandlers(): void {
  refreshMediaHandlers();
  renewals = [...RENEWALS_MS];
  nextRenewal = Date.now() + renewals[0];
}

/** Called on every timeupdate. */
export function keepMediaHandlers(now = Date.now()): void {
  if (now < nextRenewal) return;
  if (renewals.length > 1) renewals.shift();
  nextRenewal = now + (renewals[0] ?? RENEWALS_MS[RENEWALS_MS.length - 1]);
  refreshMediaHandlers();
}
