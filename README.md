# ListenerLibrary

<img src="https://img.shields.io/badge/Django-5.2.7-darkgreen?style=flat-square&logo=django&logoColor=white"> <img src="https://img.shields.io/badge/Python-3.12-blue?style=flat-square&logo=python&logoColor=white"> <img src="https://img.shields.io/badge/Bootstrap-5.3-purple?style=flat-square&logo=bootstrap&logoColor=white">

ListenerLibrary is a mobile-friendly, web-based music player application built with Django. It allows users to upload their music, create playlists, and listen to their tracks directly in the browser. The application features a clean, responsive interface and provides core music player functionalities like playback control, track seeking, and playlist management.

## Demo
You can find a demo instance of the website at [https://listen.brandonssandbox.com/](https://listen.brandonssandbox.com/), where you can log in with the test credentials:
- Username: `testuser`
- Password: `Audibl3Books`

## Key Features

*   **Music Upload:** Upload audio files (eg. MP3, WAV). The application automatically extracts metadata like title, artist, and duration.
*   **Playlist Management:** Create, rename, and delete playlists. Upload a batch of files as a new playlist, or an `.m4b` audiobook to get one track per chapter. Add or remove tracks from any playlist. Easily reorder tracks within a playlist using a drag-and-drop interface.
*   **Audio Playback:** A persistent audio player that allows for continuous playback while navigating the site. Able to differentiate tracks between "Podcast" type and "Song" type, with the player keeping track of where you left off for the former.
*   **Offline Listening (PWA):** Save individual tracks (track menu → "Save for offline") or a whole playlist (playlist page → "Save for offline") to your device, with live download progress shown on track icons and on the Downloads page. ListenerLibrary is a Progressive Web App with a service worker, so saved tracks — and the app itself — remain playable with no internet connection. Manage or remove saved tracks on the **Downloads** page (under your account menu). Listening progress made while offline is stored on-device and synced back automatically when connectivity returns, with conflicts resolved newest-wins against progress from other devices. Works on mobile Safari (iOS) and other modern browsers; add the site to your home screen for a full-screen, app-like experience.

## Screenshots
Tracks List:
![tracks_list](screenshots/tracks_list.png)

Playlist view:
![playlist_detail](screenshots/playlist_detail.png)

Focused view:
![focused](screenshots/focused.png)
