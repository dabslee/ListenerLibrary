import { Navigate, Route, Routes, useLocation } from 'react-router';
import type { ReactNode } from 'react';
import { useAuth } from './auth/AuthContext';
import Layout from './components/Layout';
import DownloadsPage from './pages/DownloadsPage';
import EditTrackPage from './pages/EditTrackPage';
import FocusPlayerPage from './pages/FocusPlayerPage';
import LoginPage from './pages/LoginPage';
import NotFoundPage from './pages/NotFoundPage';
import PlaylistDetailPage from './pages/PlaylistDetailPage';
import PlaylistFormPage from './pages/PlaylistFormPage';
import PlaylistsPage from './pages/PlaylistsPage';
import ProfilePage from './pages/ProfilePage';
import RegisterPage from './pages/RegisterPage';
import TracksPage from './pages/TracksPage';
import TranscriptsPage from './pages/TranscriptsPage';
import UploadPlaylistPage from './pages/UploadPlaylistPage';
import UploadTrackPage from './pages/UploadTrackPage';

/** Logged-in routes. Offline launches keep the cached user (see AuthContext). */
function RequireAuth({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const location = useLocation();
  if (user === undefined) return null; // first session probe in flight
  if (!user) return <Navigate to={`/login/?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <>{children}</>;
}

const authed = (el: ReactNode) => <RequireAuth>{el}</RequireAuth>;

export default function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route path="/" element={authed(<TracksPage />)} />
        <Route path="/play_focus/" element={authed(<FocusPlayerPage />)} />
        <Route path="/upload/" element={authed(<UploadTrackPage />)} />
        <Route path="/track/:id/edit/" element={authed(<EditTrackPage />)} />
        <Route path="/transcripts/" element={authed(<TranscriptsPage />)} />
        <Route path="/playlists/" element={authed(<PlaylistsPage />)} />
        <Route path="/playlists/create/" element={authed(<PlaylistFormPage mode="create" />)} />
        <Route path="/playlists/upload/" element={authed(<UploadPlaylistPage />)} />
        <Route path="/playlists/:id/" element={authed(<PlaylistDetailPage />)} />
        <Route path="/playlists/:id/edit/" element={authed(<PlaylistFormPage mode="edit" />)} />
        <Route path="/downloads/" element={authed(<DownloadsPage />)} />
        <Route path="/profile/" element={authed(<ProfilePage />)} />
        <Route path="/login/" element={<LoginPage />} />
        <Route path="/register/" element={<RegisterPage />} />
        <Route path="/accounts/login/" element={<Navigate to="/login/" replace />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
