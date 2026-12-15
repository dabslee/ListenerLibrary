// Page chrome: navbar, routed page, and the persistent player bar. The player
// bar is hidden on the full-screen player page, which has its own controls.

import { Outlet, useLocation } from 'react-router';
import PlayerBar from '../player/PlayerBar';
import Navbar from './Navbar';

export default function Layout() {
  const { pathname } = useLocation();
  const focus = pathname.startsWith('/play_focus');
  return (
    <div className={focus ? 'min-vh-100 d-flex flex-column' : 'body-padded'}>
      <Navbar />
      <main className={focus ? 'container-fluid d-flex flex-column flex-grow-1' : 'container mt-4 mb-5 pb-5'}>
        <Outlet />
      </main>
      {!focus && <PlayerBar />}
    </div>
  );
}
