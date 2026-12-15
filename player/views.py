"""File responses that stay server-rendered: audio streaming and download,
and transcript export. Every page is now the React SPA (player/spa.py) backed
by the JSON API (player/api.py)."""
import mimetypes
import os
import re
from urllib.parse import quote

from django.conf import settings
from django.contrib.auth.decorators import login_required
from django.http import FileResponse, HttpResponse, StreamingHttpResponse
from django.shortcuts import get_object_or_404

from .models import Track, Transcript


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
    response['Content-Disposition'] = f'attachment; filename="{track.name}.srt"'
    return response


@login_required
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


@login_required
def stream_track(request, track_id):
    # The owner can stream any of their tracks; accessors can stream tracks
    # that belong to a playlist they have been granted access to.
    track = get_object_or_404(Track.objects.accessible_by(request.user), pk=track_id)
    path = track.file.path
    content_type, _ = mimetypes.guess_type(path)
    content_type = content_type or 'application/octet-stream'

    accel_prefix = settings.MEDIA_ACCEL_REDIRECT_PREFIX
    if accel_prefix:
        # nginx serves the file (with Range support) from an internal location.
        response = HttpResponse(content_type=content_type)
        response['X-Accel-Redirect'] = accel_prefix + quote(track.file.name)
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
    return response
