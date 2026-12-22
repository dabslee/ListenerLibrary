// The user's menu: at the bottom of the sidebar, or in the top bar on a phone.

import { Dropdown } from 'react-bootstrap';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../../auth/AuthContext';
import Avatar from '../Avatar';
import { useAppModals } from '../AppModals';
import { useToast } from '../Toasts';
import { TRANSCRIPTS } from './nav';

export default function AccountMenu({ compact = false }: { compact?: boolean }) {
  const { user, logout } = useAuth();
  const { openSleepTimer, openBookmarks } = useAppModals();
  const toast = useToast();
  const navigate = useNavigate();
  if (!user) return null;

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
    <Dropdown drop={compact ? 'down' : 'up'} align={compact ? 'end' : 'start'}>
      {/* bsPrefix swaps out .dropdown-toggle, which would add a caret. */}
      <Dropdown.Toggle as="button" type="button" className="account-toggle" bsPrefix="account-menu" aria-label={`Account: ${user.username}`}>
        <Avatar name={user.username} url={user.avatar_url} />
        {!compact && <span className="text-truncate">{user.username}</span>}
      </Dropdown.Toggle>
      <Dropdown.Menu>
        <Dropdown.Item as="button" type="button" onClick={openSleepTimer}>
          <i className="fas fa-moon" aria-hidden="true"></i>Sleep timer
        </Dropdown.Item>
        <Dropdown.Item as="button" type="button" onClick={openBookmarks}>
          <i className="fas fa-bookmark" aria-hidden="true"></i>Bookmarks
        </Dropdown.Item>
        <Dropdown.Item as={Link} to={TRANSCRIPTS.to}>
          <i className={`fas ${TRANSCRIPTS.icon}`} aria-hidden="true"></i>
          {TRANSCRIPTS.label}
        </Dropdown.Item>
        <Dropdown.Divider />
        <Dropdown.Item as={Link} to="/profile/">
          <i className="fas fa-gear" aria-hidden="true"></i>Settings
        </Dropdown.Item>
        <Dropdown.Item as={Link} to="/appearance/">
          <i className="fas fa-palette" aria-hidden="true"></i>Appearance
        </Dropdown.Item>
        {/* Django's own page, so a full page load rather than an SPA route. */}
        <Dropdown.Item href="/accounts/password_reset/">
          <i className="fas fa-key" aria-hidden="true"></i>Reset password
        </Dropdown.Item>
        <Dropdown.Item as="button" type="button" onClick={() => void handleLogout()}>
          <i className="fas fa-right-from-bracket" aria-hidden="true"></i>Log out
        </Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>
  );
}
