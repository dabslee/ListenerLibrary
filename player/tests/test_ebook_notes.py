"""Readers' notes in a book, what becomes of them when the book changes, and
reading again the books that an older version stored."""
import json
import uuid
from unittest import mock

from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile

from player import booknotes, readalong
from player.api import MAX_CLOCK_AHEAD_MS
from player.epub import EpubError
from player.models import Ebook, EbookAnnotation, EbookContent, EbookReading, EbookSync, Playlist, PlaylistItem, Transcript

from .test_ebook import CHAPTER_ONE, CHAPTER_TWO, make_epub, spoken, srt
from .utils import ApiTestCase, png_bytes

NOW = 1_800_000_000_000
ID = '6f1c1d9e-0f0a-4a53-9d2b-1f0f6f9f7a01'


class NotesTestCase(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)
        self.playlist = Playlist.objects.create(name='The Extra Step', owner=self.user)
        self.track = self.make_track(self.user, name='Chapter 1', type='audiobook')
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track, order=0)
        Transcript.objects.create(track=self.track, content=srt(spoken(CHAPTER_ONE)), status='completed')
        self.upload()
        clock = mock.patch('player.api._now_ms', return_value=NOW)
        clock.start()
        self.addCleanup(clock.stop)

    def upload(self, *args, **kwargs):
        data = make_epub(*args, **kwargs)
        response = self.client.post(f'/api/playlists/{self.playlist.id}/ebook/', {'file': SimpleUploadedFile('book.epub', data)})
        self.assertEqual(response.status_code, 201, response.content)
        self.book = Ebook.objects.get()

    def url(self, path=''):
        return f'/api/ebooks/{self.book.id}/{path}'

    def put(self, path, payload):
        return self.client.put(self.url(path), data=json.dumps(payload), content_type='application/json')

    def annotation(self, **changes):
        return {
            'kind': 'highlight', 'start': [1, 4], 'end': [1, 14], 'color': 'yellow', 'note': '', 'text': 'lighthouse',
            'created_at_ms': NOW - 5000, 'updated_at_ms': NOW - 5000, **changes,
        }

    def save(self, id=ID, **changes):
        response = self.put(f'annotations/{id}/', self.annotation(**changes))
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()['annotation']

    def read(self, **changes):
        response = self.put('reading/', {'document': 0, 'sentence': 3, 'following': False, 'recorded_at_ms': NOW - 5000, **changes})
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()['reading']

    def notes(self):
        response = self.client.get(self.url('annotations/'))
        self.assertEqual(response.status_code, 200)
        return response.json()


