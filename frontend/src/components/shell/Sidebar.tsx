// Navigation: a sidebar on wide screens, a tab bar at the bottom (within
// reach of the thumb) plus a slim top bar everywhere else.

import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router';
import { listPlaylistsPage } from '../../api/endpoints';
import type { PlaylistSummary } from '../../api/types';
import { useAuth } from '../../auth/AuthContext';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { usePlayer } from '../../player/context';
import { useAppModals } from '../AppModals';
import CoverArt from '../CoverArt';
import AccountMenu from './AccountMenu';
import Brand from './Brand';
import SidebarResizer from './SidebarResizer';
import SleepChip from './SleepChip';
import { DOWNLOADS, HOME, PLAYLISTS, SEARCH, TRACKS, TRANSCRIPTS, type NavItem } from './nav';

/** Uploading and editing a track belong to Tracks, whatever their addresses. */
const navClass =
  (base: string, item: NavItem, pathname: string) =>
  ({ isActive }: { isActive: boolean }) =>
    `${base}${isActive || (item === TRACKS && /^\/(upload|track)\//.test(pathname)) ? ' active' : ''}`;

function SideLink({ item }: { item: NavItem }) {
  const { pathname } = useLocation();
  return (
    <NavLink to={item.to} end={item.end} className={navClass('side-link', item, pathname)}>
      <i className={`fas ${item.icon}`} aria-hidden="true"></i>
      {item.label}
    </NavLink>
  );
}

/** The playlists played last, for quick access. */
function RecentPlaylists() {
  const { user } = useAuth();
  const { playlist } = usePlayer();
  const { pathname } = useLocation();
  const [recent, setRecent] = useState<PlaylistSummary[]>([]);
  // Refreshed when another playlist starts, and on the pages that change them.
  const loaded = useRef(false);
  const editing = /^\/playlists\/$|^\/upload/.test(pathname);
  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    // A moment later, once the player has reported the new playlist.
    const timer = setTimeout(
      () => {
        listPlaylistsPage({ sort: 'last_played', per_page: 12 }, { signal: controller.signal })
          .then((res) => {
            loaded.current = true;
            setRecent(res.results);
          })
          .catch(() => {});
      },
      loaded.current ? 1500 : 0,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [user, playlist?.id, editing]);

  if (!recent.length) return null;
  return (
    <nav className="side-nav" aria-label="Recent playlists">
      <div className="side-heading">
        Recent
        <Link to="/playlists/create/" className="icon-btn icon-btn-sm" title="New playlist" aria-label="New playlist">
          <i className="fas fa-plus" aria-hidden="true"></i>
        </Link>
      </div>
      {recent.map((p) => (
        <NavLink key={p.id} to={`/playlists/${p.id}/`} className="side-link side-playlist">
          <CoverArt src={p.image_url} kind={p.kind} size={32} />
          <span className="text-truncate">{p.name}</span>
        </NavLink>
      ))}
    </nav>
  );
}

export function Sidebar() {
  const { user } = useAuth();
  const { openBookmarks } = useAppModals();
  const wide = useMediaQuery('(min-width: 992px)');
  if (!wide) return null;
  return (
    <div className="sidebar">
      <Brand />
      <nav className="side-nav" aria-label="Main">
        {user && [HOME, SEARCH, PLAYLISTS, TRACKS].map((item) => <SideLink key={item.to} item={item} />)}
        <SideLink item={DOWNLOADS} />
        {user && (
          <>
            <SideLink item={TRANSCRIPTS} />
            <button type="button" className="side-link" onClick={openBookmarks}>
              <i className="fas fa-bookmark" aria-hidden="true"></i>
              Bookmarks
            </button>
          </>
        )}
      </nav>
      <div className="side-scroll">{user && <RecentPlaylists />}</div>
      <SleepChip />
      {user ? (
        <AccountMenu />
      ) : (
        <NavLink to="/login/" className="side-link">
          <i className="fas fa-right-to-bracket" aria-hidden="true"></i>
          Log in
        </NavLink>
      )}
      <SidebarResizer />
    </div>
  );
}

export function TopBar() {
  const { user } = useAuth();
  return (
    <header className="topbar">
      <Brand />
      <span className="flex-grow-1"></span>
      <SleepChip />
      {user ? (
        <AccountMenu compact />
      ) : (
        <Link to="/login/" className="btn btn-sm btn-secondary">
          Log in
        </Link>
      )}
    </header>
  );
}

export function TabBar() {
  const { pathname } = useLocation();
  return (
    <nav className="tabbar" aria-label="Main">
      {[HOME, SEARCH, PLAYLISTS, TRACKS, DOWNLOADS].map((item) => (
        <NavLink key={item.to} to={item.to} end={item.end} className={navClass('tab', item, pathname)}>
          <i className={`fas ${item.icon}`} aria-hidden="true"></i>
          {item.label}
        </NavLink>
      ))}
    </nav>
  );
}
