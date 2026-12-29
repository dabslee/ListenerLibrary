// The controls around the page in the e-reader: a header and the audio's
// controls, which come and go, and the line at the bottom, which stays.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { usePlayer } from '../player/context';
import { useGuest } from '../sessions/context';
import { RemoteDeviceNote, SleepButton, SpeedSelect, Transport } from '../player/Controls';
import { SessionNote } from '../sessions/SessionStrip';

export type PanelName = 'contents' | 'search' | 'notebook' | 'settings';

function HeaderButton({ icon, label, title = label, children, ...rest }: { icon?: string; label: string; title?: string; children?: ReactNode } & React.ComponentProps<'button'>) {
  return (
    <button type="button" className="icon-btn" title={title} aria-label={label} {...rest}>
      {icon ? <i className={`fas ${icon}`} aria-hidden="true"></i> : children}
    </button>
  );
}

export function ReaderHeader({
  title,
  chapter,
  open,
  onOpen,
  onClose,
  onLeave,
}: {
  title: string;
  chapter: string;
  open: PanelName | null;
  onOpen: (panel: PanelName) => void;
  onClose: () => void;
  onLeave: () => void;
}) {
  const panelButton = (name: PanelName, label: string, icon?: string, text?: ReactNode) => (
    <HeaderButton icon={icon} label={label} aria-expanded={open === name} data-panel={name} onClick={() => onOpen(name)}>
      {text}
    </HeaderButton>
  );
  return (
    <header className="reader-header">
      <HeaderButton id="close-player-btn" icon="fa-chevron-down" title="Close" label="Close the full-screen player" onClick={onClose} />
      <div className="reader-title">
        <h1 title={title}>{title}</h1>
        {chapter && <div title={chapter}>{chapter}</div>}
      </div>
      <div className="reader-tools" role="group" aria-label="Book">
        {panelButton('search', 'Search the book', 'fa-magnifying-glass')}
        {panelButton('contents', 'Contents', 'fa-list-ul')}
        {panelButton('notebook', 'Highlights, notes and bookmarks', 'fa-highlighter')}
        {panelButton('settings', 'Text settings', undefined, <span className="reader-aa">Aa</span>)}
      </div>
      <HeaderButton icon="fa-headphones" label="Back to the player" onClick={onLeave} />
    </header>
  );
}

export function BookmarkRibbon({ on, disabled, onToggle }: { on: boolean; disabled: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      className={`icon-btn reader-ribbon${on ? ' on' : ''}`}
      aria-pressed={on}
      aria-label="Bookmark this page"
      title={on ? 'Remove the bookmark' : 'Bookmark this page'}
      disabled={disabled}
      onClick={onToggle}
    >
      <i className={`${on ? 'fas' : 'far'} fa-bookmark`} aria-hidden="true"></i>
    </button>
  );
}

