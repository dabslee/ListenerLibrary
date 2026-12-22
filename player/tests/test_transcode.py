"""Converting uploads to 48 kbps MP3: uploads flag their tracks, and
run_transcode_worker (player/transcode.py) converts them."""
import io
import os
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock

from django.core.files.base import ContentFile
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command

from player import api, transcode
from player.models import Track

from .test_m4b_upload import make_m4b
from .utils import ApiTestCase, wav_bytes

HAVE_FFMPEG = bool(shutil.which('ffmpeg') and shutil.which('ffprobe'))


def mp3_bytes(bitrate, seconds=2):
    with tempfile.TemporaryDirectory() as work:
        path = os.path.join(work, 'a.mp3')
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'sine=duration={seconds}',
                        '-c:a', 'libmp3lame', '-b:a', bitrate, path], check=True, capture_output=True)
        with open(path, 'rb') as f:
            return f.read()


class UploadsAreFlaggedTest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('u')
        self.client.force_login(self.user)

    def test_track_upload_is_flagged(self):
        response = self.client.post('/api/tracks/', {
            'name': 'One', 'type': 'song', 'file': SimpleUploadedFile('one.wav', wav_bytes()),
        })
        self.assertEqual(response.status_code, 201, response.content)
        self.assertTrue(Track.objects.get().needs_transcode)

    def test_new_audio_in_an_edit_is_flagged_but_a_rename_is_not(self):
        track = self.make_track(self.user)
        self.client.post(f'/api/tracks/{track.pk}/', {'name': 'Renamed'})
        track.refresh_from_db()
        self.assertFalse(track.needs_transcode)

        self.client.post(f'/api/tracks/{track.pk}/', {'file': SimpleUploadedFile('new.wav', wav_bytes())})
        track.refresh_from_db()
        self.assertTrue(track.needs_transcode)

    def test_an_edit_during_a_conversion_keeps_the_converted_audio(self):
        track = self.make_track(self.user, needs_transcode=True)
        converted = self.make_track(self.user, name='converted').file.name
        real = api._owned_track

        def read_then_convert(*args):
            row = real(*args)
            Track.objects.filter(pk=track.pk).update(file=converted, needs_transcode=False)
            return row

        with mock.patch.object(api, '_owned_track', read_then_convert):
            response = self.client.post(f'/api/tracks/{track.pk}/', {'name': 'Renamed'})
        self.assertEqual(response.status_code, 200)
        track.refresh_from_db()
        self.assertEqual((track.name, track.file.name, track.needs_transcode), ('Renamed', converted, False))

    def test_playlist_upload_tracks_are_flagged(self):
        response = self.client.post('/api/playlists/upload/', {
            'name': 'P', 'default_track_type': 'song',
            'tracks': [SimpleUploadedFile('a.wav', wav_bytes()), SimpleUploadedFile('b.wav', wav_bytes())],
        })
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(list(Track.objects.values_list('needs_transcode', flat=True)), [True, True])


class PlaylistUploadArtistTest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('u')
        self.client.force_login(self.user)

    def upload(self, artist, *files):
        return self.client.post('/api/playlists/upload/', {
            'name': 'P', 'artist': artist, 'default_track_type': 'podcast', 'tracks': list(files),
        })

    def test_artist_applies_to_every_track(self):
        response = self.upload('  Some   Author ', SimpleUploadedFile('a.wav', wav_bytes()),
                               SimpleUploadedFile('b.wav', wav_bytes()))
        self.assertEqual(response.status_code, 201, response.content)
        self.assertEqual(list(Track.objects.values_list('artist', flat=True)), ['Some Author', 'Some Author'])

    def test_blank_artist_leaves_tracks_without_one(self):
        self.upload('', SimpleUploadedFile('a.wav', wav_bytes()))
        self.assertIsNone(Track.objects.get().artist)

    @unittest.skipUnless(HAVE_FFMPEG, 'ffmpeg/ffprobe not installed')
    def test_artist_overrides_the_m4b_tag_and_blank_keeps_it(self):
        with tempfile.TemporaryDirectory() as work:
            book = make_m4b(os.path.join(work, 'book.m4b'))
        self.upload('', SimpleUploadedFile('book.m4b', book))
        self.assertEqual(set(Track.objects.values_list('artist', flat=True)), {'Some Narrator'})
        Track.objects.all().delete()
        self.upload('Real Author', SimpleUploadedFile('book.m4b', book))
        self.assertEqual(set(Track.objects.values_list('artist', flat=True)), {'Real Author'})

    def test_artist_longer_than_255_is_rejected(self):
        response = self.upload('x' * 256, SimpleUploadedFile('a.wav', wav_bytes()))
        self.assertEqual(response.status_code, 400)
        self.assertIn('artist', response.json()['errors'])


