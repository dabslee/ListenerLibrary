// Page chrome: navbar, offline/download banner, routed page, and the
// persistent player bar. The player bar is hidden on the full-screen player
// page, which has its own controls, and while logged out (the old login and
// register pages extended raw_base.html, which had no player bar).

import { Outlet, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import OfflineBanner from '../offline/OfflineBanner';
import PlayerBar from '../player/PlayerBar';
import Navbar from './Navbar';

export default function Layout() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const focus = pathname.startsWith('/play_focus');
  return (
    <div className={focus ? 'min-vh-100 d-flex flex-column' : 'body-padded'}>
      <Navbar />
      <OfflineBanner />
      <main className={focus ? 'container-fluid d-flex flex-column flex-grow-1' : 'container mt-4 mb-5 pb-5'}>
        <Outlet />
      </main>
      {!focus && user && <PlayerBar />}
    </div>
  );
}
