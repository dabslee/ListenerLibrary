// Sleep timer modal (port of raw_base.html's #sleep-timer-modal): set a
// timer, or pause/resume/cancel the running one.

import { useState } from 'react';
import { Modal } from 'react-bootstrap';
import { useToast } from '../components/Toasts';
import { useSleepTimerControls } from './context';
import { formatCountdown } from './logic';

export default function SleepTimerModal({ show, onHide }: { show: boolean; onHide: () => void }) {
  const {
    state: sleepTimer,
    start: startSleepTimer,
    cancel: cancelSleepTimer,
    togglePause: toggleSleepTimerPause,
  } = useSleepTimerControls();
  const toast = useToast();
  const [minutes, setMinutes] = useState('');
  const active = sleepTimer.endsAt !== null || sleepTimer.paused;

  const start = () => {
    const value = parseInt(minutes, 10);
    if (isNaN(value) || value <= 0) {
      toast('Please enter a valid number of minutes.', 'error');
      return;
    }
    startSleepTimer(value);
    setMinutes('');
    onHide();
  };

  return (
    <Modal show={show} onHide={onHide} centered aria-labelledby="sleep-timer-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="sleep-timer-modal-label">
          Sleep Timer
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        {active ? (
          <div id="active-timer-view">
            <p>
              Time remaining: <span id="sleep-timer-countdown">{formatCountdown(sleepTimer.remainingMs)}</span>
            </p>
            <button
              type="button"
              className="btn btn-secondary"
              id="pause-resume-sleep-timer"
              onClick={() => {
                toggleSleepTimerPause();
                onHide();
              }}
            >
              {sleepTimer.paused ? 'Resume' : 'Pause'}
            </button>{' '}
            <button
              type="button"
              className="btn btn-danger"
              id="cancel-sleep-timer"
              onClick={() => {
                cancelSleepTimer();
                setMinutes('');
                onHide();
              }}
            >
              Cancel Timer
            </button>
          </div>
        ) : (
          <div id="setup-timer-view">
            <p>Set a timer to stop playback after a certain amount of time.</p>
            <form
              className="input-group"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                start();
              }}
            >
              <input
                type="number"
                id="sleep-timer-minutes"
                className="form-control"
                placeholder="Minutes"
                min="1"
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
                aria-label="Minutes"
              />
              <button className="btn btn-primary" id="start-sleep-timer" type="submit">
                Start
              </button>
            </form>
          </div>
        )}
      </Modal.Body>
    </Modal>
  );
}
