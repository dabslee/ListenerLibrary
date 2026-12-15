interface Props {
  src: string | null;
  alt: string;
  /** Square size in px. */
  size: number;
  radius?: number;
  className?: string;
  /** Extra classes for the placeholder's music icon (e.g. "small"). */
  iconClassName?: string;
}

/** A playlist/track image, or the grey music-note placeholder when there is none. */
export default function CoverArt({ src, alt, size, radius = 5, className = '', iconClassName = '' }: Props) {
  if (src) {
    return (
      <img
        src={src}
        alt={alt}
        className={className}
        style={{ width: size, height: size, borderRadius: radius, objectFit: 'cover' }}
      />
    );
  }
  return (
    <div
      className={`bg-secondary d-flex align-items-center justify-content-center ${className}`}
      style={{ width: size, height: size, borderRadius: radius }}
    >
      <i className={`fas fa-music text-white ${iconClassName}`}></i>
    </div>
  );
}