class NotesApiTests(NotesTestCase):
    def test_adding_changing_and_removing(self):
        self.assertEqual(self.notes(), {'annotations': [], 'reading': None})
        stored = self.save()
        self.assertEqual(stored, {'id': ID, **self.annotation()})
        changed = self.save(color='pink', note='Why?', updated_at_ms=NOW)
        self.assertEqual((changed['color'], changed['note'], changed['created_at_ms']), ('pink', 'Why?', NOW - 5000))
        self.assertEqual(self.notes()['annotations'], [changed])
        for _ in range(2):
            self.assertEqual(self.client.delete(self.url(f'annotations/{ID}/')).status_code, 200)
        self.assertEqual(self.notes()['annotations'], [])

    def test_are_listed_in_the_order_of_the_book(self):
        places = [([7, 0], [7, 9]), ([1, 4], [2, 0]), ([1, 4], [1, 9]), ([0, 3], [9, 0]), ([1, 0], [1, 9])]
        for start, end in places:
            self.save(uuid.uuid4(), start=start, end=end)
        self.assertEqual([(a['start'], a['end']) for a in self.notes()['annotations']], sorted(places))

    def test_the_newest_change_counts(self):
        self.save(note='new', updated_at_ms=NOW - 100)
        self.assertEqual(self.save(note='old', updated_at_ms=NOW - 200)['note'], 'new')
        self.assertEqual(self.save(note='same time', updated_at_ms=NOW - 100)['note'], 'same time')
        self.assertEqual(EbookAnnotation.objects.get().note, 'same time')

        self.assertEqual(self.read(sentence=5, following=True), {
            'document': 0, 'sentence': 5, 'following': True, 'recorded_at_ms': NOW - 5000,
        })
        self.assertEqual(self.read(sentence=2, recorded_at_ms=NOW - 6000)['sentence'], 5)
        self.assertEqual(self.read(sentence=9, document=1)['sentence'], 9)
        self.assertEqual(self.notes()['reading'], {'document': 1, 'sentence': 9, 'following': False, 'recorded_at_ms': NOW - 5000})
        self.assertEqual(EbookReading.objects.count(), 1)

    def test_a_clock_that_is_ahead_does_not_win_forever(self):
        ahead = 2 ** 53 - 1
        stored = self.save(created_at_ms=ahead, updated_at_ms=ahead)
        self.assertEqual((stored['created_at_ms'], stored['updated_at_ms']), (NOW + MAX_CLOCK_AHEAD_MS,) * 2)
        self.assertEqual(self.read(recorded_at_ms=ahead)['recorded_at_ms'], NOW + MAX_CLOCK_AHEAD_MS)
        with mock.patch('player.api._now_ms', return_value=NOW + 60_000):
            self.assertEqual(self.save(note='later', updated_at_ms=NOW + 60_000)['note'], 'later')
            self.assertEqual(self.read(sentence=8, recorded_at_ms=NOW + 60_000)['sentence'], 8)

    def test_what_is_refused(self):
        for changes in (
            {'kind': 'note'}, {'kind': ['highlight']}, {'color': 'red'}, {'color': None}, {'start': [1]}, {'start': '14'}, {'start': [1, -1]},
            {'start': [1, True]}, {'start': [2 ** 31, 0], 'end': [2 ** 31, 0]}, {'end': None}, {'end': [1, 3]}, {'end': [0, 99]},
            {'kind': 'bookmark'}, {'note': None}, {'note': 5}, {'note': 'x' * 10_001}, {'text': 'x' * 10_001}, {'updated_at_ms': None},
            {'updated_at_ms': -1}, {'updated_at_ms': 2 ** 53}, {'created_at_ms': 'now'}, {'created_at_ms': float('inf')},
        ):
            with self.subTest(changes):
                response = self.put(f'annotations/{ID}/', self.annotation(**changes))
                self.assertEqual(response.status_code, 400)
                self.assertTrue(set(response.json()['errors']) & set(changes) or response.json()['errors'].keys() == {'end'})
        for changes in (
            {'document': -1}, {'sentence': None}, {'sentence': 2 ** 31}, {'following': 1}, {'following': None}, {'recorded_at_ms': 'x'},
        ):
            with self.subTest(changes):
                payload = {'document': 0, 'sentence': 0, 'following': True, 'recorded_at_ms': NOW, **changes}
                response = self.put('reading/', payload)
                self.assertEqual((response.status_code, list(response.json()['errors'])), (400, list(changes)))
        for method, path in (('put', 'annotations/'), ('post', f'annotations/{ID}/'), ('get', 'reading/')):
            self.assertEqual(getattr(self.client, method)(self.url(path)).status_code, 405)
        self.assertEqual(self.put('annotations/no-uuid/', self.annotation()).status_code, 404)
        self.assertEqual(self.notes(), {'annotations': [], 'reading': None})

    def test_what_postgres_cannot_store_is_left_out(self):
        stored = self.save(note='a\0b\ud83d', text='x' * 10_000)
        self.assertEqual((stored['note'], len(stored['text'])), ('ab\ufffd', 10_000))

    def test_a_bookmark(self):
        self.assertEqual(self.save(kind='bookmark', start=[5, 0], end=[5, 0])['kind'], 'bookmark')

    def test_no_more_than_the_limit(self):
        with mock.patch('player.api.MAX_ANNOTATIONS', 2):
            other = str(uuid.uuid4())
            self.save()
            self.save(other)
            response = self.put(f'annotations/{uuid.uuid4()}/', self.annotation())
            self.assertEqual((response.status_code, 'at most 2' in response.json()['error']), (400, True))
            self.assertEqual(self.save(note='still fine')['note'], 'still fine')
            self.client.delete(self.url(f'annotations/{other}/'))
            self.save(uuid.uuid4())

    def test_everyone_has_their_own(self):
        mine = self.save(note='mine')
        self.read()
        reader = self.make_user('reader')
        self.client.force_login(reader)
        for response in (
            self.client.get(self.url('annotations/')), self.put(f'annotations/{ID}/', self.annotation()),
            self.client.delete(self.url(f'annotations/{ID}/')), self.put('reading/', {
                'document': 0, 'sentence': 0, 'following': True, 'recorded_at_ms': NOW,
            }),
        ):
            self.assertEqual(response.status_code, 404)

        self.playlist.accessors.add(reader)
        self.assertEqual(self.notes(), {'annotations': [], 'reading': None})
        # Even with the same id.
        self.client.delete(self.url(f'annotations/{ID}/'))
        self.assertEqual(self.save(note='theirs', updated_at_ms=1)['note'], 'theirs')
        self.assertEqual(self.read(sentence=1, recorded_at_ms=1)['sentence'], 1)
        self.client.force_login(self.user)
        self.assertEqual(self.notes()['annotations'], [mine])
        self.assertEqual(self.notes()['reading']['sentence'], 3)

        self.client.logout()
        self.assertEqual(self.client.get(self.url('annotations/')).status_code, 401)

    def test_a_book_that_is_removed_meanwhile(self):
        def remove(*args):
            Ebook.objects.all().delete()
            return NOW
        with mock.patch('player.api._now_ms', remove):
            self.assertEqual(self.put(f'annotations/{ID}/', self.annotation()).status_code, 404)


