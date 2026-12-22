"""Splitting .m4b audiobooks into one audio file per chapter.

An m4b is an MP4 audio container with a chapter list. Uploading one as a
playlist turns each chapter into its own track. The audio is stream-copied
(no re-encode) into .m4a files, so splitting is fast and lossless, and the
pieces add up to roughly the size of the original.

Uses ffprobe/ffmpeg, which the Docker image already installs.
"""
import json
import logging
import os
import subprocess

FFPROBE = 'ffprobe'
FFMPEG = 'ffmpeg'


class M4BError(Exception):
    """The file couldn't be read or split."""


def is_m4b(filename):
    return filename.lower().endswith('.m4b')


def probe(path):
    """Return {'duration', 'artist', 'chapters': [{'title', 'start', 'end'}]}.

    A file without a chapter list comes back as a single chapter spanning the
    whole file.
    """
    try:
        result = subprocess.run(
            [FFPROBE, '-v', 'error', '-print_format', 'json',
             '-show_format', '-show_chapters', path],
            capture_output=True, check=True, timeout=120,
        )
        info = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        logging.warning('ffprobe could not read an upload: %s', e)
        raise M4BError('this file could not be read. It may be damaged, or not an audiobook.') from e

    fmt = info.get('format') or {}
    try:
        duration = float(fmt.get('duration') or 0)
    except ValueError:
        duration = 0.0
    tags = {k.lower(): v for k, v in (fmt.get('tags') or {}).items()}
    artist = tags.get('artist') or tags.get('album_artist') or None

    chapters = []
    for index, ch in enumerate(info.get('chapters') or [], start=1):
        try:
            start = float(ch['start_time'])
            end = float(ch['end_time'])
        except (KeyError, ValueError):
            continue
        if end <= start:
            continue
        title = ((ch.get('tags') or {}).get('title') or '').strip()
        chapters.append({'title': title or f'Chapter {index}', 'start': start, 'end': end})

    if not chapters:
        if duration <= 0:
            raise M4BError('the file has no audio duration')
        chapters = [{'title': None, 'start': 0.0, 'end': duration}]

    return {'duration': duration, 'artist': artist, 'chapters': chapters}


def split(path, chapters, out_dir):
    """Write one .m4a per chapter into out_dir; return their paths in order."""
    paths = []
    for index, ch in enumerate(chapters, start=1):
        out = os.path.join(out_dir, f'{index:04d}.m4a')
        cmd = [
            FFMPEG, '-v', 'error', '-nostdin', '-y',
            # Seeking on the input is fast; for audio every frame is a
            # keyframe so the cut lands on the chapter boundary.
            '-ss', f'{ch["start"]:.3f}', '-i', path,
            '-t', f'{ch["end"] - ch["start"]:.3f}',
            '-map', '0:a:0', '-c', 'copy',
            # Drop the source's chapter list/metadata from each piece, and put
            # the index at the front so browsers can start playback right away.
            '-map_chapters', '-1', '-map_metadata', '-1',
            '-movflags', '+faststart',
            out,
        ]
        try:
            subprocess.run(cmd, capture_output=True, check=True, timeout=600)
        except subprocess.CalledProcessError as e:
            detail = e.stderr.decode(errors='replace').strip().splitlines()[-1:] or ['ffmpeg failed']
            raise M4BError(f'could not split chapter {index}: {detail[0]}') from e
        except (OSError, subprocess.SubprocessError) as e:
            raise M4BError(f'could not split chapter {index} ({e})') from e
        paths.append(out)
    return paths
