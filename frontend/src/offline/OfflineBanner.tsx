// Rendered by Layout under the navbar:
// - an "offline" notice while navigator.onLine is false (the old Downloads
//   page's #offline-banner, now shown on every page);
// - the floating "keep this tab open" warning while downloads run in this tab
//   (the old #offline-download-warning; .offline-download-warning in
//   style.css pins it to the top of the viewport above toasts).

import { useOfflineSnapshot, useOnlineStatus } from '.';
import { downloadWarningText } from './store';

export default function OfflineBanner() {
  const online = useOnlineStatus();
  const warning = downloadWarningText(useOfflineSnapshot());

  return (
    <>
      {!online && (
        <div className="alert alert-warning d-flex align-items-center justify-content-center rounded-0 mb-0 py-2" role="alert">
          <i className="fas fa-wifi me-2"></i>
          <div>You are offline. Only tracks you have saved for offline listening are available.</div>
        </div>
      )}
      {warning && (
        <div className="offline-download-warning alert alert-warning shadow d-flex align-items-center py-2 px-3 mb-0" role="status">
          <i className="fas fa-spinner fa-spin me-2"></i>
          <small>{warning}</small>
        </div>
      )}
    </>
  );
}
