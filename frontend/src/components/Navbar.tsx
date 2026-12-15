// Top navbar (port of raw_base.html's navbar): brand, page links, the user
// menu (theme, sleep timer, bookmarks, transcription, downloads, password
// reset, logout) and the centered sleep-timer countdown badge.

import { useState, type KeyboardEvent } from 'react';
import { Badge, Nav, Navbar as BsNavbar, NavDropdown } from 'react-bootstrap';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { useAuth, useOfflineGuest } from '../auth/AuthContext';
import { parseTheme, THEMES, useTheme } from '../lib/theme';
import { useSleepTimerControls } from '../player/context';
import { useAppModals } from './AppModals';
import { useToast } from './Toasts';

/** Sleep timer countdown as m:ss (minutes are not rolled into hours, as before). */
function formatCountdown(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds < 10 ? '0' : ''}${seconds}`;
}

export default function Navbar() {
  const { user, logout } = useAuth();
  const offlineGuest = useOfflineGuest();
  const toast = useToast();
  // The countdown ticks every second: read it from the sleep-timer context so
  // only the navbar re-renders, not every usePlayer() consumer.
  const { state: sleepTimer } = useSleepTimerControls();
  const { openSleepTimer, openBookmarks } = useAppModals();
  const [theme, setTheme] = useTheme();
  const location = useLocation();
  const navigate = useNavigate();

  // The mobile collapse is open only for the navigation it was opened on, so
  // any navigation (link click, back button, programmatic) closes it.
  const [expandedFor, setExpandedFor] = useState<string | null>(null);
  const expanded = expandedFor === location.key;
  const collapse = () => setExpandedFor(null);

  const timerActive = sleepTimer.endsAt !== null || sleepTimer.paused;
  const countdown = formatCountdown(sleepTimer.remainingMs);

  const showSleepTimer = () => {
    collapse();
    openSleepTimer();
  };

  const onTimerBadgeKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      // Space here opens the timer; keep it from also reaching the player's
      // document-level Space = play/pause shortcut.
      e.stopPropagation();
      showSleepTimer();
    }
  };

  const handleLogout = async () => {
    try {
      await logout();
    } catch {
      // AuthContext has already logged this device out; the server session
      // could not be ended (offline, or the server is down).
      toast('Could not reach the server; you are logged out on this device only.', 'warning');
    } finally {
      navigate('/login/');
    }
  };

  return (
    <BsNavbar
      expand="lg"
      variant="dark"
      bg="dark"
      expanded={expanded}
      onToggle={(next) => setExpandedFor(next ? location.key : null)}
    >
      <div className="container-fluid">
        <BsNavbar.Brand as={Link} to="/">
          <img
            src="/static/images/logo.png"
            alt="ListenerLibrary Logo"
            width="30"
            height="30"
            className="d-inline-block align-top"
          />{' '}
          ListenerLibrary
        </BsNavbar.Brand>
        <BsNavbar.Toggle aria-controls="navbarNav" />
        <BsNavbar.Collapse id="navbarNav">
          {timerActive && (
            // Centered on desktop via #sleep-timer-display in style.css (hidden on mobile,
            // where the countdown shows in the user menu instead).
            <div
              className={`navbar-text${sleepTimer.paused ? ' timer-paused' : ''}`}
              id="sleep-timer-display"
              role="button"
              tabIndex={0}
              title="Sleep timer"
              onClick={showSleepTimer}
              onKeyDown={onTimerBadgeKey}
            >
              <div className="badge bg-secondary">
                <i className="fas fa-moon me-2"></i> <span>{countdown}</span>
              </div>
            </div>
          )}
          <Nav className="ms-auto">
            {user ? (
              <>
                <Nav.Link as={NavLink} to="/play_focus/">
                  Player
                </Nav.Link>
                <Nav.Link as={NavLink} to="/" end>
                  Tracks
                </Nav.Link>
                <Nav.Link as={NavLink} to="/playlists/">
                  Playlists
                </Nav.Link>
                <NavDropdown title={user.username} id="navbarDropdown" align="end">
                  <div className="px-2">
                    <div className="form-group">
                      <small className="text-secondary ps-1">Theme</small>
                      <select
                        className="form-control"
                        id="theme-select"
                        value={theme}
                        onChange={(e) => setTheme(parseTheme(e.target.value))}
                        // The dropdown's document-level key handler would otherwise
                        // steal arrow keys from the select to move between menu items.
                        onKeyDown={(e) => e.stopPropagation()}
                      >
                        {THEMES.map((t) => (
                          <option key={t.value} value={t.value}>
                            {t.label}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <NavDropdown.Divider />
                  <NavDropdown.Item
                    as="button"
                    className="d-flex justify-content-between align-items-center"
                    onClick={showSleepTimer}
                  >
                    Sleep Timer
                    {timerActive && (
                      <Badge pill bg="secondary" className={sleepTimer.paused ? 'timer-paused' : undefined}>
                        {countdown}
                      </Badge>
                    )}
                  </NavDropdown.Item>
                  <NavDropdown.Item
                    as="button"
                    onClick={() => {
                      collapse();
                      openBookmarks();
                    }}
                  >
                    Bookmarks
                  </NavDropdown.Item>
                  <NavDropdown.Item as={Link} to="/transcripts/">
                    Transcription
                  </NavDropdown.Item>
                  <NavDropdown.Item as={Link} to="/downloads/">
                    Downloads
                  </NavDropdown.Item>
                  <NavDropdown.Item as={Link} to="/profile/">
                    Profile
                  </NavDropdown.Item>
                  <NavDropdown.Divider />
                  {/* Django's own page, so a full page load rather than an SPA route. */}
                  <NavDropdown.Item href="/accounts/password_reset/">Reset password</NavDropdown.Item>
                  <NavDropdown.Item as="button" onClick={() => void handleLogout()}>
                    Logout
                  </NavDropdown.Item>
                </NavDropdown>
              </>
            ) : (
              user === null && (
                <>
                  {offlineGuest && (
                    <Nav.Link as={NavLink} to="/downloads/">
                      Downloads
                    </Nav.Link>
                  )}
                  <Nav.Link as={NavLink} to="/login/">
                    Login
                  </Nav.Link>
                  <Nav.Link as={NavLink} to="/register/">
                    Register
                  </Nav.Link>
                </>
              )
            )}
          </Nav>
        </BsNavbar.Collapse>
      </div>
    </BsNavbar>
  );
}
