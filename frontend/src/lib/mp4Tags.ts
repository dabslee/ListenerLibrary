// Reads the iTunes-style tags of an MP4 audio file (.m4b / .m4a) in the
// browser: title, album, artist and cover art. Only the box headers and the
// `moov` box are read (File.slice), so a 1 GB audiobook costs a few reads,
// not a full load.
//
// Layout: moov > udta > meta (a "full box": 4 bytes of version/flags before
// its children) > ilst > one box per tag (©nam, ©alb, ©ART, aART, covr), each
// holding a `data` box: 4-byte type (1 = UTF-8, 13 = JPEG, 14 = PNG), 4-byte
// locale, then the value.

export interface Mp4Tags {
  title?: string;
  album?: string;
  artist?: string;
  albumArtist?: string;
  cover?: Blob;
}

/** Biggest `moov` read into memory; real ones (with chapter lists) are a few MB. */
const MAX_MOOV_BYTES = 64 * 1024 * 1024;

interface Box {
  type: string;
  /** Offset of the box's payload (after its header). */
  start: number;
  /** Offset just past the box. */
  end: number;
}

function boxType(view: DataView, at: number): string {
  return String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
}

/** The boxes in view[from, to). Stops at anything malformed. */
function childBoxes(view: DataView, from: number, to: number): Box[] {
  const boxes: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = view.getUint32(at);
    const type = boxType(view, at + 4);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = Number(view.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) {
      size = to - at; // runs to the end of its parent
    }
    if (size < header || at + size > to) break;
    boxes.push({ type, start: at + header, end: at + size });
    at += size;
  }
  return boxes;
}

function child(view: DataView, parent: Box, type: string): Box | undefined {
  return childBoxes(view, parent.start, parent.end).find((b) => b.type === type);
}

/** Finds the top-level `moov` box by reading only box headers. */
async function findMoov(file: Blob): Promise<{ start: number; end: number } | null> {
  let at = 0;
  while (at + 8 <= file.size) {
    const head = new DataView(await file.slice(at, at + 16).arrayBuffer());
    if (head.byteLength < 8) return null;
    let size = head.getUint32(0);
    const type = boxType(head, 4);
    let header = 8;
    if (size === 1) {
      if (head.byteLength < 16) return null;
      size = Number(head.getBigUint64(8));
      header = 16;
    } else if (size === 0) {
      size = file.size - at;
    }
    if (size < header) return null;
    if (type === 'moov') return { start: at + header, end: Math.min(at + size, file.size) };
    at += size;
  }
  return null;
}

const decoder = new TextDecoder('utf-8');

/** The tags of an MP4 audio file; empty if it isn't one or has none. */
export async function readMp4Tags(file: Blob): Promise<Mp4Tags> {
  const moovRange = await findMoov(file);
  if (!moovRange || moovRange.end - moovRange.start > MAX_MOOV_BYTES) return {};
  const view = new DataView(await file.slice(moovRange.start, moovRange.end).arrayBuffer());
  const moov: Box = { type: 'moov', start: 0, end: view.byteLength };

  const udta = child(view, moov, 'udta');
  const meta = udta && child(view, udta, 'meta');
  if (!meta) return {};
  // Skip meta's version/flags; a few writers omit them, so look for ilst both ways.
  const ilst =
    child(view, { ...meta, start: meta.start + 4 }, 'ilst') ?? child(view, meta, 'ilst');
  if (!ilst) return {};

  const tags: Mp4Tags = {};
  for (const item of childBoxes(view, ilst.start, ilst.end)) {
    const data = child(view, item, 'data');
    if (!data || data.end - data.start < 8) continue;
    const kind = view.getUint32(data.start) & 0xffffff;
    const value = new Uint8Array(view.buffer, view.byteOffset + data.start + 8, data.end - data.start - 8);
    if (item.type === 'covr') {
      if (!tags.cover && value.length) {
        const type = kind === 14 ? 'image/png' : 'image/jpeg';
        tags.cover = new Blob([value.slice()], { type });
      }
      continue;
    }
    if (kind !== 1) continue;
    const text = decoder.decode(value).trim();
    if (!text) continue;
    switch (item.type) {
      case '\u00a9nam':
        tags.title = text;
        break;
      case '\u00a9alb':
        tags.album = text;
        break;
      case '\u00a9ART':
        tags.artist = text;
        break;
      case 'aART':
        tags.albumArtist = text;
        break;
    }
  }
  return tags;
}
