// Where the user's friends are in an audiobook they share, playing or not.

import { useEffect, useState } from 'react';
import { getPlaylistFriends } from '../../api/endpoints';
import type { BookPlace } from '../../api/types';
import { formatLong } from '../../lib/format';
import Avatar from '../Avatar';
import { Meter } from '../PageParts';

/** More than this many are behind a button, so the chapters stay in reach. */
const SHOWN = 4;

function placeText({ status, chapter, chapter_count, elapsed, duration }: BookPlace): string {
  if (status === 'private') return 'Private';
  if (status === 'finished') return 'Finished';
  if (status === 'not_started') return 'Not started';
  return `Chapter ${chapter} of ${chapter_count} · ${formatLong(duration - elapsed)} left`;
}

/** `version`: changes when the playlist may be shared with others than before. */
export default function BookFriends({ playlistId, version }: { playlistId: number; version: number }) {
  const [people, setPeople] = useState<BookPlace[]>([]);
  const [all, setAll] = useState(false);

  useEffect(() => {
    let controller = new AbortController();
    const load = () => {
      if (document.visibilityState !== 'visible') return;
      controller.abort();
      controller = new AbortController();
      getPlaylistFriends(playlistId, { signal: controller.signal })
        .then((res) => setPeople(res.people))
        // Offline: what was there is still the last that is known.
        .catch(() => {});
    };
    load();
    document.addEventListener('visibilitychange', load);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', load);
    };
  }, [playlistId, version]);

  if (!people.length) return null;
  const shown = all || people.length <= SHOWN + 1 ? people : people.slice(0, SHOWN);
  return (
    <section className="book-friends" aria-labelledby="book-friends-label">
      <h2 id="book-friends-label">Friends</h2>
      <ul>
        {shown.map((p) => (
          <li key={p.id} className="person-row">
            <Avatar name={p.username} url={p.avatar_url} size={36} />
            <div className="flex-grow-1 min-w-0">
              <div className="fw-semibold text-truncate" title={p.username}>
                {p.username}
              </div>
              <div className="person-sub">{placeText(p)}</div>
              {p.status === 'started' && p.duration > 0 && (
                <Meter className="mt-1" fraction={p.elapsed / p.duration} label={`${p.username}'s progress`} />
              )}
            </div>
          </li>
        ))}
      </ul>
      {shown.length < people.length && (
        <button type="button" className="btn btn-sm btn-secondary mt-2" onClick={() => setAll(true)}>
          Show all {people.length}
        </button>
      )}
    </section>
  );
}
