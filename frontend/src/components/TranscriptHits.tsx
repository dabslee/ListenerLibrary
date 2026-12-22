import type { TranscriptSearchHit } from '../api/types';
import { formatTime } from '../lib/format';
import { highlightText } from '../lib/highlight';
import CoverArt from './CoverArt';

/** Transcript search results: each one plays from where the words are spoken. */
export default function TranscriptHits({
  hits,
  query,
  onPick,
}: {
  hits: TranscriptSearchHit[];
  query: string;
  onPick: (hit: TranscriptSearchHit) => void;
}) {
  return (
    <ul className="queue-list m-0">
      {hits.map((hit, i) => (
        <li key={`${hit.track.id}-${hit.playlist?.id ?? ''}-${hit.start_time}-${i}`} className="queue-row">
          <button type="button" className="align-items-start" onClick={() => onPick(hit)}>
            <CoverArt src={hit.track.icon_url} kind={hit.track.type} size={40} />
            <span className="flex-grow-1 min-w-0">
              <span className="d-flex justify-content-between gap-2">
                <span className="track-name">{hit.track.name}</span>
                <span className="text-primary small fw-semibold tabular flex-shrink-0">
                  <i className="fas fa-play me-1" aria-hidden="true"></i>
                  {formatTime(hit.start_time)}
                </span>
              </span>
              {hit.playlist && <span className="track-sub d-block text-truncate">{hit.playlist.name}</span>}
              <span className="d-block small text-muted">{highlightText(hit.text, query)}</span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}
