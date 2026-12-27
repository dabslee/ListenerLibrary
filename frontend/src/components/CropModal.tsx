// Pick the part of a picture to use: drag it, and zoom with the slider, the
// wheel or two fingers. Everything inside the circle shows.

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Button, Modal } from 'react-bootstrap';
import { cropPicture, cropStyle, fitCrop, MAX_ZOOM, moveCrop, wholeCrop, zoomCrop, type Crop, type PictureSize } from '../lib/crop';

/** As large as the server keeps them. */
const SIZE = 512;
const KEY_MOVES: Record<string, [number, number] | undefined> = {
  ArrowLeft: [0.05, 0],
  ArrowRight: [-0.05, 0],
  ArrowUp: [0, 0.05],
  ArrowDown: [0, -0.05],
};

interface Props {
  /** The picture that was picked; null while there is none. */
  file: File | null;
  busy: boolean;
  onSave(picture: Blob): void;
  onHide(): void;
  /** The browser can't show it. */
  onUnreadable(): void;
  onExited?(): void;
}

export default function CropModal({ file, busy, onSave, onHide, onUnreadable, onExited }: Props) {
  // The dialog keeps its picture while it fades out.
  const [shown, setShown] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    if (!file) return;
    const url = URL.createObjectURL(file);
    setShown({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);

  return (
    <Modal show={file !== null} onHide={busy ? undefined : onHide} onExited={onExited} centered aria-labelledby="crop-label">
      {shown && <Cropper key={shown.url} url={shown.url} busy={busy} onSave={onSave} onHide={onHide} onUnreadable={onUnreadable} />}
    </Modal>
  );
}

function Cropper({ url, busy, onSave, onHide, onUnreadable }: Omit<Props, 'file' | 'onExited'> & { url: string }) {
  const [size, setSize] = useState<PictureSize | null>(null);
  const [crop, setCrop] = useState<Crop>({ zoom: 1, x: 0, y: 0 });
  const imageRef = useRef<HTMLImageElement>(null);
  const frameRef = useRef<HTMLDivElement>(null);
  /** The fingers on the frame, or the mouse while its button is down. */
  const pointers = useRef(new Map<number, { x: number; y: number }>());

  const change = (to: (crop: Crop, size: PictureSize) => Crop) => size && setCrop((c) => to(c, size));

  // React's onWheel can't keep the dialog from scrolling along.
  useEffect(() => {
    const frame = frameRef.current;
    if (!frame || !size) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const box = frame.getBoundingClientRect();
      const at = [(e.clientX - box.left) / box.width - 0.5, (e.clientY - box.top) / box.height - 0.5];
      // A mouse wheel's step is about 100 (or 3 lines); a trackpad's much less.
      const delta = Math.max(-100, Math.min(100, e.deltaMode === 0 ? e.deltaY : e.deltaY * 33));
      setCrop((c) => zoomCrop(size, c, c.zoom * Math.exp(-delta / 400), at[0], at[1]));
    };
    frame.addEventListener('wheel', onWheel, { passive: false });
    return () => frame.removeEventListener('wheel', onWheel);
  }, [size]);

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const before = pointers.current.get(e.pointerId);
    if (!before) return;
    const now = { x: e.clientX, y: e.clientY };
    const box = e.currentTarget.getBoundingClientRect();
    const other = [...pointers.current].find(([id]) => id !== e.pointerId)?.[1];
    pointers.current.set(e.pointerId, now);
    if (!box.width) return;
    if (!other) {
      change((c, s) => moveCrop(s, c, (now.x - before.x) / box.width, (now.y - before.y) / box.height));
      return;
    }
    // Two fingers: the picture goes along with their middle, and grows with their distance.
    const distance = (p: { x: number; y: number }) => Math.hypot(p.x - other.x, p.y - other.y);
    const scale = distance(before) > 0 ? distance(now) / distance(before) : 1;
    const atX = ((now.x + other.x) / 2 - box.left) / box.width - 0.5;
    const atY = ((now.y + other.y) / 2 - box.top) / box.height - 0.5;
    change((c, s) =>
      zoomCrop(s, moveCrop(s, c, (now.x - before.x) / 2 / box.width, (now.y - before.y) / 2 / box.height), c.zoom * scale, atX, atY),
    );
  };
  const onPointerEnd = (e: PointerEvent) => void pointers.current.delete(e.pointerId);

  const onKeyDown = (e: KeyboardEvent) => {
    const move = KEY_MOVES[e.key];
    if (move) change((c, s) => moveCrop(s, c, move[0], move[1]));
    else if (e.key === '+' || e.key === '=') change((c, s) => zoomCrop(s, c, c.zoom * 1.1));
    else if (e.key === '-') change((c, s) => zoomCrop(s, c, c.zoom / 1.1));
    else return;
    e.preventDefault();
  };

  const save = async () => {
    if (!imageRef.current || !size) return;
    try {
      onSave(await cropPicture(imageRef.current, fitCrop(size, crop), SIZE));
    } catch {
      onUnreadable();
    }
  };

  return (
    <>
      <Modal.Header closeButton={!busy}>
        <Modal.Title as="h5" id="crop-label">
          Position your picture
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div
          ref={frameRef}
          className="crop-frame"
          role="group"
          tabIndex={0}
          aria-label="Picture. The arrow keys move it, plus and minus zoom."
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onKeyDown={onKeyDown}
        >
          <img
            ref={imageRef}
            src={url}
            alt=""
            draggable={false}
            style={size ? cropStyle(size, crop) : { visibility: 'hidden' }}
            onLoad={(e) => {
              const loaded = { width: e.currentTarget.naturalWidth, height: e.currentTarget.naturalHeight };
              // An SVG may have no size of its own.
              if (!loaded.width || !loaded.height) return onUnreadable();
              setSize(loaded);
              setCrop(wholeCrop(loaded));
            }}
            onError={onUnreadable}
          />
          <div className="crop-circle"></div>
        </div>
        <div className="crop-zoom">
          <i className="fas fa-image small" aria-hidden="true"></i>
          <input
            type="range"
            className="slider"
            style={{ '--fill': `${((crop.zoom - 1) / (MAX_ZOOM - 1)) * 100}%` } as React.CSSProperties}
            min={1}
            max={MAX_ZOOM}
            step={0.01}
            value={crop.zoom}
            disabled={!size}
            onChange={(e) => {
              const zoom = Number(e.target.value);
              change((c, s) => zoomCrop(s, c, zoom));
            }}
            aria-label="Zoom"
            aria-valuetext={`${Math.round(crop.zoom * 100)}%`}
          />
          <i className="fas fa-image fs-5" aria-hidden="true"></i>
        </div>
      </Modal.Body>
      <Modal.Footer>
        <Button variant="secondary" onClick={onHide} disabled={busy}>
          Cancel
        </Button>
        <Button variant="primary" onClick={() => void save()} disabled={busy || !size}>
          {busy ? 'Saving…' : 'Save'}
        </Button>
      </Modal.Footer>
    </>
  );
}
