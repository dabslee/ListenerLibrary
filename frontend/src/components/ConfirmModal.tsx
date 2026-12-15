import type { ReactNode } from 'react';
import { Button, Modal } from 'react-bootstrap';

interface Props {
  show: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  /** Bootstrap button variant for the confirm button. */
  confirmVariant?: string;
  /** Disables both buttons while the action runs. */
  busy?: boolean;
  onConfirm(): void;
  onHide(): void;
}

/** Centered yes/no dialog for destructive actions (deleting a track or playlist, removing a playlist item). */
export default function ConfirmModal({
  show,
  title,
  children,
  confirmLabel,
  confirmVariant = 'danger',
  busy = false,
  onConfirm,
  onHide,
}: Props) {
  return (
    <Modal show={show} onHide={busy ? undefined : onHide} centered>
      <Modal.Header closeButton={!busy}>
        <Modal.Title as="h5">{title}</Modal.Title>
      </Modal.Header>
      <Modal.Body>{children}</Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onHide} disabled={busy}>
          Cancel
        </Button>
        <Button variant={confirmVariant} onClick={onConfirm} disabled={busy}>
          {busy && <i className="fas fa-spinner fa-spin me-2"></i>}
          {confirmLabel}
        </Button>
      </Modal.Footer>
    </Modal>
  );
}
