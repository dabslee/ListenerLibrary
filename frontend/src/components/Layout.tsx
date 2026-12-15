// Page chrome: navbar, offline/download banner, routed page, and the
// persistent player bar. The player bar is hidden on the full-screen player
// page, which has its own controls, and while logged out (the old login and
// register pages extended raw_base.html, which had no player bar), except
// for an offline guest, who can still play the tracks saved on the device.
// A page that crashes is caught here, so the player keeps going.

import { Outlet, useLocation } from 'react-router';
import { useAuth, useOfflineGuest } from '../auth/AuthContext';
import OfflineBanner from '../offline/OfflineBanner';
import PlayerBar from '../player/PlayerBar';
import { PageErrorBoundary } from './ErrorBoundary';
import Navbar from './Navbar';
import ScrollToTop from './ScrollToTop';

export default function Layout() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const offlineGuest = useOfflineGuest();
  const focus = pathname.startsWith('/play_focus');
  return (
    <div className={focus ? 'min-vh-100 d-flex flex-column' : 'body-padded'}>
      <ScrollToTop />
      <Navbar />
      <OfflineBanner />
      <main className={focus ? 'container-fluid d-flex flex-column flex-grow-1' : 'container mt-4 mb-5 pb-5'}>
        <PageErrorBoundary resetKey={pathname}>
          <Outlet />
        </PageErrorBoundary>
      </main>
      {!focus && (user || offlineGuest) && <PlayerBar />}
    </div>
  );
}
