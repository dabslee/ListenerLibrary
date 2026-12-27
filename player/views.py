"""File responses that stay server-rendered: audio streaming and download,
and export of transcripts and books. Every page is now the React SPA (player/spa.py) backed
by the JSON API (player/api.py)."""
import os
import re
import unicodedata
from functools import wraps
from urllib.parse import quote

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.http import FileResponse, HttpResponse, StreamingHttpResponse
from django.shortcuts import get_object_or_404
from django.utils.http import content_disposition_header

from .media_types import audio_content_type
from .models import Ebook, Track, Transcript
from .shared_sessions import hearable_tracks

# Headers for audio responses. Opened directly (not through <audio>), the
# file must never be rendered as a page of this origin: nosniff stops content
# sniffing, and a sandboxed CSP keeps any document it might become script-free
# and in an opaque origin. nginx only carries a few headers (Content-Type,
# Content-Disposition, Cache-Control, ...) through X-Accel-Redirect, so its
# internal /protected-media/ location should add these too (see README).
AUDIO_SECURITY_HEADERS = {
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox',
}


def login_required_or_401(view):
    """login_required, except that a logged-out request the browser marks as
    not being a page navigation (Sec-Fetch-Mode is cors, no-cors, ...: an
    <audio> element, or the offline download's fetch) gets a plain 401
    instead of a redirect to the login page. A redirect would hand those
    callers an HTML page where they expect audio. Browsers that send no
    Sec-Fetch-Mode keep the redirect."""
    redirecting = login_required(view)

    @wraps(view)
    def wrapper(request, *args, **kwargs):
        mode = request.headers.get('Sec-Fetch-Mode')
        if not request.user.is_authenticated and mode and mode != 'navigate':
            return HttpResponse('Authentication required.', status=401, content_type='text/plain')
        return redirecting(request, *args, **kwargs)
    return wrapper


def _attachment(filename):
    """Content-Disposition for a download. Escapes quotes and encodes non-ASCII
    (RFC 5987); line breaks and other control characters, which a book's title
    or a name stored before names were validated can have, would make the
    header invalid."""
    filename = ''.join(ch for ch in ' '.join(filename.split()) if unicodedata.category(ch) not in ('Cc', 'Cs'))
    return content_disposition_header(as_attachment=True, filename=filename)


@login_required
def export_transcript(request, track_id):
    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    try:
        transcript = track.transcript
    except Transcript.DoesNotExist:
        return HttpResponse("Transcript not found.", status=404)

    if transcript.status != 'completed' or not transcript.content:
        return HttpResponse("Transcript not available for export.", status=400)

    response = HttpResponse(transcript.content, content_type='application/x-subrip')
    response['Content-Disposition'] = _attachment(f'{track.name}.srt')
    return response


@login_required
def download_ebook(request, ebook_id):
    """The EPUB as it was uploaded, for its owner, like the other downloads."""
    ebook = get_object_or_404(Ebook.objects.select_related('playlist'), pk=ebook_id, playlist__owner=request.user)
    response = FileResponse(ebook.file.open('rb'), content_type='application/epub+zip')
    # The stored name is a random one.
    response['Content-Disposition'] = _attachment(f'{ebook.title or ebook.playlist.name}.epub')
    return response


@login_required_or_401
def download_track(request, track_id):
    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    return FileResponse(track.file, as_attachment=True, filename=track.file.name)


range_re = re.compile(r'bytes\s*=\s*(\d+)\s*-\s*(\d*)', re.I)


class RangeFileWrapper:
    def __init__(self, filelike, blksize=8192, offset=0, length=None):
        self.filelike = filelike
        self.filelike.seek(offset, os.SEEK_SET)
        self.remaining = length
        self.blksize = blksize

    def __iter__(self):
        return self

    def __next__(self):
        if self.remaining is None:
            data = self.filelike.read(self.blksize)
            if data:
                return data
            raise StopIteration()
        else:
            if self.remaining <= 0:
                raise StopIteration()
            data = self.filelike.read(min(self.remaining, self.blksize))
            if not data:
                raise StopIteration()
            self.remaining -= len(data)
            return data

    def close(self):
        # Django calls close() on streaming_content when the response ends
        # (or the client disconnects), releasing the file handle promptly.
        self.filelike.close()


@login_required_or_401
def stream_track(request, track_id):
    # The owner can stream any of their tracks; accessors can stream tracks
    # that belong to a playlist they have been granted access to, and whoever
    # is in a shared session what plays there.
    track = get_object_or_404(hearable_tracks(request.user), pk=track_id)
    path = track.file.path
    # Only ever an audio type or application/octet-stream: an uploaded .html
    # or .svg must not be served as a renderable page of this origin.
    content_type = audio_content_type(track.file.name)

    accel_prefix = settings.MEDIA_ACCEL_REDIRECT_PREFIX
    if accel_prefix:
        # nginx serves the file (with Range support) from an internal location.
        response = HttpResponse(content_type=content_type)
        response['X-Accel-Redirect'] = accel_prefix + quote(track.file.name)
        for header, value in AUDIO_SECURITY_HEADERS.items():
            response[header] = value
        return response

    size = os.path.getsize(path)
    range_header = request.META.get('HTTP_RANGE', '').strip()
    range_match = range_re.match(range_header)

    if range_match:
        first_byte, last_byte = range_match.groups()
        first_byte = int(first_byte) if first_byte else 0
        last_byte = int(last_byte) if last_byte else size - 1
        if last_byte >= size:
            last_byte = size - 1
        length = last_byte - first_byte + 1

        # Use the custom RangeFileWrapper for ranged requests
        f = open(path, 'rb')
        response = StreamingHttpResponse(RangeFileWrapper(f, offset=first_byte, length=length), status=206, content_type=content_type)
        response['Content-Length'] = str(length)
        response['Content-Range'] = f'bytes {first_byte}-{last_byte}/{size}'
    else:
        # Use StreamingHttpResponse for non-range requests as well for consistency
        response = StreamingHttpResponse(open(path, 'rb'), content_type=content_type)
        response['Content-Length'] = str(size)

    response['Accept-Ranges'] = 'bytes'
    for header, value in AUDIO_SECURITY_HEADERS.items():
        response[header] = value
    return response
