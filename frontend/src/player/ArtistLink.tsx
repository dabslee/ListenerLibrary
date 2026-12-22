// The current track's artist in the player bar and full-screen player: a link
// to the Tracks page filtered to that artist (like the playlist name links to
// its playlist).

import { Link } from 'react-router';

export function artistTracksHref(artist: string): string {
  return `/tracks/?${new URLSearchParams({ artist })}`;
}

export default function ArtistLink({ artist }: { artist: string | null | undefined }) {
  if (!artist) return <>Unknown artist</>;
  return (
    <Link className="plain-link" to={artistTracksHref(artist)} title={`Show tracks by ${artist}`}>
      {artist}
    </Link>
  );
}
