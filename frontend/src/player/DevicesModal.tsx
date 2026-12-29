// The user's devices with the player open: pick one to play there.

import { Modal } from 'react-bootstrap';
import { usePlayer } from './context';

const icon = (name: string) => (/iPhone|Android|phone/i.test(name) ? 'fa-mobile-screen' : /iPad|tablet/i.test(name) ? 'fa-tablet-screen-button' : 'fa-laptop');

export default function DevicesModal({ show, onHide }: { show: boolean; onHide: () => void }) {
  const { devices, deviceId, deviceName, remoteDevice, currentTrack, transferTo } = usePlayer();
  // This one first, then the others, with the one that has the player also when it can't be reached.
  const others = devices.filter((d) => d.device_id !== deviceId);
  if (remoteDevice && !others.some((d) => d.device_id === remoteDevice.deviceId)) {
    others.push({ device_id: remoteDevice.deviceId, name: remoteDevice.name });
  }
  const current = remoteDevice?.deviceId ?? deviceId;

  return (
    <Modal show={show} onHide={onHide} centered aria-labelledby="devices-modal-label">
      <Modal.Header closeButton>
        <Modal.Title as="h5" id="devices-modal-label">
          Devices
        </Modal.Title>
      </Modal.Header>
      <Modal.Body className="p-0">
        <div className="list-group list-group-flush menu-list">
          {[{ device_id: deviceId, name: deviceName }, ...others].map((d) => {
            const isCurrent = !!currentTrack && d.device_id === current;
            return (
              <button
                key={d.device_id}
                type="button"
                className="list-group-item list-group-item-action"
                aria-current={isCurrent ? 'true' : undefined}
                disabled={!currentTrack}
                onClick={() => {
                  transferTo(d.device_id);
                  onHide();
                }}
              >
                <i className={`fas ${icon(d.name)}`} aria-hidden="true"></i>
                <span className="flex-grow-1 text-start text-truncate">
                  {d.name}
                  {d.device_id === deviceId && <span className="text-muted"> (this device)</span>}
                </span>
                {isCurrent && <i className="fas fa-volume-high ms-2 text-primary" aria-hidden="true"></i>}
              </button>
            );
          })}
        </div>
        {!others.length && <p className="text-muted small px-3 py-2 mb-0">Open ListenerLibrary on another device to see it here.</p>}
      </Modal.Body>
    </Modal>
  );
}
