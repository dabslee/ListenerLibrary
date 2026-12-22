// A color taken from a cover, to tint the page around it.

import { useEffect, useState } from 'react';

const SAMPLE = 24;
const cache = new Map<string, string | null>();

/**
 * The cover's dominant color from its RGBA pixels: an average that favors
 * vivid pixels, so a colorful detail beats a large gray or white background.
 * Null for an image that is all but colorless (or transparent).
 */
export function dominantColor(pixels: ArrayLike<number>): string | null {
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const max = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
    const chroma = (max - Math.min(pixels[i], pixels[i + 1], pixels[i + 2])) / 255;
    const weight = chroma * chroma;
    r += pixels[i] * weight;
    g += pixels[i + 1] * weight;
    b += pixels[i + 2] * weight;
    total += weight;
  }
  const count = pixels.length / 4;
  if (!count || total / count < 0.004) return null;
  return `rgb(${Math.round(r / total)}, ${Math.round(g / total)}, ${Math.round(b / total)})`;
}

function sample(img: HTMLImageElement): string | null {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = SAMPLE;
    canvas.height = SAMPLE;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, SAMPLE, SAMPLE);
    return dominantColor(ctx.getImageData(0, 0, SAMPLE, SAMPLE).data);
  } catch {
    // Media on another origin can be shown but not read: no tint.
    return null;
  }
}

/** The cover's color as a `--tint` style; an empty style until known, or without one. */
export function useCoverTint(url: string | null | undefined): React.CSSProperties {
  const [, setLoaded] = useState<string | null>(null);
  useEffect(() => {
    if (!url || cache.has(url)) return;
    let cancelled = false;
    const img = new Image();
    img.onload = () => {
      cache.set(url, sample(img));
      if (!cancelled) setLoaded(url);
    };
    img.src = url;
    return () => {
      cancelled = true;
    };
  }, [url]);
  const color = url ? cache.get(url) : null;
  return color ? ({ '--tint': color } as React.CSSProperties) : {};
}
