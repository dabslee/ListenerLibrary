"""Audio file types accepted for upload and the Content-Type each is streamed
with.

Uploads are checked against this list (player/forms.py, api.upload_playlist),
and /track/<id>/stream/ only ever sends one of these audio types, or
application/octet-stream for anything else (files stored before the check
existed). A file that is really HTML or SVG must never be served same-origin
with a type a browser would render, or its script would run with the
victim's session (and could drive the JSON API with the csrftoken cookie).
The map is explicit rather than mimetypes.guess_type, which also knows
text/html and depends on the host's mime database.
"""
import os

AUDIO_CONTENT_TYPES = {
    '.mp3': 'audio/mpeg',
    '.mpga': 'audio/mpeg',
    '.m4a': 'audio/mp4',
    '.m4b': 'audio/mp4',
    '.mp4': 'audio/mp4',
    '.aac': 'audio/aac',
    '.wav': 'audio/wav',
    '.ogg': 'audio/ogg',
    '.oga': 'audio/ogg',
    '.opus': 'audio/ogg',
    '.flac': 'audio/flac',
    '.webm': 'audio/webm',
    '.weba': 'audio/webm',
    '.aif': 'audio/aiff',
    '.aiff': 'audio/aiff',
    '.wma': 'audio/x-ms-wma',
    '.amr': 'audio/amr',
    '.3gp': 'audio/3gpp',
    '.caf': 'audio/x-caf',
    '.mka': 'audio/x-matroska',
}

FALLBACK_CONTENT_TYPE = 'application/octet-stream'


def _extension(name):
    return os.path.splitext(name or '')[1].lower()


def is_audio_filename(name):
    return _extension(name) in AUDIO_CONTENT_TYPES


def audio_content_type(name):
    """The Content-Type to stream a stored file with: its audio type, or
    application/octet-stream (never a renderable type)."""
    return AUDIO_CONTENT_TYPES.get(_extension(name), FALLBACK_CONTENT_TYPE)


def unsupported_audio_message(name):
    allowed = ', '.join(sorted(ext.lstrip('.') for ext in AUDIO_CONTENT_TYPES))
    return f'"{os.path.basename(name)}" is not a supported audio file. Supported types: {allowed}.'
