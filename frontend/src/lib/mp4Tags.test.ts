import { describe, expect, it } from 'vitest';
import { readMp4Tags } from './mp4Tags';

// Builds MP4 boxes: [size][type][payload].
function box(type: string, ...payload: Uint8Array[]): Uint8Array {
  const body = concat(...payload);
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
  out.set(body, 8);
  return out;
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n);
  return out;
}

function tag(type: string, kind: number, value: Uint8Array): Uint8Array {
  return box(type, box('data', u32(kind), u32(0), value));
}

const text = (s: string) => new TextEncoder().encode(s);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);

function m4b(ilstItems: Uint8Array[], { moovFirst = false, mdatSize = 5000 } = {}): File {
  const ilst = box('ilst', ...ilstItems);
  const meta = box('meta', u32(0), box('hdlr', new Uint8Array(25)), ilst);
  const moov = box('moov', box('mvhd', new Uint8Array(100)), box('udta', meta));
  const ftyp = box('ftyp', text('M4B '), u32(0));
  const mdat = box('mdat', new Uint8Array(mdatSize));
  const parts = moovFirst ? [ftyp, moov, mdat] : [ftyp, mdat, moov];
  return new File(parts as BlobPart[], 'book.m4b');
}

describe('readMp4Tags', () => {
  it('reads title, album, artists and cover art, with moov after the audio', async () => {
    const tags = await readMp4Tags(
      m4b([
        tag('\u00a9nam', 1, text('The Way of Kings')),
        tag('\u00a9alb', 1, text('Stormlight 1')),
        tag('\u00a9ART', 1, text('Brandon Sanderson')),
        tag('aART', 1, text('Michael Kramer')),
        tag('covr', 13, JPEG),
      ]),
    );
    expect(tags).toMatchObject({
      title: 'The Way of Kings',
      album: 'Stormlight 1',
      artist: 'Brandon Sanderson',
      albumArtist: 'Michael Kramer',
    });
    expect(tags.cover?.type).toBe('image/jpeg');
    expect(new Uint8Array(await tags.cover!.arrayBuffer())).toEqual(JPEG);
  });

  it('reads moov placed before the audio, and PNG covers', async () => {
    const tags = await readMp4Tags(m4b([tag('covr', 14, JPEG), tag('\u00a9nam', 1, text('X'))], { moovFirst: true }));
    expect(tags.title).toBe('X');
    expect(tags.cover?.type).toBe('image/png');
  });

  it('returns nothing for files that are not MP4 or have no tags', async () => {
    expect(await readMp4Tags(new File([text('ID3 not an mp4 at all')], 'a.mp3'))).toEqual({});
    expect(await readMp4Tags(new File([], 'empty.m4b'))).toEqual({});
    expect(await readMp4Tags(m4b([]))).toEqual({});
  });

  it('ignores non-text values in text tags and blank text', async () => {
    const tags = await readMp4Tags(m4b([tag('\u00a9nam', 21, u32(7)), tag('\u00a9ART', 1, text('   '))]));
    expect(tags).toEqual({});
  });
});
