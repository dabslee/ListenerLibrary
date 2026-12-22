// What is behind every page: the background picked on the Appearance page.

import { useState } from 'react';
import { useLook, useLookPhoto } from '../lib/look';
import { usePlayer } from '../player/context';
import { cleanIconUrl } from '../player/logic';

export default function AppBackground() {
  const { background, fade, blur } = useLook();
  const photo = useLookPhoto();
  const cover = cleanIconUrl(usePlayer().currentTrack?.icon_url);
  const [broken, setBroken] = useState<string | null>(null);
  if (background === 'plain') return null;

  const image = background === 'cover' ? cover : background === 'photo' ? photo : null;
  if (!image || image === broken) {
    // Nothing to show (yet): a glow, rather than a page that looks broken.
    return <div className={`app-bg backdrop-${background === 'cover' || background === 'photo' ? 'glow' : background}`} aria-hidden="true"></div>;
  }
  const px = background === 'cover' ? 48 : blur;
  return (
    <div className="app-bg" style={{ '--blur': `${px}px` } as React.CSSProperties} aria-hidden="true">
      <img key={image} src={image} alt="" onError={() => setBroken(image)} />
      <div className="fade-layer" style={{ opacity: fade / 100 }}></div>
    </div>
  );
}
