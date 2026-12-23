"""Keeps a book lined up with the tracks of its playlist.

Lining up needs the tracks' transcripts, which can take hours to make and may
be replaced later, and playlists change. The transcription worker lines up
what it has transcribed. Anything else that is missing is done by whoever asks
for the book first (refresh), and the result is stored for everyone after.
"""
import logging
import time

import pysrt
from django.db import transaction

from . import booknotes, epub
from .align import BookIndex, align
from .models import Ebook, EbookContent, EbookSync, PlaylistItem, Track, Transcript

# How long one request goes on lining up tracks. Those left are done by the
# next one: the pages that show a book ask again while it has any.
MAX_SECONDS = 5

logger = logging.getLogger(__name__)


def _segments(srt):
    return [(sub.start.ordinal / 1000.0, sub.end.ordinal / 1000.0, sub.text) for sub in pysrt.from_string(srt)]


def _is_current(ebook):
    return EbookContent.objects.filter(pk=ebook.pk, data__has_key='contents').exists()


def current_content(ebook):
    """The book's EbookContent.data. A book stored by an older version (without
    'contents') is read again from its file first. None when it was deleted."""
    content = EbookContent.objects.filter(pk=ebook.pk).values_list('data', flat=True).first()
    if content is None or 'contents' in content:
        return content
    files = None
    try:
        with ebook.file.open('rb') as f:
            book = epub.parse_epub(f)
        new, files = book['content'], book['files']
    except OSError as e:  # the file can't be reached now
        logger.warning('Book %s could not be opened: %s', ebook.pk, e)
        return content
    except epub.EpubError as e:
        # It won't do so another time either, and trying takes long.
        logger.warning('Book %s could not be read again: %s', ebook.pk, e)
        new = {**content, 'contents': []}
    with transaction.atomic():
        locked = Ebook.objects.select_for_update().filter(pk=ebook.pk).first()
        if locked is None:
            return None
        if files is not None:
            ebook.files = files
        if _is_current(ebook):  # someone else asked for it at the same time
            return new
        if booknotes.sentences_of(new) != booknotes.sentences_of(content):
            booknotes.keep(locked, booknotes.moved(locked, new))
            locked.syncs.all().delete()
        EbookContent.objects.filter(pk=ebook.pk).update(data=new)
        Ebook.objects.filter(pk=ebook.pk).update(files=ebook.files)
    return new


def refresh(ebook):
    """Line up the tracks whose transcript is new or was changed."""
    transcripts = dict(
        Transcript.objects.filter(status='completed', track__playlistitem__playlist=ebook.playlist_id)
        .values_list('track_id', 'updated_at')
    )
    done = dict(ebook.syncs.values_list('track_id', 'transcript_updated_at'))
    stale = [track_id for track_id, updated_at in transcripts.items() if done.get(track_id) != updated_at]
    if not stale:
        return
    content = EbookContent.objects.filter(pk=ebook.pk).values_list('data', flat=True).first()
    if content is None:  # replaced meanwhile
        return
    book = BookIndex(content)
    started = time.monotonic()
    for track_id in stale:
        transcript = Transcript.objects.filter(track=track_id, status='completed').values('content', 'updated_at').first()
        if transcript is None:
            continue
        cues = align(book, _segments(transcript['content']))
        with transaction.atomic():
            # Either may have been deleted meanwhile.
            if Ebook.objects.select_for_update().filter(pk=ebook.pk).first() is None:
                return
            # Read again meanwhile, so the sentences may have other numbers.
            if 'contents' not in content and _is_current(ebook):
                return
            if Track.objects.select_for_update().filter(pk=track_id).first():
                EbookSync.objects.update_or_create(ebook=ebook, track_id=track_id, defaults={
                    'cues': cues, 'transcript_updated_at': transcript['updated_at'],
                })
        if time.monotonic() - started >= MAX_SECONDS:
            return


def request_transcripts(playlist):
    """Queue the owner's tracks without a usable transcript for transcription.
    Returns how many."""
    tracks = list(
        Track.objects.filter(owner=playlist.owner_id, playlistitem__playlist=playlist)
        .exclude(transcript__status__in=('pending', 'processing', 'completed'))
        .order_by('playlistitem__order', 'playlistitem__id')
    )
    for track in tracks:
        Transcript.objects.update_or_create(track=track, defaults={'status': 'pending', 'error_message': None})
    return len(tracks)


def tracks_added(playlist):
    """Queue the transcripts of tracks new to a playlist with a book. Those
    that failed or were canceled stay so until the owner asks for them."""
    if not Ebook.objects.filter(playlist=playlist).exists():
        return
    new = Track.objects.filter(owner=playlist.owner_id, playlistitem__playlist=playlist, transcript__isnull=True)
    for track in new.order_by('playlistitem__order', 'playlistitem__id'):
        Transcript.objects.get_or_create(track=track, defaults={'status': 'pending', 'content': ''})


def track_statuses(ebook):
    """[(track id, status)] in the playlist's order:

    'ready'      lined up
    'unmatched'  has a transcript, but isn't from this book
    'aligning'   has a transcript that is about to be lined up
    'waiting'    being transcribed, or about to be
    'missing'    has no transcript, or making it failed
    """
    # A transcript that is being made again leaves the old times in use.
    synced = {track_id: bool(cues) for track_id, cues in ebook.syncs.values_list('track_id', 'cues')}
    statuses = []
    for track_id, status in (
        PlaylistItem.objects.filter(playlist=ebook.playlist_id).order_by('order', 'id')
        .values_list('track_id', 'track__transcript__status')
    ):
        if synced.get(track_id):
            statuses.append((track_id, 'ready'))
        elif status in ('pending', 'processing'):
            statuses.append((track_id, 'waiting'))
        elif track_id in synced:
            statuses.append((track_id, 'unmatched'))
        else:
            statuses.append((track_id, 'aligning' if status == 'completed' else 'missing'))
    return statuses