@unittest.skipUnless(HAVE_FFMPEG, 'ffmpeg/ffprobe not installed')
class TranscodeWorkerTest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('u')

    def run_worker(self):
        call_command('run_transcode_worker', '--once', stdout=io.StringIO())

    def assertNoTempFiles(self):
        # The worker encodes to tmp*.mp3 next to the tracks; none may remain.
        folder = os.path.join(self._media_root, 'tracks')
        self.assertEqual([n for n in os.listdir(folder) if n.startswith('tmp')], [])

    def flagged_track(self, name, content, **fields):
        return self.make_track(self.user, name=name, content=content, needs_transcode=True,
                               file_size=len(content), **fields)

    def test_converts_to_48k_mono_mp3_and_removes_the_original(self):
        track = self.flagged_track('Song', wav_bytes(seconds=3, rate=44100))
        original_path = track.file.path
        old_updated = track.updated_at

        with self.captureOnCommitCallbacks(execute=True):
            self.run_worker()

        track.refresh_from_db()
        self.assertFalse(track.needs_transcode)
        self.assertTrue(track.file.name.endswith('.mp3'))
        self.assertEqual(track.file_size, os.path.getsize(track.file.path))
        self.assertAlmostEqual(track.duration, 3, delta=0.15)
        self.assertGreater(track.updated_at, old_updated)
        self.assertFalse(os.path.exists(original_path))

        out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,channels,sample_rate',
                              '-of', 'csv=p=0', track.file.path], capture_output=True, text=True, check=True)
        self.assertEqual(out.stdout.strip(), 'mp3,32000,1')
        self.assertNoTempFiles()

    def test_converts_m4b_chapter_pieces(self):
        with tempfile.TemporaryDirectory() as work:
            book = make_m4b(os.path.join(work, 'book.m4b'), with_chapters=False)
        track = self.flagged_track('Chapter', book)
        self.run_worker()
        track.refresh_from_db()
        self.assertTrue(track.file.name.endswith('.mp3'))
        self.assertEqual(transcode.probe(track.file.path)['codec'], 'mp3')

    def test_low_bitrate_mp3_is_kept_as_is(self):
        content = mp3_bytes('32k')
        track = self.flagged_track('Talk', content)
        name = track.file.name
        self.run_worker()
        track.refresh_from_db()
        self.assertFalse(track.needs_transcode)
        self.assertEqual(track.file.name, name)
        with open(track.file.path, 'rb') as f:
            self.assertEqual(f.read(), content)

    def test_high_bitrate_mp3_is_converted(self):
        track = self.flagged_track('Loud', mp3_bytes('192k'))
        self.run_worker()
        track.refresh_from_db()
        self.assertLessEqual(transcode.probe(track.file.path)['bit_rate'], 50000)

    def test_unreadable_file_keeps_its_original_and_is_not_retried(self):
        track = self.flagged_track('Broken', b'not audio at all')
        name = track.file.name
        self.run_worker()  # --once returns, so it did not loop on this track
        track.refresh_from_db()
        self.assertFalse(track.needs_transcode)
        self.assertEqual(track.file.name, name)

    def test_tracks_convert_oldest_first_and_unflagged_ones_are_left_alone(self):
        untouched = self.make_track(self.user, name='Old', content=wav_bytes())
        first = self.flagged_track('First', wav_bytes())
        second = self.flagged_track('Second', wav_bytes())
        names = {t.pk: t.file.name for t in (untouched, first, second)}
        self.run_worker()
        for t in (untouched, first, second):
            t.refresh_from_db()
        self.assertEqual(untouched.file.name, names[untouched.pk])
        self.assertNotEqual(first.file.name, names[first.pk])
        self.assertNotEqual(second.file.name, names[second.pk])
        self.assertLess(first.updated_at, second.updated_at)

    def test_audio_replaced_while_converting_is_not_overwritten(self):
        track = self.flagged_track('Song', wav_bytes(seconds=1))
        real_convert = transcode.convert
        calls = []

        def convert_then_replace(src, dest):
            real_convert(src, dest)
            if not calls:
                # A new 4-second file is uploaded mid-conversion (the edit
                # view flags it again).
                fresh = Track.objects.get(pk=track.pk)
                fresh.file.save('replacement.wav', ContentFile(wav_bytes(seconds=4)), save=False)
                fresh.needs_transcode = True
                fresh.save()
            calls.append(src)

        with mock.patch.object(transcode, 'convert', convert_then_replace):
            self.run_worker()
        track.refresh_from_db()
        # The 1-second conversion was thrown away; the replacement got its
        # own pass, and only its converted file remains.
        self.assertEqual(len(calls), 2)
        self.assertTrue(calls[1].endswith('replacement.wav'))
        self.assertFalse(track.needs_transcode)
        self.assertAlmostEqual(track.duration, 4, delta=0.15)
        self.assertTrue(track.file.name.endswith('.mp3'))
        self.assertNoTempFiles()
