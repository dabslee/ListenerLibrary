import { useState } from 'react';

interface AvatarProps {
  name: string;
  url?: string | null;
  /** Theirs, behind the letter. */
  color?: string;
  size?: number;
}

/** A user's profile picture, or the first letter of their name on their color without one (or offline). */
export default function Avatar({ name, url, color, size }: AvatarProps) {
  const [broken, setBroken] = useState<string | null>(null);
  const picture = url && broken !== url;
  const style = {
    ...(size && { width: size, height: size, fontSize: size * 0.45 }),
    ...(color && !picture && { background: color, color: '#fff' }),
  };
  return (
    <span className="avatar" style={style} aria-hidden="true">
      {picture ? <img src={url} alt="" draggable={false} onError={() => setBroken(url)} /> : (Array.from(name)[0] ?? '').toUpperCase()}
    </span>
  );
}
