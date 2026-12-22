// Rendered by Layout above the page (the notice by the full-screen player too):
// - an "offline" notice while navigator.onLine is false;
// - the floating "keep this tab open" warning while downloads run in this tab
//   (.offline-download-warning in style.css pins it to the top of the
//   viewport above toasts).

import { useAuth } from '../auth/AuthContext';
import { useOfflineSnapshot, useOnlineStatus } from '.';
import { downloadWarningText } from './store';

export function OfflineNotice() {
  const online = useOnlineStatus();
  const { user } = useAuth();
  if (online) return null;
  return (
    <div className="offline-bar" role="status">
      <i className="fas fa-plane me-2" aria-hidden="true"></i>
      You're offline.{user && ' Tracks saved on this device still play.'}
    </div>
  );
}

export default function OfflineBanner() {
  const warning = downloadWarningText(useOfflineSnapshot());

  return (
    <>
      <OfflineNotice />
      {warning && (
        <div className="offline-download-warning alert alert-warning d-flex align-items-center py-2 px-3 mb-0" role="status">
          <i className="fas fa-spinner fa-spin me-2"></i>
          <small>{warning}</small>
        </div>
      )}
    </>
  );
}
