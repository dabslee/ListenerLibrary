import { useState } from 'react';
import type { PlaylistKind } from '../api/types';
import { kindIcon } from '../lib/media';

interface Props {
  src: string | null | undefined;
  /** Leave empty when the name is right next to it (most places). */
  alt?: string;
  /** Square size in px; without it, CSS sizes the cover. */
  size?: number;
  className?: string;
  /** Picks the placeholder's icon. */
  kind?: PlaylistKind;
}

/** A playlist or track image; an icon for its type when there is none, or it can't be loaded (offline). */
export default function CoverArt({ src, alt = '', size, className = '', kind }: Props) {
  const [broken, setBroken] = useState<string | null>(null);
  const style = size ? { width: size, height: size } : undefined;
  return (
    <div className={`cover ${className}`} style={style}>
      {src && broken !== src ? (
        <img src={src} alt={alt} loading="lazy" decoding="async" draggable={false} onError={() => setBroken(src)} />
      ) : (
        <div className="cover-placeholder" style={size ? { fontSize: size * 0.4 } : { fontSize: '2.25rem' }}>
          <i className={`fas ${kindIcon(kind)}`} aria-hidden="true"></i>
        </div>
      )}
    </div>
  );
}
