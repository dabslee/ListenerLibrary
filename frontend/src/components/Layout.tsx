// Page chrome: navigation, offline/download notices, the routed page and the
// persistent player bar. The full-screen player page shows none of it (it has
// its own controls), and neither do the login and register pages. An offline
// guest can still play the tracks saved on the device.
// A page that crashes is caught here, so the player keeps going.

import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router';
import { useAuth, useOfflineGuest } from '../auth/AuthContext';
import OfflineBanner from '../offline/OfflineBanner';
import PlayerBar from '../player/PlayerBar';
import { usePlayer } from '../player/context';
import { PageErrorBoundary } from './ErrorBoundary';
import AppBackground from './AppBackground';
import PageAnnouncer from './PageAnnouncer';
import ScrollToTop from './ScrollToTop';
import { Sidebar, TabBar, TopBar } from './shell/Sidebar';

export default function Layout() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const offlineGuest = useOfflineGuest();
  const hasTrack = usePlayer().currentTrack !== null;

  const focus = pathname.startsWith('/play_focus');
  const bare = /^\/(login|register)\/?$/.test(pathname);
  const signedIn = !!(user || offlineGuest);
  const nav = signedIn && !focus && !bare;
  const tabs = nav && !!user;
  const player = nav && hasTrack;

  // Toasts live outside the layout; keep them clear of its bars.
  useEffect(() => {
    document.documentElement.style.setProperty('--ll-toast-bottom', `${16 + (player ? 88 : 0) + (tabs ? 40 : 0)}px`);
  }, [player, tabs]);

  const page = (
    <PageErrorBoundary resetKey={pathname}>
      <Outlet />
    </PageErrorBoundary>
  );

  return (
    <div className={['app', nav && 'has-sidebar', tabs && 'has-tabs', player && 'has-player'].filter(Boolean).join(' ')}>
      <AppBackground />
      <ScrollToTop />
      <PageAnnouncer />
      {nav && (
        <button type="button" className="skip-link btn btn-primary" onClick={() => document.querySelector('main')?.focus()}>
          Skip to the page
        </button>
      )}
      {nav && <Sidebar />}
      {nav && <TopBar />}
      <OfflineBanner />
      {focus ? page : <main className="app-main" tabIndex={-1}>{page}</main>}
      {player && <PlayerBar />}
      {tabs && <TabBar />}
    </div>
  );
}
