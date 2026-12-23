// The button that leads back after a jump (jumpBack.ts): below the header of
// the full-screen player, and above the player bar while that is closed.

import { useEffect, useRef, useState } from 'react';
import { formatTime } from '../lib/format';
import { usePlayer } from './context';
import { endJumpBack, OFFER_MS, useJumpBack, type JumpBackOffer } from './jumpBack';

function Offer({ offer, track, onBack }: { offer: JumpBackOffer; /** Its name, when another one plays now. */ track?: string; onBack: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  /** What had the focus before one of the buttons did. */
  const before = useRef<HTMLElement | null>(null);
  const held = over || focused;

  // Its time starts over when it is offered again (`offer` is new then).
  useEffect(() => {
    if (held) return;
    const timer = window.setTimeout(() => endJumpBack(), OFFER_MS);
    return () => window.clearTimeout(timer);
  }, [offer, held]);

  const end = () => {
    if (ref.current?.contains(document.activeElement)) {
      const to = before.current?.isConnected ? before.current : document.querySelector<HTMLElement>('main');
      to?.focus({ preventScroll: true });
    }
    endJumpBack();
  };

  const { point } = offer;
  return (
    <div
      ref={ref}
      className="jump-back-offer"
      onPointerEnter={() => setOver(true)}
      onPointerLeave={() => setOver(false)}
      onFocus={(e) => {
        if (e.currentTarget.contains(e.relatedTarget)) return;
        before.current = e.relatedTarget as HTMLElement | null;
        setFocused(true);
      }}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setFocused(false)}
    >
      <button
        type="button"
        className="jump-back-go"
        onClick={() => {
          end();
          onBack();
        }}
      >
        <i className="fas fa-arrow-rotate-left" aria-hidden="true"></i>
        <span className="text-truncate">Back to {point.kind === 'page' ? point.label : (track ?? formatTime(point.position))}</span>
        {point.kind === 'audio' && track && <span className="flex-shrink-0">· {formatTime(point.position)}</span>}
      </button>
      <button type="button" className="icon-btn" title="Dismiss" aria-label="Dismiss" onClick={end}>
        <i className="fas fa-xmark" aria-hidden="true"></i>
      </button>
    </div>
  );
}

/** The button that leads back after a jump. */
export default function JumpBackButton() {
  const offer = useJumpBack();
  const { currentTrack, playlist, queue, isPlaying, seek, jumpTo } = usePlayer();
  const point = offer?.point;
  const audio = point?.kind === 'audio' ? point : null;
  const here = !!audio && audio.trackId === currentTrack?.id;
  const index = audio && !here && playlist ? queue.findIndex((t) => t.id === audio.trackId) : -1;
  // Something else was started.
  const lost = !!audio && !here && index < 0;
  useEffect(() => {
    if (lost) endJumpBack('audio');
  }, [lost]);

  const back = () => {
    if (point?.kind === 'page') point.go();
    else if (audio && here) seek(audio.position);
    // Not by starting the playlist again: that would shuffle it anew. What is paused stays so.
    else if (audio) jumpTo(index, 'queue', { position: audio.position, exactPosition: true, autoplay: isPlaying });
  };
  return (
    // Always there, so that a screen reader says what comes into it.
    <div className="jump-back" role="status">
      {offer && !lost && <Offer offer={offer} track={index < 0 ? undefined : queue[index].name} onBack={back} />}
    </div>
  );
}
