# React frontend: architecture and API contract

The Django app is now a JSON API plus a React single-page app (SPA) in
`frontend/`. Django keeps the models, auth (session cookies), file
streaming, admin, the transcription/duration workers and password change.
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
  src/sessions/           shared sessions: the host's reports, the guest's player
  src/offline/            IndexedDB, downloads, offline hooks, SW registration
  src/pages/              one component per route
  src/components/         shared UI (shell/ = sidebar and tab bar, rows, cards, toasts, modals)
  src/styles/             themes.css (color tokens per theme), look.css (tokens for panels, buttons, corners, backgrounds), style.css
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
| `/` | Home: continue listening, recent playlists, audiobooks, new episodes, recent songs. An old library link with `?artist=`, `search`, `playlist`, `sort` or `page` redirects to `/tracks/` |
| `/search/` | Search playlists, tracks and transcripts at once (`?search=`) |
| `/tracks/` | Tracks, filtered by type, artist or playlist |
| `/play_focus/` | Full-screen player with transcript: a sheet over the page it was opened from, which stays mounted (`lib/pageCover.ts`) |
| `/upload/` | Upload track (`?playlist=<id>`, from a playlist's "Upload Track" button, preselects that playlist and returns to it after the upload if the track went into it) |
| `/track/:id/edit/` | Edit track + transcript management |
| `/transcripts/` | Transcription list |
| `/playlists/` | Playlist list |
| `/playlists/create/` | Create playlist |
| `/playlists/upload/` | Upload a folder of tracks as a playlist |
| `/playlists/:id/` | Playlist detail |
| `/playlists/:id/edit/` | Edit playlist |
| `/friends/` | Friends, what they are listening to, friend requests, and the playlists shared with the user |
| `/downloads/` | Offline downloads |
| `/appearance/` | Theme, accent color, background, corners, buttons and font |
| `/profile/` | Settings: profile picture, privacy, this device's name, storage |
| `/login/` | Login (`/accounts/login/` redirects here) |
| `/register/` | Register |

Django still owns: `/admin/`, `/accounts/password_change/` (Django's
built-in page), `/track/<id>/stream/`, `/track/<id>/download/`,
`/track/<id>/transcript/export/`, `/ebook/<ebook id>/download/`, `/sw.js`,
`/manifest.webmanifest`, `/api/...`. Everything else falls through to the SPA.

## API conventions

- All endpoints live under `/api/`, take and return JSON unless they accept
  file uploads (then `multipart/form-data`), and use the Django session
  cookie.
- Unsafe methods need the `X-CSRFToken` header: the value of the CSRF
  cookie, named `__Host-csrftoken` in production (`DEBUG` off; the prefix
  makes browsers refuse a copy planted by a sibling subdomain) and
  `csrftoken` with `DEBUG`. The frontend reads whichever is present
  (`getCsrfToken()` in `src/api/client.ts`). `GET /api/session/` always sets
  that cookie.
- Not logged in: `401 {"error": "Authentication required."}` (never a
  redirect). `/track/<id>/stream/` and `/track/<id>/download/` also answer a
  plain `401` when the browser marks the request as not a page navigation
  (`Sec-Fetch-Mode` other than `navigate`: an `<audio>` element, the offline
  download's `fetch`), so those never get the login page in place of audio;
  opened as a page they still redirect to `/login/?next=...`.
- Not found or not yours: `404 {"error": "..."}`.
- Validation errors: `400 {"error": "<summary>", "errors": {"<field>": ["msg", ...], "__all__": [...]}}`.
- Unexpected server errors: `500 {"error": "..."}` (logged), never Django's
  HTML error page. Numbers must be finite: `NaN`, `Infinity` and `1e400`
  are rejected like any malformed value.
- Success responses are documented per endpoint. Times are ISO-8601 strings
  unless the field name ends in `_ms` (epoch milliseconds).
- URLs in responses are root-relative (`/track/5/stream/`), never absolute.

### DTOs

```ts
type TrackType = 'song' | 'podcast' | 'audiobook';
type TranscriptStatus = 'none' | 'pending' | 'processing' | 'completed' | 'failed';

interface User {
  id: number;
  username: string;
  avatar_url: string | null;
  avatar_color: string;          // hex; behind the initial shown without a picture
  background_url: string | null; // the picture behind the pages
  appearance: object | null;     // the look, as lib/look.ts saves it
  share_listening: boolean;      // friends see what the user listens to
  share_progress: boolean;       // friends see where they are in audiobooks both can open
}

// What others see of a user.
interface Person {
  id: number;
  username: string;
  avatar_url: string | null;
  avatar_color: string;
}

interface Friend extends Person {
  status: 'listening' | 'idle' | 'private';
  listening: {
    name: string;
    artist: string | null;
    type: TrackType;
    book: string | null;         // the audiobook a chapter is from
    image_url: string | null;
    playlist_id: number | null;  // only when the user can open that playlist
  } | null;
}

// Where a friend is in an audiobook.
interface BookPlace extends Person {
  status: 'started' | 'finished' | 'not_started' | 'private';
  chapter: number | null;        // from 1; only when started
  chapter_count: number;
  elapsed: number;               // seconds into the whole book
  track_id: number | null;       // the chapter; only when started
  position: number;              // seconds into it
  duration: number;
}

interface FriendRequest {
  id: number;
  user: Person;                  // the other one; without a picture when the user asked
  created_at: string;
}

interface Track {
  id: number;
  name: string;
  artist: string | null;
  type: TrackType;
  duration: number;          // seconds, 0 if unknown
  file_size: number;         // bytes
  icon_url: string | null;   // e.g. /media/track_icons/x.png
  stream_url: string;        // /track/<id>/stream/
  download_url: string | null; // /track/<id>/download/ (owner only, else null)
  position: number;          // this user's podcast or audiobook progress (0 for songs)
  position_recorded_at_ms: number; // when `position` was recorded (server clock); 0 if none
  last_played: string | null;
  updated_at: string;        // last upload or edit (the "Last Modified" sort)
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
  owner_avatar_url: string | null;
  owner_avatar_color: string;
  track_count: number;
  total_duration: number;
  kind: TrackType | 'mixed' | null; // the type its tracks share; null when empty
  artist: string | null;     // the artist (author, show) its tracks share
  updated_at: string;
  last_played?: string | null; // paged list and home only
}

interface PlaylistDetail extends PlaylistSummary {
  items: Track[];            // ordered; filtered when ?search= is given
  track_ids: number[];       // all track ids in order (unfiltered)
  ebook_id: number | null;   // the book to read along in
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

interface GroupedBookmarks {
  bookmarks: Bookmark[];     // in no book, by name
  books: Array<{             // by playlist name; only those with bookmarks
    ebook_id: number;
    playlist: { id: number; name: string };
    bookmarks: Array<        // in the book's order
      | (Bookmark & { kind: 'audio' })
      | {
          kind: 'book'; id: string; start: EbookPoint; text: string; note: string;   // of the EbookAnnotation
          // Where it is read; null while its chapter isn't lined up.
          track: { id: number; name: string } | null; position: number | null;
        }>;
  }>;
}

interface Paginated<T> {
  results: T[];
  count: number;
  page: number;
  num_pages: number;
  has_next: boolean;
  has_previous: boolean;
}

interface HomeFeed {         // at most 12 per shelf
  continue_listening: Array<{
    track: Track;            // the episode or chapter to resume
    playlist: { id: number; name: string } | null;
    image_url: string | null;
    // For an audiobook in a playlist; seconds, across the whole book.
    book: { chapter: number; chapter_count: number; elapsed: number; duration: number } | null;
  }>;
  recent_playlists: PlaylistSummary[];
  audiobooks: PlaylistSummary[]; // playlists with audiobook tracks
  new_episodes: Track[];     // podcasts never played or marked as played
  recent_songs: Track[];
  new_playlists: PlaylistSummary[];
}

interface StorageInfo { usage: number; limit: number; percentage: number; }
```

### Session and auth

| Method + path | Body | Response |
|---|---|---|
| `GET /api/session/` | | `{authenticated: bool, user: User \| null}`; sets the CSRF cookie |
| `POST /api/auth/login/` | `{username, password}` | `{user}`; `400` on bad credentials |
| `POST /api/auth/logout/` | | `{status: 'success'}` |
| `POST /api/auth/register/` | `{username, password1, password2}` | `{user}` (logged in); `400` with field errors, or `__all__` when registration is closed by the storage cap |
| `POST /api/profile/avatar/` | multipart `picture` (an image under 10 MB; stored like covers, at most 512 px) | `{user: User}` |
| `DELETE /api/profile/avatar/` | | `{user: User}` |
| `POST`, `DELETE /api/profile/background/` | as for the avatar, but kept larger | `{user: User}` |
| `PUT /api/profile/appearance/` | `{appearance}`: the options that changed; the others stay | `{success: true}` |
| `PUT /api/profile/privacy/` | `{share_listening?: bool, share_progress?: bool}` | `{user: User}` |
| `GET /api/profile/` | | `{user: User, storage: StorageInfo, track_count, playlist_count}` |

### Friends

| Method + path | Body | Response |
|---|---|---|
| `GET /api/friends/` | | `{friends: Friend[], incoming: FriendRequest[], outgoing: FriendRequest[]}` |
| `POST /api/friends/requests/` | `{username}` | `201 {status: 'requested' \| 'accepted', username}`: `accepted` when they had asked the user already; `400` with the reason in `errors.username` |
| `POST /api/friends/requests/<id>/` | | `{status: 'success'}`; accepts a request to the user, `404` when it is gone |
| `DELETE /api/friends/requests/<id>/` | | `{status: 'success'}`; declines a request to the user, or withdraws their own |
| `DELETE /api/friends/<user id>/` | | `{status: 'success'}`; ends the friendship, unshares the playlists the two shared with each other and takes them out of each other's shared sessions |

A username matches exactly, or in other capitals if only one user has it.
`listening` comes from the playback state (below): a friend is listening when
it says so and was updated in the last 60 seconds. The page asks every 10
seconds, the rest of the app every minute (for the number of requests in the
menu), and neither while the app is hidden (`src/friends/FriendsContext.tsx`).
A guest of a shared session isn't listening to anything of their own, so the
page says "In your session" (or whose) from what the session tells.

A friend's place in a book is where "Resume" would take them
(`player/progress.py`, as for the home page): the chapter played last or, when
that is finished, the next one.

### Shared sessions

A host plays to the friends they invited. See `player/shared_sessions.py` and
`src/sessions/`.

```ts
interface SharedState {            // what the host's player reports
  track_id: number | null;
  next_track_id: number | null;    // what follows by itself
  playlist_id: number | null;
  up_next_ids: number[];           // queued by hand, and the rest of the playlist:
  rest_ids: number[];              // at most the next 100 of each
  position: number;
  is_playing: boolean;
  playback_rate: number;
  recorded_at: number;             // when it was at `position` (epoch ms, server clock)
}
interface HostedSession {
  id: number;
  client: string;                  // the browser tab it runs in: a random id
  members: (Person & {status: 'invited' | 'listening' | 'left', can_control: boolean})[];
}
interface SessionInvitation {
  id: number;
  host: Person;
  is_in: boolean;
  has_joined: boolean;             // now or earlier
  invited_at_ms: number;           // new when they are asked again
}
interface JoinedSession {
  id: number;
  host: Person;
  can_control: boolean;            // the user may use the host's player
  listeners: Person[];             // the other guests
  track: (Track & {can_open: boolean}) | null;
  next_track: (Track & {can_open: boolean}) | null;
  playlist: PlaylistRef | null;    // only when the guest can open it
  book: string | null;             // the audiobook a chapter is from
  queue_key: string;               // another one when the host's queue changed
  position: number; is_playing: boolean; playback_rate: number;
  recorded_at_ms: number; server_time_ms: number;
}
type QueuedTrack = Pick<Track, 'id' | 'name' | 'artist' | 'type' | 'duration' | 'icon_url'>;
interface SessionCommand {         // what a guest who can control pressed
  id: number;
  username: string;
  action: 'play' | 'pause' | 'next' | 'prev' | 'seek' | 'skip' | 'rate';
  value: number | null;            // where to seek, how far to skip (seconds), or the speed (0.5 to 3)
  track_id: number | null;         // what played for them
}
interface SessionQueue {
  track_id: number | null;         // what played then
  up_next: QueuedTrack[];
  rest: QueuedTrack[];
  chapters: QueuedTrack[] | null;  // all of the book that plays, if its name is told
}
```

| Method + path | Body | Response |
|---|---|---|
| `GET /api/shared-sessions/` | | `{hosting: HostedSession \| null, invitations: SessionInvitation[]}` |
| `POST /api/shared-sessions/` | `{client} & SharedState` | `201 {session: HostedSession}`; replaces the one the user hosts, and leaves the one they are in |
| `POST /api/shared-sessions/<id>/` | `{client} & SharedState`, or `{client, leaving: true}` | `{session: HostedSession, server_time_ms}`; `404` when it is over or runs in another tab |
| `DELETE /api/shared-sessions/<id>/` | | `{status: 'success'}`; the host ends it |
| `PUT /api/shared-sessions/<id>/members/<user id>/` | `{can_control?: boolean}` | `{session: HostedSession}`; the host invites a friend (`400` for others) |
| `PATCH /api/shared-sessions/<id>/members/<user id>/` | `{can_control: boolean}` | `{session: HostedSession}`; changes that without asking them again |
| `DELETE /api/shared-sessions/<id>/members/<user id>/` | | `{session: HostedSession}`; the host takes someone out |
| `POST /api/shared-sessions/<id>/commands/` | `{action, value?, track_id?}` | `{status: 'success'}`; `404` for who isn't in it, `403` for who can't control |
| `GET /api/shared-sessions/<id>/commands/` | `?client=&after=<command id>` | `{commands: SessionCommand[], waited_ms}`; for the host's tab. Answered when there are some after that one, or after 8 seconds |
| `POST /api/shared-sessions/<id>/join/` | | `{session: JoinedSession}`; `404` when it is over or the user isn't invited, `409` while they host one |
| `DELETE /api/shared-sessions/<id>/join/` | | `{status: 'success'}`; leaves. Joining again works for as long as it is open |
| `GET /api/shared-sessions/<id>/` | `?known=<version>` | `{session: JoinedSession, waited_ms}`; `404` for who isn't in it. With `known`, answered when `session.version` is another one, or after 8 seconds |
| `GET /api/shared-sessions/<id>/queue/` | | `SessionQueue`; `404` for who isn't in it |

- Every 3 seconds, a visible tab asks for invitations (15 while the user has no friends).
- The host's tab reports at once when something changes and every 5 seconds,
  which is what keeps the session open (a player that waits for data for over a
  second reports that it is paused, so guests wait with it): it ends 1 minute after the last
  report when that said it was playing (2 minutes when not: browsers slow the
  timers of a silent hidden tab down), or 15 seconds after the page said it was closing (`leaving`). A
  reload is back before that and goes on with it (`sessionStorage`).
- A guest's request waits at the server until the host reports something, and is
  followed by the next. It takes a thread meanwhile, so each server process lets
  4 of them wait (`_waiting` in `shared_sessions.py`); the others are answered at
  once and ask every 2 seconds.
- Guests work out where the host is by now from `position`, `recorded_at_ms` and
  the server's clock (`sessions/clock.ts`). Reports that differ by less than 0.75
  seconds from that are averaged out rather than followed. For up to 1.5 seconds
  off they play a little faster or slower, once, for as long as that takes; for
  more they jump, ahead by what loading took the last time. At the end of a track
  they go on with `next_track` without waiting.
- While someone is in a session they may stream its current and next track, and
  read the transcripts and the book that go with them. They can't download them.
- A guest with `can_control` plays, pauses, seeks, skips, goes to the next or
  previous track and sets the speed; what else plays stays the host's to pick, and so do shuffle
  and repeat. Their player does it at once and holds on to it for up to 4
  seconds, until a report of the host's agrees (`SessionFollower.control`). The
  host's tab asks for commands only while such a guest listens
  (`sessions/commands.ts`), does them, says who it was and reports. Commands
  are dropped after 10 seconds, and those for another track than the current one are ignored
  (all but play, pause and the speed).
- Guests see the host's queue and a book's chapters, without buttons. They ask
  for them when `queue_key` changes and once a minute (`sessions/queue.ts`), and
  they take the place of the lists in the player's context. The tracks in them can't be
  streamed before they are the next one.
- The guest's own player stops and keeps what it had. Nothing they hear in a
  session counts as their own listening. `SharedSessionsProvider` puts what they
  hear in the player's contexts instead, with actions that only say that the
  host decides what plays, or, for who can control, act on the host's player. What shows how far the user is themselves uses
  `useOwnPlayer()`, and the e-reader doesn't save its place meanwhile.
- A strip on both players says who listens along, for the host with a link to the
  Friends page and for guests with a button to leave (`sessions/SessionStrip.tsx`). The
  e-reader has a line in its controls instead.
- One tab plays: a guest whose other tab starts to play leaves the session.

### Tracks

| Method + path | Body / query | Response |
|---|---|---|
| `GET /api/tracks/` | `?search=&artist=&type=song\|podcast\|audiobook&playlist=<id>&sort=name\|last_played\|last_modified&page=N&per_page=` (10 per page, at most 60) | `Paginated<Track>` (with `playlist_ids`) |
| `GET /api/home/` | | `HomeFeed` |
| `GET /api/library/` | | `{artists: string[], playlists: [{id, name}] (owned), storage: StorageInfo}` |
| `GET /api/tracks/options/` | | `[{id, name, artist}]` all owned tracks by name (playlist editor) |
| `POST /api/tracks/` | multipart: `name, artist, type, file, icon?, source_file? (.srt), request_transcript? ('on'\|'true'), playlists? (repeated ids of owned playlists)` | `201 {track}` (with `playlist_ids`) |
| `GET /api/tracks/<id>/` | | `{track, transcript: Transcript \| null}` (owner only) |
| `POST /api/tracks/<id>/` | multipart, every field optional: `name, artist, type, file, icon` | `{track}` |
| `DELETE /api/tracks/<id>/` | | `{status: 'success', message}` |
| `POST /api/tracks/<id>/transcript/` | multipart `action=request` or `action=upload` + `source_file` | `{transcript}` |
| `POST /api/tracks/<id>/transcript/cancel/` | | `{transcript}`; `400` unless pending/processing |
| `GET /api/tracks/<id>/transcript/segments/` | | `{status: 'success', transcript: [{start, end, text}]}` or `{status: 'unavailable'}` |
| `GET /api/transcripts/` | `?page=N` (20 per page) | `Paginated<{track: Track, transcript: Transcript}>` newest first |
| `POST /api/tracks/access/` | `{track_ids}` (at most 5000) | `{user_id, track_ids}`: those the user may play (owned, or in a playlist shared with them). For the downloads, below |
| `GET /api/transcripts/search/` | `?q=<2+ chars>&playlist_id=` | `[{track: Track, start_time, start_time_formatted, text}]` max 20. A track that is lined up with an EPUB is searched in the book's words, any other in its transcript's (`player/booksearch.py`) |

Storage limits, mutagen duration detection and SRT validation behave as in
the old views, plus:

- `file` must have an audio extension (`player/media_types.py`: mp3, m4a,
  m4b, wav, ogg, opus, flac, ...), for single uploads and playlist folder
  uploads. `/track/<id>/stream/` sends only those audio types (anything else
  stored earlier goes out as `application/octet-stream`) with
  `X-Content-Type-Options: nosniff` and `Content-Security-Policy: sandbox`.
- Track names can't contain line breaks or other control characters.
- `sort` on `GET /api/tracks/`: `name` (default; name, then id),
  `last_played` (this user's most recent play first, never-played last,
  then name) or `last_modified` (`updated_at` newest first, then id
  descending). `updated_at` moves on upload and on any edit through
  `POST /api/tracks/<id>/`; `fix_track_durations` leaves it alone.
- `GET /api/home/`: `continue_listening` holds unfinished podcast episodes and
  audiobooks, most recently played first. A book (the playlist its chapters
  are in) appears once, at the chapter played last, or at the next one when
  that is finished; a finished book is left out. A track within 10 s of its
  end counts as finished (`FINISHED_MARGIN_SECONDS`, the same as the
  player's `NEAR_END_SECONDS`).
- `playlists` on `POST /api/tracks/` (optional, repeated): the new track is
  appended to the end of each listed playlist (after its highest `order`)
  and each one's `updated_at` is bumped. Only playlists the user owns
  count; an id of someone else's playlist (shared with the user or not) or
  a malformed id is a `400` with `errors.playlists`, and nothing is created.
  The pickable playlists are `GET /api/library/`'s `playlists`. The response
  track carries `playlist_ids` so the caller sees where it landed.
- `.srt` uploads are limited to 10 MB. A rejected transcript upload is
  recorded as `failed` but its file is not stored.
- Replacing a track's audio or icon, or a transcript's source file, deletes
  the old file; deleting a track, transcript or playlist deletes its files.

### Playlists

| Method + path | Body / query | Response |
|---|---|---|
| `GET /api/playlists/` | | `PlaylistSummary[]` (owned or shared with me) |
| `GET /api/playlists/?page=N` | `&search=&owner=mine\|shared&artist=&kind=song\|podcast\|audiobook&sort=last_played\|name\|last_modified\|last_shared&per_page=` (10 per page, at most 60) | `Paginated<PlaylistSummary>` |
| `POST /api/playlists/` | multipart `name, image?, tracks` (repeated track ids) | `201 {playlist: PlaylistSummary}` |
| `POST /api/playlists/upload/` | multipart `name, artist?, image?, default_track_type, default_track_icon?, tracks, ebook?` (repeated audio files; an `.m4b` becomes one track per chapter) | `201 {playlist: PlaylistSummary}` |
| `GET /api/playlists/<id>/` | `?search=` | `PlaylistDetail` |
| `POST /api/playlists/<id>/` | multipart `name?, image?, tracks?, ebook?, remove_ebook?` (when `tracks` present it replaces the set, keeping order of tracks that stay), `track_type?` (sets the type of every track of mine in it) | `{playlist: PlaylistSummary}` (owner only) |
| `DELETE /api/playlists/<id>/` | | `{status: 'success'}` |
| `POST /api/playlists/<id>/reorder/` | `{track_ids: number[]}` | `{status: 'success'}` |
| `POST /api/playlists/<id>/tracks/` | `{track_id, action?: 'add'\|'remove'}`; without `action` it toggles | `{status, action: 'added'\|'removed', message}` |
| `DELETE /api/playlists/<id>/tracks/<track_id>/` | | `{status, message}` |
| `GET /api/playlists/<id>/shares/` | | `{people: (Person & {is_friend, has_access})[]}` (owner only): their friends, and anyone else the admin gave access |
| `GET /api/playlists/<id>/friends/` | | `{shown, people: BookPlace[]}`: where the user's friends who can open this audiobook are in it, playing or not, furthest first. `[]` for a playlist that isn't all audiobook chapters, and while the user hides them (`shown: false`) |
| `PUT /api/playlists/<id>/friends/` | `{shown}` | as `GET`; whether the user sees their friends in this audiobook. For them only |
| `PUT /api/playlists/<id>/shares/<user id>/` | | `{status: 'success'}` (owner only); `400` when that user isn't a friend |
| `DELETE /api/playlists/<id>/shares/<user id>/` | | `{status: 'success'}` (the owner, or that user themselves) |

`tracks` and `track_ids` take at most 5000 ids (`400` above that), and a
playlist upload at most 500 files.

`.m4b` audiobooks in `POST /api/playlists/upload/` (`player/m4b.py`, needs
ffprobe/ffmpeg on the server): each one is split at its chapter markers
into one `.m4a` track per chapter, stream-copied (no re-encode). Tracks are
named after the chapter (an untitled chapter is `Chapter <n>`; a file with
no chapter list becomes a single track named after the file), tagged with
the book's `artist` (or `album_artist`), and get the chapter's length as
`duration` and the piece's size as `file_size`. Titles and artist are
collapsed to one line. They can be mixed with ordinary audio files; upload
order is kept, chapters in place of their `.m4b`. The storage limit is
checked against the uploaded sizes. A file ffprobe can't read or ffmpeg
can't split (or a server without them) is a `400` whose `error` and
`errors.__all__[0]` start with the file name, and nothing is created.
A non-blank `artist` replaces every track's artist, the `.m4b` tag included.

Every upload (`POST /api/tracks/`, new audio in a track edit, and each track
of a playlist upload) is flagged `needs_transcode`; `run_transcode_worker`
then converts it to 48 kbps mono MP3 at 32 kHz (`player/transcode.py`),
oldest first, swapping in the new file and updating `file_size`,
`duration` and `updated_at`. An MP3 already at or under 48 kbps is kept
as is, and a file that fails to convert keeps playing in its original
format. Auto-transcription waits until a track is converted.

`GET /api/playlists/<id>/` without `search` is also what the player uses to
build its queue (`items` in order, with each podcast's or chapter's `position`).

### Books to read along in

An audiobook playlist can have one EPUB. Whoever can open the playlist can
read it; only the owner can change it.

| Method + path | Body | Response |
|---|---|---|
| `GET /api/playlists/<id>/ebook/` | | `{ebook: Ebook \| null}` |
| `POST /api/playlists/<id>/ebook/` | multipart `file` (`.epub`, at most 100 MB; replaces the one there is) | `201 {ebook: Ebook}` |
| `DELETE /api/playlists/<id>/ebook/` | | `{status: 'success'}` |
| `POST /api/playlists/<id>/ebook/transcribe/` | | `{ebook: Ebook}`; queues the tracks without a transcript, or whose transcription failed |
| `GET /api/ebooks/<ebook id>/content/` | | `EbookContent`: the pages, their styles and the table of contents (has an `ETag`) |
| `GET /api/playlists/<id>/ebook/sync/` | | `EbookSync`: when each track reads which sentences; `id` is null without a book |
| `GET /api/tracks/<id>/ebook/sync/` | | The same for a track played on its own, from the book of a playlist it is in |
| `GET /api/ebooks/<ebook id>/files/<n>/` | | A picture or font in the book |
| `GET /ebook/<ebook id>/download/` | | The EPUB as it was uploaded, for the owner only (a page of Django's, like the track download) |
| `GET /api/ebooks/<ebook id>/annotations/` | | `EbookNotes`: `{annotations: EbookAnnotation[], reading: EbookReading \| null}`, the asker's own, in the book's order |
| `PUT /api/ebooks/<ebook id>/annotations/<uuid>/` | an `EbookAnnotation` without its `id` | `{annotation: EbookAnnotation}` as stored; `400` for the 5001st in a book |
| `DELETE /api/ebooks/<ebook id>/annotations/<uuid>/` | | `{status: 'success'}`, also when there is none |
| `PUT /api/ebooks/<ebook id>/reading/` | `EbookReading` | `{reading: EbookReading}` as stored |

Uploading, creating and editing a playlist take the EPUB, too, as the optional
file `ebook`; editing also takes `remove_ebook=1`. The types are in
`frontend/src/api/types.ts`; these came with the e-reader:

```ts
interface EbookContent {
  // ... documents, styles, fonts, files
  title: string; author: string;
  contents: EbookChapter[];    // the book's own table of contents; [] without one
}
interface EbookChapter {
  title: string;               // at most 300 characters; at most 5000 lines
  level: number;               // 0 and up
  document: number;            // index in documents
  sentence: number;            // the first one there; after the last page's text, the number of sentences
}
type EbookPoint = [sentence: number, offset: number];
interface EbookAnnotation {
  id: string;                  // a UUID made by the client
  kind: 'highlight' | 'bookmark';
  start: EbookPoint; end: EbookPoint;   // the same for a bookmark
  color: 'yellow' | 'blue' | 'pink' | 'orange';
  note: string; text: string;  // at most 10000 characters each
  created_at_ms: number; updated_at_ms: number;
}
interface EbookReading { document: number; sentence: number; following: boolean; recorded_at_ms: number; }
```

- **Pages.** The book keeps its layout and fonts, but it is a stranger's file
  shown on this site's origin. So `player/epub.py` takes each page apart and
  writes it again with only tags and attributes known to be harmless, and
  `player/epub_css.py` does the same with the CSS: nothing in it can load a
  file or reach outside its box, and colors are left to the theme. Sentences
  are numbered through the whole book and wrapped in `<x-s data-s="n">`.
- **Links.** Only those to a page of the book are kept, and not as an address:
  `<a data-to="3#id">` leads to the element `id` in document 3 (`3#`, or an id
  that isn't there: to its start). With `data-note` it is a footnote's number.
  A place marked with `<a name="x">` gets `id="x"`.
- **Books stored by an older version** lack `contents` and links. The first
  time one is asked for (`readalong.current_content`), its file is read again.
  If that gives other sentences, the notes are moved and the tracks lined up
  anew. If the file can't be read any more, `contents` stays empty. The number
  at the end of the `ETag` goes up when what is made of a book changes.
- **Notes.** Highlights, notes, bookmarks and the place in the book belong to
  the reader, not to the playlist's owner: whoever can open the playlist can
  keep them, and nobody else sees them. Of two versions the one with the newest
  `updated_at_ms` (`recorded_at_ms`) counts, and a `PUT` answers with what is
  stored, which may be another device's. Times more than 10 s ahead of the
  server's clock are taken for that. Replacing the book with another file
  gives it a new id; notes go along to where their sentences are in it
  (compared by letters and digits, so other quotes or dashes don't matter), and
  those whose text is gone are dropped (`player/booknotes.py`). Removing the
  book removes them. A device that still has the old book gets a 404: it keeps
  what it couldn't send, and once it opens the new book looks for the text in
  it (`frontend/src/reader/carry.ts`).
- **Showing it.** `frontend/src/player/BookView.tsx` takes the place of the
  transcript for tracks that are lined up. Each page is drawn in a shadow root,
  so its styles don't touch the app. It is written in the app's font; only code
  keeps the book's. The e-reader has a font setting of its own, and starts with
  the book's. Those have to be added to the document (`@font-face` does nothing
  in a shadow root), under names of our own.
- **Lining up.** `player/align.py` looks for runs of three words that both the
  track's transcript and the book have, keeps the longest chain of them that
  goes forward in both, and times the words between by interpolating. Each
  track is searched for in the whole book, so tracks needn't be chapters. A
  track with under a quarter of its words in the book is `unmatched`.
- **When.** Uploading a book queues the missing transcripts. Reading
  `/ebook/` or `/ebook/sync/` lines up any track whose transcript is new or
  has changed (`player/readalong.py`) and stores the result, so there is no
  worker for it and nothing to trigger. One request does so for a few seconds;
  tracks that are left are `aligning`, and the client asks again.
- **Offline.** "Save for offline" puts the book in a cache of its own
  (`frontend/src/offline/book.ts`), which the service worker answers the
  player from. It is brought up to date when the playlist is opened, and
  removed with the last of its tracks. A copy without `contents` is fetched
  anew then. Notes aren't in that cache: the worker leaves them to the server.
- **Storage.** The file counts towards the owner's storage limit. It is stored
  under a random name in `media/ebooks/`, which nginx should refuse to serve
  directly, like `media/tracks/`.

### Playback and cross-device sync

| Method + path | Body | Response |
|---|---|---|
| `GET /api/playback/` | | `{state: PlaybackState \| null, server_time_ms}` |
| `POST /api/playback/` | `{track_id, position, playlist_id?, shuffle?, is_playing?, device_id?, device_name?, recorded_at? (ms), podcast_only?, mark_only?, seen_recorded_at_ms?}` | `{status, applied_state, applied_podcast, state, server_time_ms}` |
| `POST /api/update_playback_state/` | same, `application/json` only (`415` otherwise); `is_playing`, `device_id`, `device_name` and `seen_recorded_at_ms` are ignored | same (legacy alias for clients cached before the port) |

A `playlist_id` that was deleted, or is no longer shared with the user, is
recorded as no playlist (bookmarks do the same); an unreachable track is a
`404`.

The legacy alias stays CSRF-exempt for pages cached by the old service
worker, which may post without a valid token. Requiring a JSON body takes
the CSRF check's place: a cross-origin page can only send one after a CORS
preflight, which this server never grants. The old player sent neither
`is_playing` nor device fields, so the alias records a not-playing report
without a device and can never make another device hand off. Remove the
alias once the old service worker is gone.

Server rules (extending the old `update_playback_state`):

1. Newest-wins on `recorded_at` for `UserPlaybackState` and
   `PodcastProgress`; a `recorded_at` in the future is clamped to now;
   `UserTrackLastPlayed` only moves forward. `podcast_only` skips
   `UserPlaybackState`. `mark_only` (with `podcast_only`; "Mark as played")
   also leaves `UserTrackLastPlayed` alone. `PodcastProgress` covers
   podcasts and audiobooks; a finished track is stored at its duration.
2. Active-device guard: when the stored state says another device
   (`device_id` differs, both non-empty) `is_playing`, and its
   `recorded_at` is under 30 s old, an update with `is_playing: false` from
   this device does not replace `UserPlaybackState` (`applied_state:
   false`). A paused or idle device can't clobber the one that is playing;
   a device that starts playing (`is_playing: true`) always takes over.
   Heartbeats (the 5 s reports of a playing device) also send
   `seen_recorded_at_ms`: the `recorded_at_ms` of the state their preceding
   `GET` returned, `0` if none. Such a report is rejected (`applied_state:
   false`) when the stored row's `device_id` is a different non-empty id and
   its `recorded_at` (in whole ms) is later than `seen_recorded_at_ms`:
   another device took over after the heartbeat's read, and the heartbeat
   must not take the state back. User-initiated reports leave the field out
   and always take over.
3. Accessors (users a playlist is shared with) can report progress for that
   playlist's tracks, as before.
4. `position` must be a finite number; a negative one is stored as 0.
5. Access is checked again when state is read: `GET /api/playback/`,
   `GET /api/bookmarks/` and `POST /api/bookmarks/<id>/play/` show a track
   or playlist the user can no longer reach (removed as an accessor) as
   `null` (play: `404` for such a track).

Client rules (PlayerProvider):

- Each browser has a `device_id` (random, in `localStorage`) and an
  editable `device_name` (default from the user agent, e.g. "Chrome on
  Windows").
- Local-first: every second while playing, state is written to IndexedDB
  (`OfflineDB.putSync`), as before. The server gets a POST every 5 s while
  playing, and right away on play, pause, seek, track change, shuffle
  toggle, and `pagehide`. Unsynced IndexedDB records are replayed on load
  and on `online`, like the old `syncOfflinePlayback`, and also after the
  first request that succeeds following a failed report (the server came
  back while `navigator.onLine` never changed); while records stay queued,
  those replays are at least 30 s apart.
- `recorded_at` is sent on the server's clock: every `GET`/`POST` answer
  carries `server_time_ms`, and the player estimates its clock offset from
  the sample with the shortest round trip (resampled after 60 s, or when a
  new sample contradicts it). A device whose clock is minutes off then
  still resolves newest-wins correctly.
- Each heartbeat reports the state captured just before its `GET` and sends
  `seen_recorded_at_ms` (server rule 2). If the server rejects it, the
  device hands over at once, as it would on the next poll.
- Sync requests (`/api/playback/` reads, reports and replays) don't log the
  app out on a `401`, since that would stop the audio. Instead the player
  keeps playing and saving locally, shows "Your session has expired..."
  once, and stops its background heartbeats and polls until a sync request
  works again (focus, `online` and user actions still try) or the user
  changes. The next page request the user makes reports the expired session
  as usual.
- Podcast resume positions: this device's own captures override page data
  that may be older (an SPA page stays mounted for hours). The track's
  `position_recorded_at_ms` decides newest-wins against them; where a track
  object lacks it (offline downloads, restored local state), an unsynced
  capture wins, a synced one wins until another device reports a newer
  state, and after that the further of the two positions is used.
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

Another window of this browser is the same device, so nothing says it is
playing there; an idle window still adopts its newer state when it polls.

Player rules on this device (not synced):

- Speed (one for music, one for podcasts and audiobooks), volume and repeat
  are kept in `localStorage` (`ll-playback-prefs`).
- "Next in queue" is a list of its own, played before the playlist goes on.
  It lasts until the page is closed. The local capture remembers which track
  of the playlist to go on from (`waiting`).
- Repeat applies to songs only. "End of track" in the sleep timer pauses
  with the next track loaded.

### Home screen

`PUT /api/profile/home/` takes `{order: string[], hidden: string[]}` and
answers `{user}`; `user.home_sections` holds it (null until first changed). The
names are those of `frontend/src/lib/homeSections.ts`.

### Controlling other devices

| Method + path | Body | Response |
|---|---|---|
| `GET /api/devices/commands/` | `?device_id=&client=&name=&playing=&after=<command id>&hold=&known=<device ids>` | `{commands: DeviceCommand[], devices: DeviceEntry[], waited_ms}`; answered when there are some after that one, when the devices are not those in `known`, or after 3 seconds (`hold=0`: at once). A device silent for 8 seconds is gone |
| `POST /api/devices/<device_id>/leave/` | `{client}` | The tab is closing: the device is gone at once |
| `POST /api/devices/<device id>/commands/` | `{action, value?, track_id?, playlist_id?, shuffle?, play?, up_next_ids?}` | `{status: 'success'}`; `404` when that device isn't there |

Each open player keeps asking for its commands (`frontend/src/player/deviceLink.ts`),
which is also how it counts as there (`player/devices.py`). Of the tabs of one
browser, the playing one gets them. While the state shown is another device's
and that one is playing, or was paused from here and is still there, the controls
here send commands instead of playing here. A `play` that fails or isn't followed
by a report from that device is given up on, and the next one plays here. A
shown device that leaves the list is given up on too: this one takes over, paused. `load` hands over a track with its position,
playlist and hand-queued tracks: it is how playback moves between devices.

### Bookmarks

| Method + path | Body | Response |
|---|---|---|
| `GET /api/bookmarks/` | | `Bookmark[]` by name |
| `GET /api/bookmarks/grouped/` | | `GroupedBookmarks`: these and the ones made in books |
| `POST /api/bookmarks/` | `{name, track_id?, position?, playlist_id?, shuffle?}`; without `track_id` it uses the stored playback state | `201 {bookmark}`; `400` if there is nothing to bookmark |
| `DELETE /api/bookmarks/<id>/` | | `{status: 'success', message}` |
| `POST /api/bookmarks/<id>/play/` | `{device_id?, device_name?}` | `{state: PlaybackState}` (also stored as the playback state, on the caller's device, with `is_playing: false`) |

Playing a bookmark stores it as not playing: the caller autoplays it and
reports `is_playing` itself once audio actually starts. Recording it as
playing up front would make the device that is really playing hand off even
if the caller's `play()` is then refused (autoplay policy), leaving nothing
playing anywhere.

**Bookmarks in books.** One made in the player is a `Bookmark` (a time), one
made in the e-reader an `EbookAnnotation` (a place in the text), and each stays
that. Where a chapter is lined up, the one can be found in the other's terms,
so both are shown in both places. The Bookmarks window gets them from
`player/bookmarks.py`: one from a book is played from its sentence, or, while
the chapter isn't lined up, opened in the e-reader (`frontend/src/reader/openAt.ts`).
The book is then in the player, paused, and what another device plays doesn't
replace it until the player is closed or something is played here.
The e-reader makes marks of the player's (`frontend/src/reader/audioMarks.ts`)
for its notebook and ribbon; unlike its own these need the server.

## Themes and looks

The look (theme, accent, background, transparent panels, buttons, corners, font,
text size) belongs to the account:

- `lib/look.ts` holds it, saves changes with `PUT /api/profile/appearance/`
  and takes over what the server has when the session loads. `localStorage`
  (`ll-look`) keeps a copy, for the first paint and for changes made offline,
  which are sent when the connection returns.
- A new account is set to Light or Dark, whichever the device used at the
  time. Signed-out pages always follow the device.
- `theme` (`lib/theme.ts`) is a color theme from `themes.css`, or `system`.
  `index.html` sets it before the first paint, so it has its own copy of the
  background colors and the list of dark themes: keep them in step.
- Each other option is a data attribute on `<html>` whose tokens are in
  `look.css`, so components use tokens such as `--ll-panel`, `--ll-fill` and
  `--btn-bg` instead of looking at the options. An accent color is adjusted
  until text in it is readable on what is behind it (`lib/accent.ts`).
- The optional fonts (`lib/fonts.ts`) are declared from JavaScript. In a
  stylesheet, the service worker would download all of them on every
  install.

## Offline (PWA)

As in the template version, except for who sees the downloads:

- `OfflineDB` (IndexedDB `listenerlibrary-offline`, version 2: `tracks`,
  `audio`, `sync` stores) is ported as-is to `src/offline/db.ts`, so
  downloads saved by the old frontend still work. The database name,
  version, store names and the audio key format (`keyFor(stream_url)`: the
  stream URL's origin plus path) are a compatibility contract shared with
  `public/sw-offline-db.js` and the old `static/js/offline-db.js`: changing
  any of them orphans every saved download. (`ll-offline` is the name of
  the BroadcastChannel shared by open tabs, not the
  database.)
- The service worker serves `/track/<id>/stream/` from IndexedDB when the
  track is downloaded (with Range support), caches `/media/` images, and
  precaches the SPA shell (`/` plus the bundles it references). Navigation
  requests are network-first with the cached shell as fallback, so every
  SPA route opens offline. GET `/api/` responses are network-first with a
  cache fallback, so the last-seen library and playlists show offline
  (`/api/session/`, `/api/playback/`, `/api/friends/`, a playlist's shares
  and friends, shared sessions, auth and search requests are never cached).
- Network-first requests (navigations, cached API reads, unhashed static
  files) give the network 4 s; then the cached copy is served if there is
  one, and a late API answer still refreshes the cache. With nothing cached
  they keep waiting. The session probe gets 6 s in the worker and 8 s in
  `AuthContext` (for pages no worker controls), after which the app starts
  with the user it remembered, or at the login page if there was none. A
  failed probe is retried on `online`.
- Logging in always needs the server. Offline, the app trusts the user it
  remembered (`ll-user`), who logged in here before. Logging out works
  offline: the remembered user is dropped at once, and `ll-logout` makes the
  next probe that gets through end the server's session.
- A saved copy belongs to the browser, and its `users` lists the user ids
  known to have access to the track. Downloads, the "saved" marks and the
  worker (which reads the signed-in user from the `viewer` record in `sync`)
  use only copies with the signed-in user in that list; signed out, none.
  `checkAccess` in `store.ts` asks `POST /api/tracks/access/` on sign-in, on
  `online`, and on returning to the app; offline, the last answer holds. A
  copy is deleted when its last user loses access. Copies saved before
  `users` existed stay hidden until the server was asked. This hides copies,
  it does not encrypt them.
- Only the content-hashed files under `/static/assets/` are cache-first.
  `/static/admin/` is not intercepted; other `/static/` files and
  `/manifest.webmanifest` are network-first with the precached copy as the
  offline fallback.
- A download is saved only when the response is audio: a redirect, or an
  HTML, text, JSON or XML body (the login page after the session expired),
  fails the download. The worker also skips any such record saved before
  this check and goes to the network instead. Downloads are requested with
  `cache: 'reload'`, which makes the worker pass them to the server; that is
  how a track that got new audio replaces its saved copy.
- A `502`, `503` or `504` (nginx without the app behind it) counts as being
  offline wherever there is a cached copy.
- Django serves `/sw.js` with `Service-Worker-Allowed: /` and
  `Cache-Control: no-cache`, and stamps a version (hash of `index.html`) into
  it. Only a frontend deploy (new bundle hashes) changes that version and
  installs a new worker; a backend-only deploy keeps the old one, which is
  why only `/static/assets/` may be served cache-first.
