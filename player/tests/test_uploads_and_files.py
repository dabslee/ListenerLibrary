"""Upload type checks, how stored files are served, and stored files being
deleted along with (or when replaced on) the rows that use them."""
import os
from unittest import mock

from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings

from player.models import Playlist, PlaylistItem, Track, Transcript

from .utils import ApiTestCase, png_bytes, wav_bytes

SRT = b"1\n00:00:01,000 --> 00:00:02,000\nHello World\n"


def stored(field_file_or_name):
    """Whether the file exists in the (test) media storage."""
    name = getattr(field_file_or_name, 'name', field_file_or_name)
    return bool(name) and Track._meta.get_field('file').storage.exists(name)


class AudioUploadTypeTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def test_non_audio_track_upload_is_rejected(self):
        response = self.client.post('/api/tracks/', {
            'name': 'Evil', 'type': 'song',
            'file': SimpleUploadedFile('b.html', b'<script>alert(1)</script>', content_type='text/html'),
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn('not a supported audio file', response.json()['errors']['file'][0])
        self.assertFalse(Track.objects.exists())

    def test_long_file_names_are_shortened(self):
        response = self.client.post('/api/tracks/', {
            'name': 'Long', 'type': 'podcast', 'file': SimpleUploadedFile('e' * 180 + '.mp3', b'x'),
        })
        self.assertEqual(response.status_code, 201)
        name = Track.objects.get(name='Long').file.name
        self.assertLessEqual(len(name), 100)
        self.assertTrue(name.endswith('.mp3'))

    def test_non_audio_replacement_is_rejected(self):
        track = self.make_track(self.user, 'Ok')
        response = self.client.post(f'/api/tracks/{track.id}/', {
            'file': SimpleUploadedFile('x.svg', b'<svg onload="alert(1)"/>', content_type='image/svg+xml'),
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn('file', response.json()['errors'])

    def test_audio_extensions_are_accepted_case_insensitively(self):
        response = self.client.post('/api/tracks/', {
            'name': 'Loud', 'type': 'song',
            'file': SimpleUploadedFile('LOUD.WAV', wav_bytes(1.0), content_type='audio/wav'),
        })
        self.assertEqual(response.status_code, 201)

    def test_playlist_folder_upload_rejects_non_audio(self):
        response = self.client.post('/api/playlists/upload/', {
            'name': 'Folder', 'default_track_type': 'song',
            'tracks': [
                SimpleUploadedFile('01.wav', wav_bytes(1.0), content_type='audio/wav'),
                SimpleUploadedFile('page.html', b'<script></script>', content_type='text/html'),
            ],
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn('page.html', response.json()['errors']['tracks'][0])
        self.assertFalse(Track.objects.exists())
        self.assertFalse(Playlist.objects.exists())

    def test_track_name_with_line_break_is_rejected(self):
        track = self.make_track(self.user, 'Plain')
        response = self.client.post(f'/api/tracks/{track.id}/', {'name': 'a\nb'})
        self.assertEqual(response.status_code, 400)
        self.assertIn('name', response.json()['errors'])


class StreamContentTypeTests(ApiTestCase):
    """A stored non-audio file (uploaded before the type check) must never be
    served as a renderable same-origin page."""

    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)
        self.html = Track.objects.create(
            name='Old upload', owner=self.user, type='song',
            file=ContentFile(b'<script>alert(1)</script>', name='b.html'),
        )

    def assert_safe(self, response, content_type):
        self.assertEqual(response['Content-Type'], content_type)
        self.assertEqual(response['X-Content-Type-Options'], 'nosniff')
        self.assertEqual(response['Content-Security-Policy'], 'sandbox')

    def test_html_file_is_streamed_as_octet_stream(self):
        self.assert_safe(self.client.get(f'/track/{self.html.id}/stream/'), 'application/octet-stream')
        self.assert_safe(
            self.client.get(f'/track/{self.html.id}/stream/', HTTP_RANGE='bytes=0-3'), 'application/octet-stream',
        )

    @override_settings(MEDIA_ACCEL_REDIRECT_PREFIX='/protected-media/')
    def test_html_file_is_octet_stream_through_nginx_too(self):
        self.assert_safe(self.client.get(f'/track/{self.html.id}/stream/'), 'application/octet-stream')

    def test_audio_keeps_its_type(self):
        track = self.make_track(self.user, 'Song')  # .mp3
        self.assert_safe(self.client.get(f'/track/{track.id}/stream/'), 'audio/mpeg')


class TranscriptExportFilenameTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def export(self, name):
        track = self.make_track(self.user, 'T')
        Track.objects.filter(pk=track.pk).update(name=name)  # as stored before names were validated
        Transcript.objects.create(track=track, status='completed', content=SRT.decode())
        return self.client.get(f'/track/{track.id}/transcript/export/')

    def test_name_with_line_break_still_exports(self):
        response = self.export('a\nb')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Disposition'], 'attachment; filename="a b.srt"')

    def test_quotes_and_non_ascii_are_encoded(self):
        response = self.export('Say "hi" café')
        self.assertEqual(response.status_code, 200)
        disposition = response['Content-Disposition']
        self.assertTrue(disposition.startswith("attachment; filename*=utf-8''"))
        self.assertIn('%22hi%22', disposition)


class StoredFileCleanupTests(ApiTestCase):
    """Files the storage quota no longer counts must not stay on disk."""

    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def test_replacing_audio_and_icon_deletes_the_old_files(self):
        track = self.make_track(self.user, 'Song', icon=ContentFile(png_bytes(), name='old.png'))
        old_audio, old_icon = track.file.name, track.icon.name
        self.assertTrue(stored(old_audio) and stored(old_icon))
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(f'/api/tracks/{track.id}/', {
                'file': SimpleUploadedFile('new.wav', wav_bytes(1.0), content_type='audio/wav'),
                'icon': SimpleUploadedFile('new.png', png_bytes((255, 0, 0)), content_type='image/png'),
            })
        self.assertEqual(response.status_code, 200)
        track.refresh_from_db()
        self.assertFalse(stored(old_audio))
        self.assertFalse(stored(old_icon))
        self.assertTrue(stored(track.file))
        self.assertTrue(stored(track.icon))

    def test_editing_without_new_files_keeps_them(self):
        track = self.make_track(self.user, 'Song')
        with self.captureOnCommitCallbacks(execute=True):
            self.client.post(f'/api/tracks/{track.id}/', {'name': 'Renamed'})
        self.assertTrue(stored(track.file))

    def test_deleting_a_track_deletes_its_files(self):
        track = self.make_track(self.user, 'Song', icon=ContentFile(png_bytes(), name='i.png'))
        transcript = Transcript.objects.create(
            track=track, status='completed', content=SRT.decode(), source_file=ContentFile(SRT, name='t.srt'),
        )
        names = [track.file.name, track.icon.name, transcript.source_file.name]
        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(f'/api/tracks/{track.id}/')
        self.assertEqual([stored(n) for n in names], [False, False, False])

    def test_deleting_a_playlist_deletes_its_image(self):
        playlist = Playlist.objects.create(name='P', owner=self.user, image=ContentFile(png_bytes(), name='c.png'))
        track = self.make_track(self.user, 'Song')
        PlaylistItem.objects.create(playlist=playlist, track=track, order=0)
        image = playlist.image.name
        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(f'/api/playlists/{playlist.id}/')
        self.assertFalse(stored(image))
        self.assertTrue(stored(track.file))  # tracks outlive their playlists

    def test_file_still_used_by_another_row_is_kept(self):
        track = self.make_track(self.user, 'Song')
        twin = Track.objects.create(name='Twin', owner=self.user, type='song', file=track.file.name)
        with self.captureOnCommitCallbacks(execute=True):
            twin.delete()
        self.assertTrue(stored(track.file))

    def test_rejected_transcript_upload_is_not_stored(self):
        track = self.make_track(self.user, 'Song')
        url = f'/api/tracks/{track.id}/transcript/'
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(url, {
                'action': 'upload', 'source_file': SimpleUploadedFile('big.txt', b'x' * 1000),
            })
        self.assertEqual(response.json()['transcript']['status'], 'failed')
        self.assertFalse(Transcript.objects.get().source_file)
        transcripts_dir = os.path.join(Track._meta.get_field('file').storage.location, 'transcripts')
        self.assertFalse(os.path.isdir(transcripts_dir) and os.listdir(transcripts_dir))

    def test_replacing_a_transcript_deletes_the_old_source(self):
        track = self.make_track(self.user, 'Song')
        url = f'/api/tracks/{track.id}/transcript/'
        self.client.post(url, {'action': 'upload', 'source_file': SimpleUploadedFile('a.srt', SRT)})
        first = Transcript.objects.get().source_file.name
        with self.captureOnCommitCallbacks(execute=True):
            self.client.post(url, {'action': 'upload', 'source_file': SimpleUploadedFile('b.srt', SRT)})
        second = Transcript.objects.get().source_file.name
        self.assertNotEqual(first, second)
        self.assertFalse(stored(first))
        self.assertTrue(stored(second))

        with self.captureOnCommitCallbacks(execute=True):
            self.client.post(url, {'action': 'request'})
        self.assertFalse(stored(second))
        self.assertFalse(Transcript.objects.get().source_file)

    def test_oversized_srt_is_rejected_before_reading(self):
        track = self.make_track(self.user, 'Song')
        with mock.patch('player.api.MAX_SRT_BYTES', 10):
            response = self.client.post(f'/api/tracks/{track.id}/transcript/', {
                'action': 'upload', 'source_file': SimpleUploadedFile('long.srt', SRT),
            })
            self.assertIn('under', response.json()['transcript']['error_message'])
            response = self.client.post('/api/tracks/', {
                'name': 'New', 'type': 'song', 'file': SimpleUploadedFile('n.wav', wav_bytes(1.0)),
                'source_file': SimpleUploadedFile('long.srt', SRT),
            })
            self.assertEqual(response.status_code, 400)
            self.assertIn('source_file', response.json()['errors'])


class BigFormsTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def test_a_folder_of_hundreds_of_files(self):
        response = self.client.post('/api/playlists/upload/', {
            'name': 'Lectures', 'default_track_type': 'podcast',
            'tracks': [SimpleUploadedFile(f'{i}.mp3', b'x') for i in range(150)],
        })
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(response.json()['playlist']['track_count'], 150)

    def test_a_playlist_of_over_a_thousand_tracks(self):
        tracks = Track.objects.bulk_create([Track(name=str(i), owner=self.user, file='tracks/x.mp3') for i in range(1100)])
        response = self.client.post('/api/playlists/', {'name': 'All', 'tracks': [t.pk for t in tracks]})
        self.assertEqual(response.status_code, 201, response.content)


class ReplacedCoverTests(ApiTestCase):
    def test_the_old_cover_is_deleted(self):
        user = self.make_user()
        self.client.force_login(user)
        playlist = Playlist.objects.create(name='P', owner=user, image=SimpleUploadedFile('a.png', png_bytes()))
        old = playlist.image.name
        for picture in (png_bytes((9, 9, 9)), png_bytes((9, 9, 9))):  # the same one twice is kept
            with self.captureOnCommitCallbacks(execute=True):
                self.client.post(f'/api/playlists/{playlist.pk}/', {'image': SimpleUploadedFile('b.png', picture)})
            playlist.refresh_from_db()
            self.assertFalse(stored(old))
            self.assertTrue(stored(playlist.image))


class TrackAccessTests(ApiTestCase):
    """Which of the tracks saved in a browser the user may play."""

    def setUp(self):
        self.owner = self.make_user('owner')
        self.friend = self.make_user('friend')
        self.shared, self.private = (
            Track.objects.create(name=n, type='song', owner=self.owner, file=f'{n}.mp3', duration=1) for n in 'ab')
        self.playlist = Playlist.objects.create(name='P', owner=self.owner)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.shared, order=0)

    def ask(self, user, ids):
        self.client.force_login(user)
        return self.client.post('/api/tracks/access/', {'track_ids': ids}, content_type='application/json')

    def test_owned_and_shared_tracks(self):
        ids = [self.shared.pk, self.private.pk, 99999]
        self.assertEqual(self.ask(self.owner, ids).json(), {'user_id': self.owner.pk, 'track_ids': ids[:2]})
        self.assertEqual(self.ask(self.friend, ids).json()['track_ids'], [])
        self.playlist.accessors.add(self.friend)
        self.assertEqual(self.ask(self.friend, ids).json()['track_ids'], [self.shared.pk])
        self.playlist.accessors.remove(self.friend)
        self.assertEqual(self.ask(self.friend, ids).json()['track_ids'], [])

    def test_needs_a_user_and_a_list(self):
        self.assertEqual(self.ask(self.owner, 'x').status_code, 400)
        self.assertEqual(self.ask(self.owner, [1] * 5001).status_code, 400)
        self.client.logout()
        response = self.client.post('/api/tracks/access/', {'track_ids': [1]}, content_type='application/json')
        self.assertEqual(response.status_code, 401)
