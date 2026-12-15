# React frontend: architecture and API contract

The Django app is now a JSON API plus a React single-page app (SPA) in
`frontend/`. Django keeps the models, auth (session cookies), file
streaming, admin, the transcription/duration workers and password reset.
React owns every user-facing page.

Why: the audio element lives at the root of the SPA, so moving between
pages never interrupts playback, and the player can talk to the server in
the background to keep several devices in sync.

## Layout

```
frontend/                 Vite + React + TypeScript SPA
  public/sw.js            service worker source (served by Django at /sw.js)
  src/api/                fetch client (CSRF), DTO types, endpoint helpers
  src/player/             PlayerProvider (audio, queue, sync), player UI
  src/offline/            IndexedDB, downloads, offline hooks, SW registration
  src/pages/              one component per route
  src/components/         shared UI (layout, navbar, toasts, modals)
  src/styles/             style.css + themes.css (from the old static/css)
player/api.py             JSON API views
player/serializers.py     model -> dict helpers shared by the API views
player/spa.py             serves the SPA index.html, sw.js and manifest
```

Build: `npm run build` in `frontend/` writes `frontend/dist/` with
`base: '/static/'`, so the hashed bundles are referenced as
`/static/assets/...`. `frontend/dist` is in `STATICFILES_DIRS`, so
`collectstatic` copies the bundles to `staticfiles/assets/`, where host nginx
already serves `/static/`. Django's catch-all view returns
`frontend/dist/index.html` for every SPA route.

Dev: run Django on :8000 (`USE_SQLITE=1 python manage.py runserver`) and
`npm run dev` in `frontend/` (Vite on :5173, proxying `/api`, `/track`,
`/media`, `/static`, `/accounts`, `/admin`, `/sw.js` and
`/manifest.webmanifest` to :8000). Open http://localhost:5173.

## SPA routes

Old Django page URLs are kept, so bookmarks and the PWA start URL keep
working:

| Path | Page |
|---|---|
| `/` | Tracks (library) |
| `/play_focus/` | Full-screen player with transcript |
| `/upload/` | Upload track |
| `/track/:id/edit/` | Edit track + transcript management |
| `/transcripts/` | Transcription list |
| `/playlists/` | Playlist list |
| `/playlists/create/` | Create playlist |
| `/playlists/upload/` | Upload a folder of tracks as a playlist |
| `/playlists/:id/` | Playlist detail |
| `/playlists/:id/edit/` | Edit playlist |
| `/downloads/` | Offline downloads |
| `/profile/` | Profile: theme, this device's name, storage |
| `/login/` | Login (`/accounts/login/` redirects here) |
| `/register/` | Register |

Django still owns: `/admin/`, `/accounts/password_reset/...` (Django's
built-in pages), `/track/<id>/stream/`, `/track/<id>/download/`,
`/track/<id>/transcript/export/`, `/sw.js`, `/manifest.webmanifest`,
`/api/...`. Everything else falls through to the SPA.

## API conventions

- All endpoints live under `/api/`, take and return JSON unless they accept
  file uploads (then `multipart/form-data`), and use the Django session
  cookie.
- Unsafe methods need the `X-CSRFToken` header (value of the `csrftoken`
  cookie). `GET /api/session/` always sets that cookie.
- Not logged in: `401 {"error": "Authentication required."}` (never a
  redirect).
- Not found or not yours: `404 {"error": "..."}`.
- Validation errors: `400 {"error": "<summary>", "errors": {"<field>": ["msg", ...], "__all__": [...]}}`.
- Success responses are documented per endpoint. Times are ISO-8601 strings
  unless the field name ends in `_ms` (epoch milliseconds).
- URLs in responses are root-relative (`/track/5/stream/`), never absolute.

### DTOs