class ReplacedBookTests(NotesTestCase):
    def test_notes_stay_with_their_sentences(self):
        self.save(start=[1, 4], end=[2, 6], note='kept')
        gone = str(uuid.uuid4())
        self.save(gone, start=[4, 0], end=[4, 5])
        reader = self.make_user('reader')
        self.playlist.accessors.add(reader)
        self.client.force_login(reader)
        self.save(kind='bookmark', start=[6, 0], end=[6, 0], text='Nobody')
        self.read(document=1, sentence=6, following=True)
        self.client.force_login(self.user)
        self.read(sentence=4)

        # With a preface, and without the last sentence of the first chapter.
        self.upload({
            'preface.xhtml': '<p>A new preface. It is short.</p>',
            'one.xhtml': '<h1>Chapter One</h1>' + ''.join(f'<p>{s}</p>' for s in CHAPTER_ONE[:-1]),
            'two.xhtml': '<h1>Chapter Two</h1>' + ''.join(f'<p>{s}</p>' for s in CHAPTER_TWO),
        })
        [kept] = self.notes()['annotations']
        self.assertEqual(kept, {'id': ID, **self.annotation(start=[3, 4], end=[4, 6], note='kept')})
        # That sentence is gone: the one before it.
        self.assertEqual(self.notes()['reading'], {'document': 1, 'sentence': 5, 'following': False, 'recorded_at_ms': NOW - 5000})
        self.client.force_login(reader)
        [kept] = self.notes()['annotations']
        self.assertEqual((kept['start'], kept['end']), ([7, 0], [7, 0]))
        self.assertEqual(self.notes()['reading'], {'document': 2, 'sentence': 7, 'following': True, 'recorded_at_ms': NOW - 5000})

    def test_only_the_letters_have_to_be_the_same(self):
        def book(*sentences):
            return {'one.xhtml': ''.join(f'<p>{s}</p>' for s in sentences)}

        self.upload(book("It was the keeper's lamp.", '"I don\'t know," she said.', 'He laughed.', 'They went home.'))
        self.save(start=[1, 1], end=[1, 13], text="I don't know", note='kept')
        self.read(sentence=1)
        long = str(uuid.uuid4())
        self.save(long, start=[2, 3], end=[3, 5])
        new = ['A preface.', 'It was the keeper\u2019s lamp.', '\u201cI do\u00adn\u2019t know,\u201d she said.', 'He laughed.', 'They all went home.']
        self.upload(book(*new))
        kept = {a['id']: a for a in self.notes()['annotations']}
        self.assertEqual((kept[ID]['start'], kept[ID]['end'], kept[ID]['note']), ([2, 1], [2, 14], 'kept'))
        self.assertEqual(new[2][1:14], 'I do\u00adn\u2019t know')
        # Its last sentence was changed.
        self.assertEqual((kept[long]['start'], kept[long]['end']), ([3, 3], [4, len(new[4])]))
        self.assertEqual(self.notes()['reading']['sentence'], 2)

    def test_the_same_book_again_changes_nothing(self):
        self.save()
        self.read()
        before = self.notes()
        self.upload()
        self.assertEqual(self.notes(), before)

    def test_books_nobody_has_notes_in_are_not_compared(self):
        with mock.patch('player.booknotes._Mover', side_effect=AssertionError):
            self.upload()

    def test_removing_the_book_removes_its_notes(self):
        self.save()
        self.read()
        self.client.delete(f'/api/playlists/{self.playlist.id}/ebook/')
        self.assertFalse(EbookAnnotation.objects.exists() or EbookReading.objects.exists())
        self.assertTrue(User.objects.filter(pk=self.user.pk).exists())

    def test_which_of_the_same_sentences(self):
        def book(*documents):
            first, out = 0, []
            for sentences in documents:
                out.append({'first': first, 'sentences': sentences})
                first += len(sentences)
            return {'documents': out}

        old = book(['a', 'yes', 'b', 'yes', 'c', 'x'])
        mover = booknotes._Mover(old, book(['yes', 'n', 'n', 'a', 'yes', 'b', 'yes', 'c']))
        self.assertEqual([mover.find(n, n) for n in range(7)], [3, 4, 5, 6, 7, None, 8])
        self.assertIsNone(mover.find(7, 7))
        # Equal for all that is known: the nearest.
        mover = booknotes._Mover(book(['q', 'r', 'yes']), book(['yes', 'n', 'n', 'yes', 'n', 'n']))
        self.assertEqual(mover.find(2, 2), 3)

        # On a page with only a picture, and on the one after the last sentence.
        mover = booknotes._Mover(book(['a'], [], ['b'], []), book(['p'], ['a'], [], ['b'], []))
        for place, expected in (((0, 0), (1, 1)), ((1, 1), (2, 2)), ((2, 1), (3, 2)), ((3, 2), (4, 3))):
            reading = EbookReading(document=place[0], sentence=place[1])
            self.assertTrue(mover.move_reading(reading))
            self.assertEqual((reading.document, reading.sentence), expected)


