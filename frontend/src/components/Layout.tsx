// Page chrome: navigation, offline/download notices, the routed page and the
// persistent player bar. The login and register pages show none of it. While
// the full-screen player covers it, all of it is out of reach (inert).
// A page that crashes is caught here, so the player keeps going.

import { useEffect } from 'react';
import { Outlet, useLocation } from 'react-router';
import { useAuth } from '../auth/AuthContext';
import OfflineBanner from '../offline/OfflineBanner';
import PlayerBar from '../player/PlayerBar';
import { usePlayer } from '../player/context';
import { useGuest, useSharedSessions } from '../sessions/context';
import { PageErrorBoundary } from './ErrorBoundary';
import AppBackground from './AppBackground';
import { Sidebar, TabBar, TopBar } from './shell/Sidebar';

export default function Layout({ covered = false }: { covered?: boolean }) {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const hasTrack = usePlayer().currentTrack !== null;
  // Also while nothing plays yet: the player says so (SessionStrip).
  const isGuest = useGuest() !== null;
  const isShared = useSharedSessions().hosting !== null || isGuest;

  const bare = /^\/(login|register)\/?$/.test(pathname);
  const nav = !!user && !bare;
  const player = nav && (hasTrack || isShared);
  const strip = player && isShared;

  // Toasts live outside the layout; keep them clear of its bars.
  useEffect(() => {
    const bars = covered ? 0 : (player ? 88 : 0) + (strip ? 40 : 0) + (nav ? 40 : 0);
    document.documentElement.style.setProperty('--ll-toast-bottom', `${16 + bars}px`);
  }, [player, strip, nav, covered]);

  return (
    <div className={['app', nav && 'has-sidebar', nav && 'has-tabs', player && 'has-player', strip && 'has-strip'].filter(Boolean).join(' ')} inert={covered}>
      <AppBackground />
      {nav && (
        <button type="button" className="skip-link btn btn-primary" onClick={() => document.querySelector('main')?.focus()}>
          Skip to content
        </button>
      )}
      {nav && <Sidebar />}
      {nav && <TopBar />}
      <OfflineBanner />
      <main className="app-main" tabIndex={-1}>
        <PageErrorBoundary resetKey={pathname}>
          <Outlet />
        </PageErrorBoundary>
      </main>
      {player && <PlayerBar />}
      {nav && <TabBar />}
    </div>
  );
}
