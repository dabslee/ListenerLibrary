# ListenerLibrary

<img src="https://img.shields.io/badge/Django-5.2.7-darkgreen?style=flat-square&logo=django&logoColor=white"> <img src="https://img.shields.io/badge/Python-3.12-blue?style=flat-square&logo=python&logoColor=white"> <img src="https://img.shields.io/badge/React-19-61DAFB?style=flat-square&logo=react&logoColor=black"> <img src="https://img.shields.io/badge/Vite-8-646CFF?style=flat-square&logo=vite&logoColor=white"> <img src="https://img.shields.io/badge/TypeScript-7-3178C6?style=flat-square&logo=typescript&logoColor=white"> <img src="https://img.shields.io/badge/Bootstrap-5.3-purple?style=flat-square&logo=bootstrap&logoColor=white">

ListenerLibrary is a mobile-friendly, web-based player for music, podcasts and audiobooks. Users upload their audio, organize it into playlists and listen in the browser. The backend is a Django JSON API; the interface is a React single-page app, so the audio player keeps playing while you move between pages.

## Demo
You can find a demo instance of the website at [https://listen.brandonssandbox.com/](https://listen.brandonssandbox.com/), where you can log in with the test credentials:
- Username: `testuser`
- Password: `Audibl3Books`

## Key Features

*   **Home:** In Settings, pick which sections show and in which order. Continue listening picks up podcast episodes and audiobooks where you left off, with the time left (for a book, the segment and what is left of the whole book). Below it are your recent playlists, audiobooks, new episodes and songs.
*   **Made for each kind of audio:** Tracks are songs, podcasts or audiobooks. Music gets shuffle and repeat; podcasts and audiobooks get 15-second skips, a Resume button, progress on every episode or segment (as the tracks of an audiobook are called), "Mark as played", a segment list and their own playback speed. A playlist's menu can switch all its tracks to another type.
*   **Search:** One search over playlists, tracks and what is said in them: in the words of the EPUB where an audiobook has one, else of the transcript.
*   **Audio Upload:** Upload audio files (eg. MP3, WAV) one at a time or a whole folder as a playlist, optionally adding a single upload straight into any of your playlists. The duration is read from the file automatically. Every upload is converted in the background to 48 kbps mono MP3, the library's standard format (the original plays until the conversion finishes; files already at or under 48 kbps MP3 are kept as they are).
*   **Playlist Management:** Create, rename and delete playlists. Upload a batch of files as a new playlist, optionally with one artist for every track, or an `.m4b` audiobook to get one track per chapter (named after the chapter and tagged with the book's artist). Attaching an `.m4b` fills in the playlist name, artist, playlist image and default track icon from the book's tags and cover art. Add or remove tracks and reorder them with drag and drop. Shared playlists show a "Shared" badge.
*   **Friends:** Add friends by username on the Friends page, and see what they are listening to right now. Share a playlist from its menu ("Share"): find friends by name, pick them, and see who has access. They can play it, but not change it, and can remove it from their playlists again. On the page of a shared audiobook, friends' pictures on your progress bar show how far they are, whether they are playing it or not; point at one for the details and whether they are ahead of you or behind, and jump to where they are. Friends in the same segment are also on the full-screen player's bar. "Show friends' positions" in the playlist's sharing menu hides them for you. Removing a friend unshares the playlists you shared with each other. Two switches in Settings hide what you are listening to and where you are in shared audiobooks. (An admin can also share a playlist with anyone in the Django admin.)
*   **Shared sessions:** Listen together. Start a session on the Friends page, invite friends to it, and whoever joins hears what you play as you play it, with only the volume and the view theirs to control, unless you let them control playback, too. They can leave and rejoin for as long as it is open. It ends when you end it or close the app. Guests need no access of their own to what you play, and their own place in their audio stays as it was.
*   **Filtering and sorting:** Tracks and playlists filter by music, podcasts or audiobooks. Tracks sort by name, last played or last modified (most recently uploaded or edited first); playlists sort by last played, name or last modified, as covers or as a list.
*   **Audio Playback:** A persistent audio player that keeps playing while you navigate the site, with a full-screen view, a queue ("Play next", "Add to queue"), a sleep timer (minutes, or the end of the track or segment), bookmarks, playback speed, volume and media-key / lock-screen controls. After you drag the seek bar or jump to another line or segment, a button takes you back to where you were; it goes away by itself after 15 seconds.
*   **Transcripts:** Upload an `.srt` file or request automatic transcription (Whisper, run by a background worker). The full-screen player shows the transcript in sync with the audio, also while you drag the seek bar, and transcript text is searchable from the library and playlist pages: picking a result plays the track from that moment.
*   **Read along:** Add an audiobook's `.epub` when you upload, create or edit its playlist (or from the playlist menu), and the full-screen player shows the book where the transcript was: its own layout, styling and pictures in the app's font, with the sentence being read highlighted and kept in view. Tapping a sentence plays from there. The book is lined up with the audio through the transcripts, so segments without one are queued for transcription first, and each follows along as soon as its transcript is done. The owner can download the EPUB again from the playlist menu.
*   **E-reader:** The book button in the full-screen player turns it into an e-reader for the whole book, with the audio controls at hand. Pages turn along with the narration, one bar scrubs text and audio through the whole book, and any page or sentence can be played from. Read page by page or scrolling, with your choice of font, text size, line and paragraph spacing, margins, columns and page color. It has a table of contents, search, footnotes, page numbers, time left and word lookup (Wiktionary and Wikipedia). Highlights in four colors, notes, bookmarks and your place in the book are saved to your account and work offline; notes can be saved as a Markdown file. Bookmarks made in the player and in the e-reader show up in both: the Bookmarks window lists them by book, and plays them or opens their page.
*   **Cross-device sync:** Each browser is a named device (set the name in Settings). The current track, position, playlist queue and shuffle are synced through the server every few seconds. Open the app on another device and it picks up where you were; while another device is playing, the player bar shows "Playing on &lt;device&gt;" and the controls here (play, pause, seek, skip, speed, the queue, picking another track) work that device, and so does "play" after pausing it from here. Otherwise a paused device leaves the controls to the one in your hand. While another device has the player open, a "Devices" button lists them all: pick one to move playback there, or to this one. A browser that hasn't been used since it was opened may refuse to start by itself; press play on it. Conflicts resolve newest-wins, and a paused device can never overwrite the one that is playing.
*   **Offline Listening (PWA):** Save individual tracks (track menu → "Save for offline") or a whole playlist with its book (playlist page → "Save for offline") to your device, with live download progress shown on track icons and on the Downloads page. ListenerLibrary is a Progressive Web App with a service worker, so saved tracks — and the app itself — remain playable with no internet connection. Manage or remove saved tracks on the **Downloads** page. Listening progress made while offline is stored on-device and synced back automatically when connectivity returns, with conflicts resolved newest-wins against progress from other devices. Works on mobile Safari (iOS) and other modern browsers; add the site to your home screen for a full-screen, app-like experience.
*   **Appearance:** Six color themes (or follow the system) with any accent color, backgrounds from plain to your own picture or the cover that is playing, transparent panels, five button styles, corner shapes, seven fonts and four text sizes. The choice is saved to the account, so it is the same on every device; a new account starts light or dark like the device it was made on.
*   **Profile pictures:** Pick a picture and crop and zoom it. Without one, it is your initial on a color you were given when the account was made. Shown in the menu, and to your friends, people you send a friend request and people you share a playlist with.

## Architecture

```
frontend/                 React + TypeScript SPA (Vite)
  src/api/                fetch client (CSRF), DTO types, one helper per endpoint
  src/player/             audio engine, queue, cross-device sync, player UI
  src/offline/            IndexedDB downloads, offline hooks, service worker registration
  src/sessions/           shared sessions: the host's reports and the guest's player
  src/pages/, components/ one component per route, shared UI
  public/sw.js            service worker (served by Django at /sw.js)
player/api.py             JSON API views (session auth, CSRF)
player/serializers.py     model -> JSON helpers
player/shared_sessions.py shared sessions: who is in one, and what they may hear
player/epub.py            reads an EPUB into harmless HTML, cut into sentences
player/epub_css.py        makes a book's CSS safe to use on this site
player/align.py           finds when each sentence is read, from a transcript
player/readalong.py       keeps a playlist's book lined up with its tracks
player/booknotes.py       moves readers' notes along when a book is replaced
player/spa.py             serves the SPA's index.html, sw.js and the PWA manifest
player/views.py           audio streaming/download, transcript and EPUB export
player/management/        fix_track_durations, run_transcode_worker, run_transcription_worker
```

Django keeps the models, session login, file streaming, the admin, the background workers and the password-change page. Every other page is a React route: Django returns the built `index.html` for any path it does not own. The full API contract (endpoints, response shapes, sync rules) is in [docs/react-port.md](docs/react-port.md).

## Development

Requirements: Python 3.12+, Node.js 22+, and ffmpeg (for the workers and for splitting `.m4b` uploads). Uploads are converted by `python manage.py run_transcode_worker`; without it running they stay in their original format.

```sh
# Backend (http://127.0.0.1:8000), using a local SQLite database
pip install -r requirements.txt
USE_SQLITE=1 python manage.py migrate
USE_SQLITE=1 python manage.py runserver

# Frontend (http://localhost:5173), in a second terminal
cd frontend
npm ci
npm run dev
```

Open http://localhost:5173. Vite proxies `/api`, `/track`, `/ebook`, `/media`, `/static`, `/accounts`, `/admin`, `/sw.js` and `/manifest.webmanifest` to Django on :8000. `listener_library/secrets.py` (not in git) holds the secret key, `DEBUG` and the database settings.

The service worker is not registered on the Vite dev server unless you set `localStorage['ll-sw-dev'] = '1'` in the browser (and have run `npm run build` once, so `/static/sw-offline-db.js` exists).

## Build and deploy

```sh
cd frontend && npm run build    # type-checks, then writes frontend/dist/ (no source maps; BUILD_SOURCEMAP=1 adds them)
python manage.py collectstatic  # copies the hashed bundles to staticfiles/
```

With `frontend/dist` present, Django serves the app at `/` (without a build it returns a 503 page explaining how to build). The Docker image does both steps: a `node:22-slim` stage builds the frontend, and the container runs `collectstatic` before starting gunicorn. `docker-compose.yml` runs the web server and the three workers (durations, audio conversion, transcription).

The container does **not** run migrations. Run them explicitly after building and before starting the new containers; code that expects new columns (for example migration 0020's playback device fields) otherwise fails with 500s:

```sh
docker compose build
docker compose run --rm --no-deps web python manage.py migrate --noinput
docker compose up -d
```

In production, host nginx serves `/static/` from `staticfiles/` and, after Django has checked access, the track audio through an `internal` location that maps the `/protected-media/` prefix (`MEDIA_ACCEL_REDIRECT_PREFIX`) to `media/` (X-Accel-Redirect). nginx only carries a few upstream headers (such as `Content-Type`) through X-Accel-Redirect, so that location should add the headers Django sets on streamed audio itself:

```nginx
add_header X-Content-Type-Options nosniff always;
add_header Content-Security-Policy sandbox always;
```

Everything else in `media/` nginx can serve itself, except the books people read along in, which Django sends after checking access:

```nginx
location ^~ /media/ebooks/ { return 404; }
```

A playlist upload is answered only once its files are saved and any `.m4b` is split into chapters, which can take longer than the 60 seconds nginx waits by default (the browser then gets a 504 although the playlist is created). `proxy_params` on the server already sets `proxy_read_timeout`, which nginx refuses to see twice, so this location sets its headers itself:

```nginx
location = /api/playlists/upload/ {
    proxy_pass http://127.0.0.1:5000;
    proxy_http_version 1.1;
    proxy_set_header Host              $host;
    proxy_set_header X-Real-IP         $remote_addr;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_request_buffering off;
    proxy_read_timeout 30m;
}
```

With `DEBUG` off, the session and CSRF cookies are `Secure` and the CSRF cookie is named `__Host-csrftoken` (so a sibling subdomain can't plant one; `csrftoken` with `DEBUG` on). The first deploy with that name changes the CSRF cookie once: tabs left open from before it get a CSRF error on their next change until they are reloaded. HSTS is sent on requests Django sees as https, i.e. when nginx sets `X-Forwarded-Proto: https` (30 days, no `includeSubDomains`; override with `SECURE_HSTS_SECONDS`), and only `https://listen.brandonssandbox.com` is a trusted CSRF origin (override with a comma-separated `CSRF_TRUSTED_ORIGINS` environment variable).

## Tests

```sh
# Backend: API, auth/CSRF, sync rules, streaming, SPA serving
USE_SQLITE=1 python manage.py test player.tests

# Frontend: type check, unit/component tests (Vitest + jsdom), production build
cd frontend
npx tsc --noEmit -p tsconfig.json
npx vitest run
npm run build
```

## Screenshots
Home:
![home](screenshots/home.png)

A playlist:
![playlist_detail](screenshots/playlist_detail.png)

Full-screen player with an audiobook:
![focused](screenshots/focused.png)

On a phone:

<img src="screenshots/phone_home.png" width="260" alt="Home on a phone"> <img src="screenshots/phone_player.png" width="260" alt="The player on a phone">
