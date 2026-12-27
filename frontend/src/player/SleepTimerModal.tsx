// Sleep timer dialog: pick a preset, the end of the current track, or any
// number of minutes; pause, extend or cancel the running one.

import { useState } from 'react';
import { Modal } from 'react-bootstrap';
import { useToast } from '../components/Toasts';
import { useGuest } from '../sessions/context';
import { usePlayer, useSleepTimerControls } from './context';
import { formatCountdown } from './logic';

const PRESETS = [5, 10, 15, 30, 45, 60];
const MAX_MINUTES = 24 * 60;
const EXTEND_MINUTES = 5;

export default function SleepTimerModal({ show, onHide }: { show: boolean; onHide: () => void }) {
  const { state, start, cancel, togglePause, stopAtEnd, setStopAtEnd } = useSleepTimerControls();
  const { currentTrack } = usePlayer();
  const isGuest = useGuest() !== null;
  const toast = useToast();
  const [minutes, setMinutes] = useState('');
  const active = state.endsAt !== null || state.paused;
  const endLabel = currentTrack?.type === 'audiobook' ? 'End of chapter' : currentTrack?.type === 'podcast' ? 'End of episode' : 'End of track';

  const begin = (value: number) => {
    if (!Number.isInteger(value) || value < 1 || value > MAX_MINUTES) {
      toast(`Enter a whole number of minutes, up to ${MAX_MINUTES}.`, 'error');
      return;
    }
    start(value);
    setMinutes('');
    onHide();
  };

  return (
    <Modal show={show} onHide={onHide} centered aria-labelledby="sleep-timer-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="sleep-timer-modal-label">
          Sleep timer
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {active ? (
          <div id="active-timer-view" className="text-center">
            <p className="text-muted mb-1">{state.paused ? 'Paused' : isGuest ? 'You leave the shared session in' : 'Playback stops in'}</p>
            <p className="display-5 fw-bold tabular mb-3" id="sleep-timer-countdown">
              {formatCountdown(state.remainingMs)}
            </p>
            <div className="d-flex flex-wrap justify-content-center gap-2">
              {!state.paused && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => start(Math.ceil(state.remainingMs / 60_000) + EXTEND_MINUTES)}
                >
                  Add {EXTEND_MINUTES} min
                </button>
              )}
              <button type="button" className="btn btn-secondary" id="pause-resume-sleep-timer" onClick={togglePause}>
                {state.paused ? 'Resume' : 'Pause'}
              </button>
              <button
                type="button"
                className="btn btn-outline-danger"
                id="cancel-sleep-timer"
                onClick={() => {
                  cancel();
                  onHide();
                }}
              >
                Turn off
              </button>
            </div>
          </div>
        ) : (
          <div id="setup-timer-view">
            <p className="text-muted">{isGuest ? 'Leave the shared session after' : 'Stop playback after'}</p>
            <div className="d-flex flex-wrap gap-2 mb-3">
              {PRESETS.map((m) => (
                <button key={m} type="button" className="chip" onClick={() => begin(m)}>
                  {m === 60 ? '1 hour' : `${m} min`}
                </button>
              ))}
              {!isGuest && (
                <button
                  type="button"
                  className="chip"
                  id="sleep-end-of-track"
                  aria-pressed={stopAtEnd}
                  disabled={!currentTrack}
                  onClick={() => {
                    setStopAtEnd(!stopAtEnd);
                    onHide();
                  }}
                >
                  {endLabel}
                </button>
              )}
            </div>
            <form
              className="d-flex gap-2"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                begin(Number(minutes));
              }}
            >
              <input
                type="number"
                inputMode="numeric"
                id="sleep-timer-minutes"
                className="form-control"
                placeholder="Custom minutes"
                min="1"
                max={MAX_MINUTES}
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
                aria-label="Minutes"
              />
              <button className="btn btn-primary flex-shrink-0" id="start-sleep-timer" type="submit">
                Start
              </button>
            </form>
          </div>
        )}
      </Modal.Body>
    </Modal>
  );
}
