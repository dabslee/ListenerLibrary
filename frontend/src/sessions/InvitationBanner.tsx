import { useState } from 'react';
import { useSharedSessions } from './context';

/** Over whatever is open, also the full-screen player: friends who ask the user to listen along. */
export default function InvitationBanner() {
  const { news, join, dismiss } = useSharedSessions();
  const [busy, setBusy] = useState(false);
  return (
    // Always there, so that a screen reader says what comes into it.
    <div role="status" className="session-invitations">
      {news.map((invitation) => {
        const { username } = invitation.host;
        const label = invitation.has_joined ? 'Rejoin' : 'Join';
        return (
          <div key={invitation.id} className="session-banner">
            <i className="fas fa-headphones" aria-hidden="true"></i>
            <span className="text-break">
              {invitation.has_joined ? `${username}'s shared session is still open.` : `${username} invites you to listen along.`}
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              aria-label={`${label} ${username}'s session`}
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void join(invitation).finally(() => setBusy(false));
              }}
            >
              {label}
            </button>
            <button type="button" className="icon-btn icon-btn-sm" aria-label="Dismiss" title="Dismiss" onClick={() => dismiss(invitation)}>
              <i className="fas fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
        );
      })}
    </div>
  );
}
