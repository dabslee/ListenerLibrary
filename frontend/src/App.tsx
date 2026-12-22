import { Navigate, Route, Routes, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { useAuth, useOfflineGuest } from './auth/AuthContext';
import Layout from './components/Layout';
import AppearancePage from './pages/AppearancePage';
import DownloadsPage from './pages/DownloadsPage';
import EditTrackPage from './pages/EditTrackPage';
import FocusPlayerPage from './pages/FocusPlayerPage';
import HomePage from './pages/HomePage';
import LoginPage from './pages/LoginPage';
import NotFoundPage from './pages/NotFoundPage';
import PlaylistDetailPage from './pages/PlaylistDetailPage';
import PlaylistFormPage from './pages/PlaylistFormPage';
import PlaylistsPage from './pages/PlaylistsPage';
import ProfilePage from './pages/ProfilePage';
import RegisterPage from './pages/RegisterPage';
import SearchPage from './pages/SearchPage';
import TracksPage from './pages/TracksPage';
import TranscriptsPage from './pages/TranscriptsPage';
import UploadPlaylistPage from './pages/UploadPlaylistPage';
import UploadTrackPage from './pages/UploadTrackPage';

/**
 * Logged-in routes. Offline launches keep the cached user (see AuthContext).
 * With no user while offline, logging in is impossible, so pages go to the
 * on-device Downloads instead of /login/; `offlineOk` pages (Downloads)
 * render for that offline guest.
 */
function RequireAuth({ children, offlineOk = false }: { children: ReactNode; offlineOk?: boolean }) {
  const { user, ended } = useAuth();
  const offlineGuest = useOfflineGuest();
  const location = useLocation();
  if (user === undefined) return null; // first session probe in flight
  if (!user) {
    if (offlineGuest) return offlineOk ? <>{children}</> : <Navigate to="/downloads/" replace />;
    // Whoever logs in after a logout starts on their own home page.
    if (ended === 'logout') return <Navigate to="/login/" replace />;
    return <Navigate to={`/login/?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  }
  return <>{children}</>;
}

/** The track list used to live at "/": its bookmarked filters still lead there. */
function Home() {
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const filtered = ['search', 'artist', 'playlist', 'sort', 'page'].some((name) => params.has(name));
  return filtered ? <Navigate to={`/tracks/${search}`} replace /> : <HomePage />;
}

const authed = (el: ReactNode) => <RequireAuth>{el}</RequireAuth>;

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={authed(<Home />)} />
        <Route path="/search/" element={authed(<SearchPage />)} />
        <Route path="/tracks/" element={authed(<TracksPage />)} />
        <Route path="/play_focus/" element={authed(<FocusPlayerPage />)} />
        <Route path="/upload/" element={authed(<UploadTrackPage />)} />
        <Route path="/track/:id/edit/" element={authed(<EditTrackPage />)} />
        <Route path="/transcripts/" element={authed(<TranscriptsPage />)} />
        <Route path="/playlists/" element={authed(<PlaylistsPage />)} />
        <Route path="/playlists/create/" element={authed(<PlaylistFormPage mode="create" />)} />
        <Route path="/playlists/upload/" element={authed(<UploadPlaylistPage />)} />
        <Route path="/playlists/:id/" element={authed(<PlaylistDetailPage />)} />
        <Route path="/playlists/:id/edit/" element={authed(<PlaylistFormPage mode="edit" />)} />
        <Route
          path="/downloads/"
          element={
            <RequireAuth offlineOk>
              <DownloadsPage />
            </RequireAuth>
          }
        />
        <Route path="/appearance/" element={authed(<AppearancePage />)} />
        <Route path="/profile/" element={authed(<ProfilePage />)} />
        <Route path="/login/" element={<LoginPage />} />
        <Route path="/register/" element={<RegisterPage />} />
        <Route path="/accounts/login/" element={<Navigate to="/login/" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
