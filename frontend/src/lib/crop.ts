// The square of a picture that is kept, for CropModal. In the picture's own
// pixels, so it doesn't matter how large the frame is on the screen.

export interface PictureSize {
  width: number;
  height: number;
}

export interface Crop {
  /** 1 is the largest square that fits. */
  zoom: number;
  /** The middle of the square. */
  x: number;
  y: number;
}

export const MAX_ZOOM = 5;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** The length of the square's sides. */
export const cropSide = (size: PictureSize, zoom: number) => Math.min(size.width, size.height) / zoom;

/** The nearest crop that has no empty part. */
export function fitCrop(size: PictureSize, crop: Crop): Crop {
  const zoom = clamp(crop.zoom, 1, MAX_ZOOM);
  const half = cropSide(size, zoom) / 2;
  return { zoom, x: clamp(crop.x, half, size.width - half), y: clamp(crop.y, half, size.height - half) };
}

export const wholeCrop = (size: PictureSize): Crop => ({ zoom: 1, x: size.width / 2, y: size.height / 2 });

/** Drag the picture by a part of the frame (0.5: half its width). */
export function moveCrop(size: PictureSize, crop: Crop, dx: number, dy: number): Crop {
  const side = cropSide(size, crop.zoom);
  return fitCrop(size, { ...crop, x: crop.x - dx * side, y: crop.y - dy * side });
}

/** Zoom, with what is at `atX`, `atY` staying there (-0.5 to 0.5, from the middle of the frame). */
export function zoomCrop(size: PictureSize, crop: Crop, zoom: number, atX = 0, atY = 0): Crop {
  const to = clamp(zoom, 1, MAX_ZOOM);
  const change = cropSide(size, crop.zoom) - cropSide(size, to);
  return fitCrop(size, { zoom: to, x: crop.x + atX * change, y: crop.y + atY * change });
}

/** Where the picture goes in the frame, in percent of the frame. */
export function cropStyle(size: PictureSize, crop: Crop) {
  const side = cropSide(size, crop.zoom);
  const percent = (n: number) => `${(n / side) * 100}%`;
  return {
    width: percent(size.width),
    height: percent(size.height),
    left: percent(side / 2 - crop.x),
    top: percent(side / 2 - crop.y),
  };
}

/** The kept square as a picture of its own, at most `max` pixels wide. */
export function cropPicture(image: HTMLImageElement, crop: Crop, max: number): Promise<Blob> {
  const size = { width: image.naturalWidth, height: image.naturalHeight };
  const side = cropSide(size, crop.zoom);
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = Math.max(1, Math.round(Math.min(side, max)));
  const context = canvas.getContext('2d');
  if (!context) return Promise.reject(new Error('No canvas'));
  context.imageSmoothingQuality = 'high';
  context.drawImage(image, crop.x - side / 2, crop.y - side / 2, side, side, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => {
    // Browsers that can't write WebP make it a PNG.
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No picture'))), 'image/webp', 0.92);
  });
}
