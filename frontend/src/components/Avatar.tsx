import { useState } from 'react';

/** A user's profile picture, or the first letter of their name without one (or offline). */
export default function Avatar({ name, url, size }: { name: string; url?: string | null; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null);
  const style = size ? { width: size, height: size, fontSize: size * 0.42 } : undefined;
  return (
    <span className="avatar" style={style} aria-hidden="true">
      {url && broken !== url ? <img src={url} alt="" draggable={false} onError={() => setBroken(url)} /> : name.slice(0, 1)}
    </span>
  );
}
