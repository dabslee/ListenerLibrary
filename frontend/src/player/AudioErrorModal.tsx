// Shown when the audio stream fails: try again, plus a diagnostic dump to read
// alongside the browser's Network tab.

import { Modal } from 'react-bootstrap';
import { usePlayer } from './context';

export default function AudioErrorModal() {
  const { audioError, clearAudioError, play } = usePlayer();
  const retry = () => {
    clearAudioError();
    play();
  };
  return (
    <Modal show={!!audioError} onHide={clearAudioError} centered size="lg" aria-labelledby="audio-error-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="audio-error-modal-label">
          Playback error
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p>
          {navigator.onLine
            ? 'This track could not be played. Check your connection, then try again.'
            : "You're offline, and this track isn't saved on this device. Saved ones are in Downloads."}
        </p>
        <details>
          <summary className="text-muted mb-2">Technical details</summary>
          <p className="small text-muted mb-2">
            The browser's Network tab shows the failed <code>/stream/</code> request around the time below.
          </p>
          <pre id="audio-error-details" className="small mb-0" style={{ whiteSpace: 'pre-wrap', userSelect: 'all' }}>
            {audioError?.details}
          </pre>
        </details>
      </Modal.Body>
      <Modal.Footer>
        <button type="button" className="btn btn-secondary" onClick={clearAudioError}>
          Close
        </button>
        <button type="button" className="btn btn-primary" onClick={retry}>
          Try again
        </button>
      </Modal.Footer>
    </Modal>
  );
}