```ts
type TrackType = 'song' | 'podcast';
type TranscriptStatus = 'none' | 'pending' | 'processing' | 'completed' | 'failed';

interface Track {
  id: number;
  name: string;
  artist: string | null;
  type: TrackType;
  duration: number;          // seconds, 0 if unknown
  file_size: number;         // bytes
  icon_url: string | null;   // e.g. /media/track_icons/x.png
  stream_url: string;        // /track/<id>/stream/
  download_url: string;      // /track/<id>/download/ (owner only, else null)
  position: number;          // this user's podcast progress (0 for songs)
  last_played: string | null;
  transcript_status: TranscriptStatus;
  is_owner: boolean;
  playlist_ids?: number[];   // owned playlists that contain it (track list only)
}

interface Transcript {
  track_id: number;
  status: Exclude<TranscriptStatus, 'none'>;
  error_message: string | null;
  created_at: string;
  updated_at: string;
  processing_started_at: string | null;
  export_url: string | null; // /track/<id>/transcript/export/ when completed
}

interface PlaylistSummary {
  id: number;
  name: string;
  image_url: string | null;
  is_owner: boolean;
  owner_username: string;
  track_count: number;
  total_duration: number;
  updated_at: string;
}

interface PlaylistDetail extends PlaylistSummary {
  items: Track[];            // ordered; filtered when ?search= is given
  track_ids: number[];       // all track ids in order (unfiltered)
}

interface PlaybackState {
  track: Track | null;
  position: number;
  playlist: { id: number; name: string } | null;
  shuffle: boolean;
  is_playing: boolean;
  device_id: string;         // '' when unknown (legacy rows)
  device_name: string;
  recorded_at_ms: number;    // when the reporting device captured it
}

interface Bookmark {
  id: number;
  name: string;
  track: { id: number; name: string } | null;
  position: number;
  playlist: { id: number; name: string } | null;
  shuffle: boolean;
}

interface Paginated<T> {
  results: T[];
  count: number;
  page: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
}

interface StorageInfo { usage: number; limit: number; percentage: number; }
```

### Session and auth

| Method + path | Body | Response |
|---|---|---|
| `GET /api/session/` | | `{authenticated: bool, user: {id, username} \| null}`; sets `csrftoken` |
| `POST /api/auth/login/` | `{username, password}` | `{user}`; `400` on bad credentials |
| `POST /api/auth/logout/` | | `{status: 'success'}` |
| `POST /api/auth/register/` | `{username, password1, password2}` | `{user}` (logged in); `400` with field errors, or `__all__` when registration is closed by the storage cap |
| `GET /api/profile/` | | `{user: {id, username}, storage: StorageInfo, track_count, playlist_count}` |

### Tracks

| Method + path | Body / query | Response |
|---|---|---|
| `GET /api/tracks/` | `?search=&artist=&playlist=<id>&sort=name\|last_played&page=N` (10 per page) | `Paginated<Track>` (with `playlist_ids`) |
| `GET /api/library/` | | `{artists: string[], playlists: [{id, name}] (owned), storage: StorageInfo}` |
| `GET /api/tracks/options/` | | `[{id, name, artist}]` all owned tracks by name (playlist editor) |
| `POST /api/tracks/` | multipart: `name, artist, type, file, icon?, source_file? (.srt), request_transcript? ('on'\|'true')` | `201 {track}` |
| `GET /api/tracks/<id>/` | | `{track, transcript: Transcript \| null}` (owner only) |
| `POST /api/tracks/<id>/` | multipart, every field optional: `name, artist, type, file, icon` | `{track}` |
| `DELETE /api/tracks/<id>/` | | `{status: 'success', message}` |
| `POST /api/tracks/<id>/transcript/` | multipart `action=request` or `action=upload` + `source_file` | `{transcript}` |
| `POST /api/tracks/<id>/transcript/cancel/` | | `{transcript}`; `400` unless pending/processing |
| `GET /api/tracks/<id>/transcript/segments/` | | `{status: 'success', transcript: [{start, end, text}]}` or `{status: 'unavailable'}` |
| `GET /api/transcripts/` | `?page=N` (20 per page) | `Paginated<{track: Track, transcript: Transcript}>` newest first |
| `GET /api/transcripts/search/` | `?q=<2+ chars>&playlist_id=` | `[{track: Track, start_time, start_time_formatted, text}]` max 20 |

Storage limits, mutagen duration detection and SRT validation behave as in
the old views.

### Playlists

| Method + path | Body / query | Response |
|---|---|---|
| `GET /api/playlists/` | | `PlaylistSummary[]` (owned or shared with me) |
| `POST /api/playlists/` | multipart `name, image?, tracks` (repeated track ids) | `201 {playlist: PlaylistSummary}` |
| `POST /api/playlists/upload/` | multipart `name, image?, default_track_type, default_track_icon?, tracks` (repeated audio files) | `201 {playlist: PlaylistSummary}` |
| `GET /api/playlists/<id>/` | `?search=` | `PlaylistDetail` |
| `POST /api/playlists/<id>/` | multipart `name?, image?, tracks?` (when `tracks` present it replaces the set, keeping order of tracks that stay) | `{playlist: PlaylistSummary}` (owner only) |
| `DELETE /api/playlists/<id>/` | | `{status: 'success'}` |
| `POST /api/playlists/<id>/reorder/` | `{track_ids: number[]}` | `{status: 'success'}` |
| `POST /api/playlists/<id>/tracks/` | `{track_id}` toggles membership | `{status, action: 'added'\|'removed', message}` |
| `DELETE /api/playlists/<id>/tracks/<track_id>/` | | `{status, message}` |

