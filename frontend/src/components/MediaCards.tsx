// Cards for the home page, search and the playlist grid.

import type { ReactNode } from 'react';
import { Link } from 'react-router';
import type { ContinueItem, PlaylistSummary, Track } from '../api/types';
import { formatLong } from '../lib/format';
import { countLabel, isSpoken, kindLabel } from '../lib/media';
import { useOwnPlayer, useOwnPlayerTime, usePlayer, usePlayerActions, type PlayableTrack } from '../player/context';
import { usePlaylistPlayback } from '../player/usePlaylistPlayback';
import CoverArt from './CoverArt';
import { Meter } from './PageParts';

function PlayFab({ playing, label, onClick }: { playing: boolean; label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`play-fab${playing ? ' playing' : ''}`}
      aria-label={`${playing ? 'Pause' : 'Play'} ${label}`}
      title={playing ? 'Pause' : 'Play'}
      onClick={onClick}
    >
      <i className={`fas ${playing ? 'fa-pause' : 'fa-play'}`} aria-hidden="true"></i>
    </button>
  );
}

/** "Jane Austen · 61 chapters", "12 tracks · Shared by robin". */
export function playlistSubtitle(p: PlaylistSummary): string {
  // A podcast's artist is often the show itself.
  const parts = [p.artist === p.name ? null : p.artist, countLabel(p.track_count, p.kind)];
  if (!p.is_owner) parts.push(`Shared by ${p.owner_username}`);
  return parts.filter(Boolean).join(' · ');
}

export function PlaylistCard({ playlist: p }: { playlist: PlaylistSummary }) {
  const { toggle, isPlaying } = usePlaylistPlayback();
  return (
    <article className="media-card" data-playlist-id={p.id}>
      <CoverArt src={p.image_url} kind={p.kind} />
      {p.track_count > 0 && <PlayFab playing={isPlaying(p.id)} label={p.name} onClick={() => void toggle(p)} />}
      <div className="media-card-text">
        <Link className="media-card-title" to={`/playlists/${p.id}/`} title={p.name}>
          {p.name}
        </Link>
        <div className="media-card-sub" title={`${kindLabel(p.kind)} · ${playlistSubtitle(p)}`}>
          {playlistSubtitle(p)}
        </div>
      </div>
    </article>
  );
}

/** A single track; `onPlay` starts it when it isn't already in the player. */
export function TrackCard({ track, onPlay }: { track: Track; onPlay: (track: Track) => void }) {
  const { currentTrack, isPlaying, toggleIfCurrent } = usePlayer();
  const activate = () => {
    if (!toggleIfCurrent(track.id)) onPlay(track);
  };
  return (
    <article className="media-card">
      <CoverArt src={track.icon_url} kind={track.type} />
      <PlayFab playing={isPlaying && currentTrack?.id === track.id} label={track.name} onClick={activate} />
      <div className="media-card-text">
        <button type="button" className="media-card-title border-0 bg-transparent p-0 text-start" title={track.name} onClick={activate}>
          {track.name}
        </button>
        <div className="media-card-sub">
          {[track.artist, isSpoken(track.type) && formatLong(track.duration)].filter(Boolean).join(' · ')}
        </div>
      </div>
    </article>
  );
}

function ContinueProgress({ item, position }: { item: ContinueItem; position: number }) {
  const { track, book } = item;
  // For a book, `elapsed` counts the saved position in this chapter; use the
  // fresher one this device knows.
  const done = book ? book.elapsed - track.position + position : position;
  const total = book ? book.duration : track.duration;
  return (
    <>
      <div className="continue-sub text-wrap mb-2">
        {book && `Segment ${book.chapter} · `}
        {formatLong(total - done)} left
      </div>
      <Meter fraction={total > 0 ? done / total : 0} label={`Progress in ${item.playlist && book ? item.playlist.name : track.name}`} />
    </>
  );
}

function LiveContinueProgress({ item }: { item: ContinueItem }) {
  return <ContinueProgress item={item} position={useOwnPlayerTime().position} />;
}

/** The same book at the chapter in the player, which moves on while the page is open. */
function atChapter(item: ContinueItem, queue: readonly PlayableTrack[], index: number): ContinueItem {
  const sum = (tracks: readonly PlayableTrack[]) => tracks.reduce((total, t) => total + (t.duration || 0), 0);
  const track = { ...item.track, id: queue[index].id, position: 0 };
  return { ...item, track, book: { chapter: index + 1, chapter_count: queue.length, elapsed: sum(queue.slice(0, index)), duration: sum(queue) } };
}

/** Something part-way through: one tap carries on. */
export function ContinueCard({ item: saved }: { item: ContinueItem }) {
  // How far they are is about their own player, also while they listen along with a friend.
  const { currentTrack, playlist: loaded, isPlaying, ended, getPodcastPosition, queue, queueIndex, playingQueued } = useOwnPlayer();
  const { toggleIfCurrent, playTrack } = usePlayerActions();
  const playback = usePlaylistPlayback();
  const bookLoaded = saved.book && loaded && loaded.id === saved.playlist?.id && currentTrack && !ended && !playingQueued && queue[queueIndex];
  const item = bookLoaded ? atChapter(saved, queue, queueIndex) : saved;
  const { track, playlist, book } = item;
  const current = currentTrack?.id === track.id;
  const title = book && playlist ? playlist.name : track.name;
  let subtitle: ReactNode = track.artist;
  if (!book && playlist) subtitle = playlist.name;

  const activate = () => {
    if (!(book && ended) && toggleIfCurrent(track.id)) return;
    if (playlist) void playback.toggle(playlist, track.id);
    else playTrack(track);
  };

  return (
    <article className="continue-card">
      <CoverArt src={item.image_url} kind={track.type} />
      <div className="flex-grow-1 min-w-0">
        <div className="continue-title" title={title}>
          {playlist ? (
            <Link className="plain-link" to={`/playlists/${playlist.id}/`}>
              {title}
            </Link>
          ) : (
            title
          )}
        </div>
        {subtitle && <div className="continue-sub">{subtitle}</div>}
        {current ? (
          <LiveContinueProgress item={item} />
        ) : (
          <ContinueProgress item={item} position={getPodcastPosition(track.id, track.position, track.position_recorded_at_ms)} />
        )}
      </div>
      <PlayFab playing={current && isPlaying} label={title} onClick={activate} />
    </article>
  );
}
