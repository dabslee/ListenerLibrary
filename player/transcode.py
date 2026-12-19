"""Converting uploaded audio to the library's standard format.

Every upload is re-encoded to 48 kbps mono MP3 (32 kHz), the format the rest
of the library already uses: plenty for speech and about a third the size of a
typical upload. Conversion is slow on the production VM (one CPU core), so the
upload request only flags the track (Track.needs_transcode) and the
run_transcode_worker command converts it in the background. The original file
plays until then.

Uses ffprobe/ffmpeg, which the Docker image already installs.
"""
import json
import shutil
import subprocess

FFMPEG = 'ffmpeg'
FFPROBE = 'ffprobe'

TARGET_BITRATE = 48000
TARGET_ARGS = ['-ac', '1', '-ar', '32000', '-c:a', 'libmp3lame', '-b:a', '48k']
TARGET_EXTENSION = '.mp3'
# Generous: a long chapter of a long book converts in a few minutes on one core.
TIMEOUT_SECONDS = 3 * 60 * 60


class TranscodeError(Exception):
    pass


def probe(path):
    """Return {'codec', 'bit_rate', 'duration'} for the file's first audio stream."""
    try:
        result = subprocess.run(
            [FFPROBE, '-v', 'error', '-print_format', 'json', '-select_streams', 'a:0',
             '-show_entries', 'stream=codec_name,bit_rate:format=duration,bit_rate', path],
            capture_output=True, check=True, timeout=120,
        )
        info = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as e:
        raise TranscodeError(f'could not read the file ({e})') from e

    streams = info.get('streams') or []
    if not streams:
        raise TranscodeError('the file has no audio stream')
    stream, fmt = streams[0], info.get('format') or {}

    def number(*values):
        for value in values:
            try:
                return float(value)
            except (TypeError, ValueError):
                continue
        return 0.0

    return {
        'codec': stream.get('codec_name') or '',
        'bit_rate': number(stream.get('bit_rate'), fmt.get('bit_rate')),
        'duration': number(fmt.get('duration')),
    }


def already_converted(info):
    """True for an MP3 at or under the target bitrate: re-encoding it would
    only lose quality without saving space."""
    return info['codec'] == 'mp3' and 0 < info['bit_rate'] <= TARGET_BITRATE * 1.05


def convert(source_path, dest_path):
    """Encode source_path to the target format at dest_path."""
    # Lowest CPU priority, so streaming stays responsive while it runs.
    nice = ['nice', '-n', '19'] if shutil.which('nice') else []
    cmd = [
        *nice, FFMPEG, '-v', 'error', '-nostdin', '-y', '-i', source_path,
        '-map', '0:a:0', '-vn', '-map_metadata', '-1', '-map_chapters', '-1',
        *TARGET_ARGS, '-f', 'mp3', dest_path,
    ]
    try:
        subprocess.run(cmd, capture_output=True, check=True, timeout=TIMEOUT_SECONDS)
    except subprocess.CalledProcessError as e:
        detail = e.stderr.decode(errors='replace').strip().splitlines()[-1:] or ['ffmpeg failed']
        raise TranscodeError(detail[0]) from e
    except (OSError, subprocess.SubprocessError) as e:
        raise TranscodeError(str(e)) from e
