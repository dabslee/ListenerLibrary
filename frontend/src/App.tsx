import { Navigate, Route, Routes, useLocation, type Location } from 'react-router';
import type { ReactNode } from 'react';
import { useAuth } from './auth/AuthContext';
import Layout from './components/Layout';
import PageAnnouncer from './components/PageAnnouncer';
import ScrollToTop from './components/ScrollToTop';
import { PageCoverContext, pageUnder } from './lib/pageCover';
import AppearancePage from './pages/AppearancePage';
import DownloadsPage from './pages/DownloadsPage';
import EditTrackPage from './pages/EditTrackPage';
import FocusPlayerPage from './pages/FocusPlayerPage';
import FriendsPage from './pages/FriendsPage';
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
import InvitationBanner from './sessions/InvitationBanner';

/** Logged-in routes. Offline launches keep the cached user (see AuthContext). */
function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ended } = useAuth();
  const location = useLocation();
  if (user === undefined) return null; // first session probe in flight
  if (!user) {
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

function Pages({ page, covered }: { page: Location; covered: boolean }) {
  return (
    <Routes location={page}>
      <Route element={<Layout covered={covered} />}>
        <Route path="/" element={authed(<Home />)} />
        <Route path="/search/" element={authed(<SearchPage />)} />
        <Route path="/tracks/" element={authed(<TracksPage />)} />
        <Route path="/upload/" element={authed(<UploadTrackPage />)} />
        <Route path="/track/:id/edit/" element={authed(<EditTrackPage />)} />
        <Route path="/transcripts/" element={authed(<TranscriptsPage />)} />
        <Route path="/playlists/" element={authed(<PlaylistsPage />)} />
        <Route path="/playlists/create/" element={authed(<PlaylistFormPage mode="create" />)} />
        <Route path="/playlists/upload/" element={authed(<UploadPlaylistPage />)} />
        <Route path="/playlists/:id/" element={authed(<PlaylistDetailPage />)} />
        <Route path="/playlists/:id/edit/" element={authed(<PlaylistFormPage mode="edit" />)} />
        <Route path="/friends/" element={authed(<FriendsPage />)} />
        <Route path="/downloads/" element={authed(<DownloadsPage />)} />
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

export default function App() {
  const { user } = useAuth();
  const { page, covered } = pageUnder(useLocation());
  return (
    <PageCoverContext value={covered}>
      <ScrollToTop page={page} />
      <PageAnnouncer />
      {/* First, so that it is what `main` finds while it is open. */}
      {covered && authed(<FocusPlayerPage />)}
      {/* Nobody signed in: only the player's own way to the login. */}
      {(user || !covered) && <Pages page={page} covered={covered} />}
      {user && <InvitationBanner />}
    </PageCoverContext>
  );
}
