// The user's menu: at the bottom of the sidebar, or in the top bar on a phone.

import { Dropdown } from 'react-bootstrap';
import { Link, useNavigate } from 'react-router';
import { useAuth } from '../../auth/AuthContext';
import { RequestCount } from '../../friends/FriendsContext';
import { useSharedSessions } from '../../sessions/context';
import Avatar from '../Avatar';
import { useAppModals } from '../AppModals';
import { useToast } from '../Toasts';
import { FRIENDS, TRANSCRIPTS } from './nav';

export default function AccountMenu({ compact = false }: { compact?: boolean }) {
  const { user, logout } = useAuth();
  const { openSleepTimer, openBookmarks, openSession } = useAppModals();
  const { quit } = useSharedSessions();
  const toast = useToast();
  const navigate = useNavigate();
  if (!user) return null;

  const handleLogout = async () => {
    try {
      await quit();
      await logout();
    } catch {
      // AuthContext has already logged this device out, and ends the session
      // on the server once it can be reached.
      toast("You're logged out. To log in again, you need to be online.", 'warning');
    } finally {
      navigate('/login/');
    }
  };

  return (
    <Dropdown drop={compact ? 'down' : 'up'} align={compact ? 'end' : 'start'}>
      {/* bsPrefix swaps out .dropdown-toggle, which would add a caret. */}
      <Dropdown.Toggle as="button" type="button" className="account-toggle" bsPrefix="account-menu">
        <span className="visually-hidden">Account: </span>
        <span className="position-relative">
          <Avatar name={user.username} url={user.avatar_url} color={user.avatar_color} />
          {/* The sidebar has it on Friends. */}
          {compact && <RequestCount className="on-avatar" />}
        </span>
        {compact && <span className="visually-hidden">{user.username}</span>}
        {!compact && <span className="text-truncate">{user.username}</span>}
      </Dropdown.Toggle>
      <Dropdown.Menu>
        {compact && (
          <Dropdown.Item as={Link} to={FRIENDS.to} className="d-flex align-items-center">
            <i className={`fas ${FRIENDS.icon}`} aria-hidden="true"></i>
            {FRIENDS.label}
            <RequestCount className="ms-auto" />
          </Dropdown.Item>
        )}
        <Dropdown.Item as="button" type="button" onClick={openSession}>
          <i className="fas fa-headphones" aria-hidden="true"></i>Shared session
        </Dropdown.Item>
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
        <Dropdown.Item as="button" type="button" onClick={() => void handleLogout()}>
          <i className="fas fa-right-from-bracket" aria-hidden="true"></i>Log out
        </Dropdown.Item>
      </Dropdown.Menu>
    </Dropdown>
  );
}