`GET /api/playlists/<id>/` without `search` is also what the player uses to
build its queue (`items` in order, with each podcast's `position`).

### Playback and cross-device sync

| Method + path | Body | Response |
|---|---|---|
| `GET /api/playback/` | | `{state: PlaybackState \| null, server_time_ms}` |
| `POST /api/playback/` | `{track_id, position, playlist_id?, shuffle?, is_playing?, device_id?, device_name?, recorded_at? (ms), podcast_only?}` | `{status, applied_state, applied_podcast, state, server_time_ms}` |
| `POST /api/update_playback_state/` | same | same (legacy alias for clients cached before the port) |

Server rules (extending the old `update_playback_state`):

1. Newest-wins on `recorded_at` for `UserPlaybackState` and
   `PodcastProgress`; a `recorded_at` in the future is clamped to now;
   `UserTrackLastPlayed` only moves forward. `podcast_only` skips
   `UserPlaybackState`.
2. Active-device guard: when the stored state says another device
   (`device_id` differs, both non-empty) `is_playing`, and its
   `recorded_at` is under 30 s old, an update with `is_playing: false` from
   this device does not replace `UserPlaybackState` (`applied_state:
   false`). A paused or idle device can't clobber the one that is playing;
   a device that starts playing (`is_playing: true`) always takes over.
3. Accessors (users a playlist is shared with) can report progress for that
   playlist's tracks, as before.

Client rules (PlayerProvider):

- Each browser has a `device_id` (random, in `localStorage`) and an
  editable `device_name` (default from the user agent, e.g. "Chrome on
  Windows").
- Local-first: every second while playing, state is written to IndexedDB
  (`OfflineDB.putSync`), as before. The server gets a POST every 5 s while
  playing, and right away on play, pause, seek, track change, shuffle
  toggle, and `pagehide`. Unsynced IndexedDB records are replayed on load
  and on `online`, like the old `syncOfflinePlayback`.
- This device only POSTs state when it is the active device: it is
  playing, or the user just acted on it. A pause caused by a remote
  takeover, or a state adopted from another device, is never echoed back.
- Polling: `GET /api/playback/` every 5 s while the page is visible, not
  at all when hidden and idle, plus right away on `visibilitychange` (to
  visible), `focus` and `online`. While playing, each 5 s report first reads
  `GET /api/playback/` (visible or hidden), so a device that has been
  playing for a while notices a takeover before its next report instead of
  taking the state back from the device that just pressed play.
- When the server state comes from another device and is newer than
  anything this device has recorded or adopted:
  - this device is playing and the other one `is_playing` → pause locally
    (no POST) and toast "Playback moved to <device_name>";
  - this device is not playing → adopt it: load the track, playlist queue
    and shuffle without autoplay, at `position` plus elapsed time when
    `is_playing` (computed against `server_time_ms`). The player bar shows
    "Playing on <device_name>" while the other device is playing, and
    pressing play takes over.

### Bookmarks

| Method + path | Body | Response |
|---|---|---|
| `GET /api/bookmarks/` | | `Bookmark[]` by name |
| `POST /api/bookmarks/` | `{name, track_id?, position?, playlist_id?, shuffle?}`; without `track_id` it uses the stored playback state | `201 {bookmark}`; `400` if there is nothing to bookmark |
| `DELETE /api/bookmarks/<id>/` | | `{status: 'success', message}` |
| `POST /api/bookmarks/<id>/play/` | `{device_id?, device_name?}` | `{state: PlaybackState}` (also stored as the playback state) |

## Offline (PWA)

Unchanged in behaviour from the template version:

- `OfflineDB` (IndexedDB `ll-offline`: `tracks`, `audio`, `sync` stores) is
  ported as-is to `src/offline/db.ts`, so downloads saved by the old
  frontend still work.
- The service worker serves `/track/<id>/stream/` from IndexedDB when the
  track is downloaded (with Range support), caches `/media/` images, and
  precaches the SPA shell (`/` plus the bundles it references). Navigation
  requests are network-first with the cached shell as fallback, so every
  SPA route opens offline. GET `/api/` responses are network-first with a
  cache fallback, so the last-seen library and playlists show offline.
- Django serves `/sw.js` with `Service-Worker-Allowed: /` and
  `Cache-Control: no-cache`, and stamps a version (hash of `index.html`) into
  it so a deploy updates the worker.
