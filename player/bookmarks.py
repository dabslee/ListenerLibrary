"""Bookmarks of both kinds in one list: those of the audio (Bookmark) and those
made in an e-reader (EbookAnnotation). Each stays what it is; the sentences a
track is lined up with say where the one is in the other's terms.
"""
from bisect import bisect_left, bisect_right

from .models import Bookmark, Ebook, EbookAnnotation, EbookContent, Playlist, PlaylistItem
from .serializers import accessible_playlist_ids, accessible_track_ids, bookmark_dto, finite, playlist_ref

# A page can begin with what isn't read out (a chapter's number): how many
# sentences further the audio may start.
NEARBY = 10


class BookPlaces:
    """The places in one book."""

    def __init__(self, ebook, tracks, chapters):
        self.tracks = tracks  # {track id: name}, in the playlist's order
        self.chapters = chapters  # the first sentence of each
        self.order = {track_id: at for at, track_id in enumerate(tracks)}
        cues = dict(ebook.syncs.values_list('track_id', 'cues'))
        self.cues = {track_id: cues[track_id] for track_id in tracks if cues.get(track_id)}
        starts = {}  # sentence -> (track id, seconds), the first when two tracks have it
        for track_id, track_cues in self.cues.items():
            for sentence, start in track_cues:
                starts.setdefault(sentence, (track_id, start))
        self.starts = sorted(starts.items())

    def audio_at(self, sentence):
        """(track id, seconds) to play a sentence from; (None, None) while its chapter isn't lined up."""
        at = bisect_left(self.starts, sentence, key=lambda item: item[0])
        if at == len(self.starts):
            return None, None
        found, place = self.starts[at]
        # Not in the next chapter, which may be another track.
        is_same_chapter = bisect_right(self.chapters, sentence) == bisect_right(self.chapters, found)
        return place if found - sentence <= NEARBY and is_same_chapter else (None, None)

    def place_of(self, track_id, position):
        """What to sort a time in a track by, among sentences. In a chapter that
        isn't lined up it comes after the last one before it that is."""
        at = self.order[track_id]
        if track_id in self.cues:
            cues = self.cues[track_id]
            return cues[max(0, bisect_right(cues, position, key=lambda cue: cue[1]) - 1)][0], 0, at, position
        before = [self.cues[t][-1][0] for t, order in self.order.items() if order < at and t in self.cues]
        return max(before, default=-1), float('inf'), at, position


def grouped(user):
    """{'bookmarks': those that are in no book, by name, 'books': [{'ebook_id',
    'playlist', 'bookmarks': both kinds, in the book's order}]}. Only what the
    user can still reach."""
    audio = list(Bookmark.objects.filter(user=user).select_related('track', 'playlist').order_by('name', 'id'))
    track_ids = accessible_track_ids(user, [b.track_id for b in audio])
    playlist_ids = accessible_playlist_ids(user, [b.playlist_id for b in audio])

    playlists = Playlist.objects.accessible_by(user)
    marks = {}  # ebook id -> its bookmarks
    for mark in EbookAnnotation.objects.filter(user=user, kind='bookmark', ebook__playlist__in=playlists):
        marks.setdefault(mark.ebook_id, []).append(mark)
    with_audio = PlaylistItem.objects.filter(track__in=track_ids).values('playlist_id')
    ebooks = {
        e.id: e for e in (
            Ebook.objects.filter(pk__in=marks) | Ebook.objects.filter(playlist__in=playlists).filter(playlist__in=with_audio)
        ).select_related('playlist').order_by('playlist__name', 'id')
    }
    tracks = {e.playlist_id: {} for e in ebooks.values()}
    for playlist_id, track_id, name in (
        PlaylistItem.objects.filter(playlist__in=tracks).order_by('order', 'id').values_list('playlist_id', 'track_id', 'track__name')
    ):
        tracks[playlist_id].setdefault(track_id, name)

    # Only this part of the book, which is large.
    chapters = dict(EbookContent.objects.filter(pk__in=ebooks).values_list('pk', 'data__chapters'))

    def ebook_of(bookmark):
        """The book it is in: of the playlist it was made in, else as when a
        track is played on its own (api.track_ebook_sync)."""
        if bookmark.track_id not in track_ids:
            return None
        having = [e for e in ebooks.values() if bookmark.track_id in tracks[e.playlist_id]]
        return min(having, default=None, key=lambda e: (
            e.playlist_id != bookmark.playlist_id, e.playlist.owner_id != user.id, e.id,
        ))

    loose, in_book = [], {}
    for bookmark in audio:
        ebook = ebook_of(bookmark)
        if ebook is None:
            loose.append(bookmark)
        else:
            in_book.setdefault(ebook.id, []).append(bookmark)

    def dto(bookmark):
        return bookmark_dto(bookmark, user, track_ids, playlist_ids)

    books = []
    for ebook in ebooks.values():
        if ebook.id not in marks and ebook.id not in in_book:
            continue
        book = BookPlaces(ebook, tracks[ebook.playlist_id], chapters.get(ebook.id) or [])
        items = [
            (book.place_of(b.track_id, finite(b.position)), {'kind': 'audio', **dto(b)}) for b in in_book.get(ebook.id, [])
        ]
        for mark in marks.get(ebook.id, []):
            track_id, start = book.audio_at(mark.start_sentence)
            items.append(((mark.start_sentence, mark.start_offset, -1, 0), {
                'kind': 'book',
                'id': str(mark.uuid),
                'start': [mark.start_sentence, mark.start_offset],
                'text': mark.text,
                'note': mark.note,
                'track': {'id': track_id, 'name': book.tracks[track_id]} if track_id is not None else None,
                'position': start,
            }))
        items.sort(key=lambda item: item[0])
        books.append({'ebook_id': ebook.id, 'playlist': playlist_ref(ebook.playlist), 'bookmarks': [item for _, item in items]})
    return {'bookmarks': [dto(b) for b in loose], 'books': books}