/** Where in the book the reader is, to drag to another place. The page goes along; the audio follows when it is let go. */
export function BookSlider({
  fraction,
  disabled,
  describe,
  timeLeft,
  onDrag,
  onDrop,
  onCancel,
  onTurn,
}: {
  fraction: number;
  disabled: boolean;
  /** What is at a fraction of the book. */
  describe: (fraction: number) => string;
  /** From there to the end of the book. */
  timeLeft: (fraction: number) => string;
  onDrag: (fraction: number) => void;
  onDrop: (fraction: number) => void;
  onCancel: () => void;
  onTurn: (step: 1 | -1) => void;
}) {
  const [dragged, setDragged] = useState<number | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  /** The same as `dragged`: it can be let go before that is rendered. */
  const at = useRef<number | null>(null);
  const drop = useRef(onDrop);
  useLayoutEffect(() => {
    drop.current = onDrop;
  });
  const commit = useCallback(() => {
    const to = at.current;
    if (to === null) return;
    at.current = null;
    setDragged(null);
    drop.current(to);
  }, []);
  // React's onChange is the native "input" event; "change" is the release.
  // There is none when it is let go where it was.
  useEffect(() => {
    const input = inputRef.current;
    input?.addEventListener('change', commit);
    return () => input?.removeEventListener('change', commit);
  }, [commit]);
  const shown = dragged ?? fraction;
  const text = describe(shown);
  return (
    <div className="reader-slider">
      <span className="time-label" aria-hidden="true">
        {disabled ? '' : `${Math.floor(shown * 100 + 1e-6)}%`}
      </span>
      <input
        ref={inputRef}
        type="range"
        className="slider"
        style={{ '--fill': `${shown * 100}%` } as CSSProperties}
        min={0}
        max={1}
        step="any"
        value={shown}
        disabled={disabled}
        onChange={(e) => {
          // React calls this for the release, too, when the browser rounded
          // the value it was given: that would begin another drag.
          if (e.nativeEvent.type === 'change') return;
          at.current = Number(e.target.value);
          setDragged(at.current);
          onDrag(at.current);
        }}
        onPointerUp={commit}
        onBlur={commit}
        onPointerCancel={() => {
          if (at.current === null) return;
          at.current = null;
          setDragged(null);
          onCancel();
        }}
        onKeyDown={(e) => {
          const step = ({ ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 } as const)[e.key as 'ArrowLeft'];
          if (!step) return;
          e.preventDefault();
          onTurn(step);
        }}
        aria-label="Place in the book"
        aria-valuetext={text}
      />
      <span className="time-label" title="Time left in the book">
        {timeLeft(shown)}
      </span>
      <output className={dragged === null ? 'visually-hidden' : 'reader-slider-label'} aria-hidden="true">
        {text}
      </output>
    </div>
  );
}

export function ReaderControls({ children }: { children: ReactNode }) {
  return (
    <div className="reader-controls" role="group" aria-label="Controls">
      {children}
      <RemoteDeviceNote />
      <SessionNote />
      <div className="reader-transport">
        <SpeedSelect />
        <Transport />
        <SleepButton />
      </div>
    </div>
  );
}

/** The two ways back together, for a page that isn't the one being read. */
export function AudioButtons({ onBack, onPlayHere }: { onBack?: () => void; onPlayHere?: () => void }) {
  if (!onBack && !onPlayHere) return null;
  return (
    <div className="reader-audio-buttons">
      {onBack && (
        <button type="button" className="btn btn-sm btn-secondary" onClick={onBack}>
          Back to the audio
        </button>
      )}
      {onPlayHere && (
        <button type="button" className="btn btn-sm btn-secondary" onClick={onPlayHere}>
          Play from here
        </button>
      )}
    </div>
  );
}

export function ReaderFooter({ info, percent, onNextInfo, children }: { info: string; percent: number | null; onNextInfo: () => void; children?: ReactNode }) {
  const { currentTrack, isPlaying, togglePlay } = usePlayer();
  // Only for going on when the browser stopped the sound of a shared session.
  const waits = useGuest()?.blocked;
  return (
    <div className="reader-footer">
      <button
        type="button"
        className="icon-btn icon-btn-sm"
        title={isPlaying ? 'Pause' : 'Play'}
        aria-label={isPlaying ? 'Pause' : 'Play'}
        disabled={!currentTrack || waits === false}
        // After a click with the mouse Space goes on playing and pausing, rather than pressing this.
        onClick={(e) => {
          togglePlay();
          if (e.detail > 0) e.currentTarget.blur();
        }}
      >
        <i className={isPlaying ? 'fas fa-pause' : 'fas fa-play'} aria-hidden="true"></i>
      </button>
      {children}
      <button type="button" className="reader-info tabular" title="Show something else here" onClick={onNextInfo}>
        {info || <span className="visually-hidden">Show the page</span>}
      </button>
      <span className="reader-percent tabular">{percent === null ? '' : `${percent}%`}</span>
    </div>
  );
}
