// Shown when the audio stream fails: a diagnostic dump to read alongside the
// browser's Network tab (port of raw_base.html's #audio-error-modal).

import { Modal } from 'react-bootstrap';
import { usePlayer } from './context';

export default function AudioErrorModal() {
  const { audioError, clearAudioError } = usePlayer();
  return (
    <Modal show={!!audioError} onHide={clearAudioError} centered size="lg" aria-labelledby="audio-error-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="audio-error-modal-label">
          Playback error
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <p className="small text-muted mb-2">
          The audio stream failed. Check the Network tab for the failed <code>/stream/</code> request around the time
          below.
        </p>
        <pre id="audio-error-details" className="small mb-0" style={{ whiteSpace: 'pre-wrap', userSelect: 'all' }}>
          {audioError?.details}
        </pre>
      </Modal.Body>
    </Modal>
  );
}
