// What the parts of the e-reader pass each other.

import type { EbookPoint } from '../api/types';

/**
 * A place in the book. Pages with only a picture have no sentences, so it says
 * which document, too; `sentence` is then the first one after it.
 */
export interface Place {
  document: number;
  sentence: number;
}

/** What is selected in the text. */
export interface TextSelection {
  start: EbookPoint;
  end: EbookPoint;
  text: string;
  /** Where it is on the screen (viewport coordinates), for what is shown next to it. */
  rect: { top: number; bottom: number; left: number; right: number };
  /** With a finger or the mouse, so the focus can stay in the page. */
  byPointer?: boolean;
}

/** What a panel that leads elsewhere in the book calls: `sentence` is marked for a moment when given. */
export type GoTo = (place: Place, options?: { flash?: number }) => void;