class OlderBookTests(NotesTestCase):
    """Books stored before there were 'contents'."""

    def setUp(self):
        super().setUp()
        self.upload(toc=[('One', 'one.xhtml'), ('Two', 'two.xhtml')])
        content = EbookContent.objects.get()
        del content.data['contents']
        content.save()

    def content(self, status=200, **headers):
        response = self.client.get(self.url('content/'), headers=headers)
        self.assertEqual(response.status_code, status)
        return response

    def test_are_read_again_when_opened(self):
        synced = EbookSync.objects.get().pk
        old = f'"ebook-{self.book.id}"'
        response = self.content(**{'If-None-Match': old})
        self.assertEqual([c['title'] for c in response.json()['contents']], ['One', 'Two'])
        self.assertEqual((response.json()['title'], response.json()['author']), ('The Extra Step', 'A. Keeper'))
        self.assertNotEqual(response['ETag'], old)
        self.content(304, **{'If-None-Match': response['ETag']})
        with mock.patch('player.epub.parse_epub', side_effect=AssertionError):
            self.assertEqual(self.content().json(), response.json())
        self.assertEqual(EbookSync.objects.get().pk, synced)

    def test_are_lined_up_again_when_their_sentences_changed(self):
        self.save()
        self.read()
        content = EbookContent.objects.get()
        first = content.data['documents'][0]
        # As if a heading had been two sentences then.
        first['sentences'][:1] = ['Chapter', 'One']
        content.data['documents'][1]['first'] += 1
        content.save()
        EbookAnnotation.objects.update(start_sentence=2, end_sentence=2)
        Ebook.objects.update(files=[{'path': 'old.png'}])

        self.assertEqual(self.content().json()['files'], 0)
        self.assertEqual(Ebook.objects.get().files, [])
        self.assertFalse(EbookSync.objects.exists())
        [note] = self.notes()['annotations']
        self.assertEqual((note['start'], self.notes()['reading']['sentence']), ([1, 4], 2))
        self.client.get(f'/api/playlists/{self.playlist.id}/ebook/sync/')
        self.assertTrue(EbookSync.objects.exists())

    def test_that_cannot_be_read_again_are_served_as_they_are(self):
        with mock.patch('player.epub.parse_epub', side_effect=EpubError('No')) as parse, self.assertLogs('player.readalong', 'WARNING'):
            for _ in range(2):
                data = self.content().json()
                self.assertEqual((data['contents'], len(data['documents'])), ([], 2))
            self.assertEqual(parse.call_count, 1)

    def test_whose_file_is_away_are_tried_again(self):
        with mock.patch('django.db.models.fields.files.FieldFile.open', side_effect=FileNotFoundError), self.assertLogs('player.readalong', 'WARNING'):
            response = self.content()
        self.assertEqual((response.json()['contents'], response.has_header('ETag')), ([], False))
        self.assertEqual(len(self.content().json()['contents']), 2)

    def test_that_are_removed_or_read_by_another_meanwhile(self):
        read = readalong.epub.parse_epub

        def other_request(file):
            with mock.patch('player.epub.parse_epub', read):
                self.content()
            return read(file)
        with mock.patch('player.epub.parse_epub', other_request), mock.patch('player.booknotes.keep', side_effect=AssertionError):
            self.assertEqual(len(self.content().json()['contents']), 2)

        EbookContent.objects.update(data={'documents': []})
        with mock.patch('player.epub.parse_epub', lambda file: Ebook.objects.all().delete() and read(file)):
            self.content(404)

    def test_times_made_for_the_old_sentences_are_not_stored(self):
        EbookSync.objects.all().delete()
        align = readalong.align

        def meanwhile(*args):
            self.content()
            return align(*args)
        with mock.patch('player.readalong.align', meanwhile):
            readalong.refresh(self.book)
        self.assertFalse(EbookSync.objects.exists())
        readalong.refresh(self.book)
        self.assertTrue(EbookSync.objects.exists())

    def test_pictures_keep_their_numbers(self):
        self.upload({'one.xhtml': '<p>Look</p><img src="a.png"/>'}, extra={'OEBPS/a.png': png_bytes()})
        content = EbookContent.objects.get()
        del content.data['contents']
        content.save()
        self.assertIn('data-file="0"', self.content().json()['documents'][0]['html'])
        self.assertEqual(self.client.get(self.url('files/0/')).content, png_bytes())
