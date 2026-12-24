"""The bookmarks of the audio and those made in books, in one list."""
import uuid

from django.db import connection
from django.test.utils import CaptureQueriesContext

from player.models import Bookmark, EbookAnnotation, EbookContent, EbookSync, Playlist, PlaylistItem

from .test_ebook_notes import NotesTestCase


class GroupedBookmarksTests(NotesTestCase):
    """Chapter 1 is lined up with the book, chapter 2 isn't."""

    def setUp(self):
        super().setUp()
        self.second = self.make_track(self.user, name='Chapter 2', type='audiobook')
        PlaylistItem.objects.create(playlist=self.playlist, track=self.second, order=1)
        EbookSync.objects.update_or_create(ebook=self.book, track=self.track, defaults={
            'cues': [[2, 5.0], [3, 10.0], [4, 15.0]], 'transcript_updated_at': self.track.transcript.updated_at,
        })

    def mark(self, sentence, offset=0, **changes):
        id = str(uuid.uuid4())
        self.save(id, **{'kind': 'bookmark', 'start': [sentence, offset], 'end': [sentence, offset], 'text': f'S{sentence}', **changes})
        return id

    def bookmark(self, name, track=None, position=0, playlist=None, user=None):
        return Bookmark.objects.create(user=user or self.user, name=name, track=track or self.track, position=position, playlist=playlist)

    def grouped(self):
        response = self.client.get('/api/bookmarks/grouped/')
        self.assertEqual(response.status_code, 200)
        return response.json()

    def names(self):
        """Of the only book."""
        [book] = self.grouped()['books']
        return [b['name'] if b['kind'] == 'audio' else b['text'] for b in book['bookmarks']]

    def test_nothing(self):
        self.assertEqual(self.grouped(), {'bookmarks': [], 'books': []})
        self.save()  # a highlight
        self.assertEqual(self.grouped(), {'bookmarks': [], 'books': []})

    def test_both_kinds_in_the_order_of_the_book(self):
        self.mark(3)
        self.mark(4, 2)
        self.bookmark('b', position=16)
        self.bookmark('a', position=11)
        self.bookmark('intro', position=1)
        self.bookmark('next', self.second, 30, self.playlist)
        self.bookmark('next, sooner', self.second, 20)
        self.assertEqual(self.names(), ['intro', 'S3', 'a', 'b', 'S4', 'next, sooner', 'next'])
        [book] = self.grouped()['books']
        self.assertEqual((book['ebook_id'], book['playlist']), (self.book.id, {'id': self.playlist.id, 'name': 'The Extra Step'}))

    def test_where_one_from_the_book_is_read(self):
        ids = [self.mark(0, note='Why?'), self.mark(3), self.mark(5)]
        [book] = self.grouped()['books']
        chapter = {'id': self.track.id, 'name': 'Chapter 1'}
        self.assertEqual(book['bookmarks'], [
            # The heading isn't read out: from the first sentence after it that is.
            {'kind': 'book', 'id': ids[0], 'start': [0, 0], 'text': 'S0', 'note': 'Why?', 'track': chapter, 'position': 5.0},
            {'kind': 'book', 'id': ids[1], 'start': [3, 0], 'text': 'S3', 'note': '', 'track': chapter, 'position': 10.0},
            # Not lined up.
            {'kind': 'book', 'id': ids[2], 'start': [5, 0], 'text': 'S5', 'note': '', 'track': None, 'position': None},
        ])

    def test_the_audio_may_not_start_much_further_on(self):
        def positions(*chapters):
            content = EbookContent.objects.get(pk=self.book.pk)
            content.data['chapters'] = list(chapters)
            content.save()
            [book] = self.grouped()['books']
            return [b['position'] for b in book['bookmarks']]
        EbookSync.objects.filter(track=self.track).update(cues=[[30, 5.0]])
        self.mark(19)
        self.mark(20)
        self.mark(28)
        self.assertEqual(positions(0), [None, 5.0, 5.0])
        # Nor in the next chapter, for the end of one that isn't lined up. Its heading is part of it.
        self.assertEqual(positions(0, 28), [None, None, 5.0])
        self.assertEqual(positions(0, 30), [None, None, None])

    def test_those_in_no_book_stay_as_they_were(self):
        song = self.make_track(self.user, name='Song', type='song')
        self.bookmark('z', song, 3)
        Bookmark.objects.create(user=self.user, name='deleted')
        found = self.grouped()
        self.assertEqual(found['books'], [])
        self.assertEqual(found['bookmarks'], self.client.get('/api/bookmarks/').json())
        self.assertEqual([b['name'] for b in found['bookmarks']], ['deleted', 'z'])

    def test_made_in_another_playlist_with_the_chapter(self):
        favorites = Playlist.objects.create(name='Favorites', owner=self.user)
        PlaylistItem.objects.create(playlist=favorites, track=self.track, order=0)
        self.bookmark('from favorites', position=11, playlist=favorites)
        self.assertEqual(self.names(), ['from favorites'])

    def test_only_ones_own_and_what_can_still_be_reached(self):
        other = self.make_user('other')
        self.playlist.accessors.add(other)
        self.mark(3)
        self.bookmark('mine')
        self.client.force_login(other)
        self.assertEqual(self.grouped(), {'bookmarks': [], 'books': []})
        self.mark(2)
        self.bookmark('theirs', position=11, playlist=self.playlist, user=other)
        self.assertEqual(self.names(), ['S2', 'theirs'])
        self.playlist.accessors.remove(other)
        found = self.grouped()
        self.assertEqual(found['books'], [])
        self.assertEqual([(b['name'], b['track'], b['playlist']) for b in found['bookmarks']], [('theirs', None, None)])
        self.assertEqual(EbookAnnotation.objects.filter(user=other).count(), 1)

    def test_asks_the_database_as_often_for_many(self):
        def queries():
            with CaptureQueriesContext(connection) as captured:
                self.grouped()
            return len(captured)
        self.mark(3)
        self.bookmark('one')
        before = queries()
        for n in range(5):
            self.mark(3)
            self.bookmark(f'more {n}', position=n)
        self.assertEqual(queries(), before)
