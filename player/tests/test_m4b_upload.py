import os
import shutil
import subprocess
import tempfile
import unittest

from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse

from player import m4b
from player.models import Playlist, Track

HAVE_FFMPEG = bool(shutil.which('ffmpeg') and shutil.which('ffprobe'))
MEDIA = tempfile.mkdtemp()

CHAPTERS = """;FFMETADATA1
artist=Some Narrator
[CHAPTER]
TIMEBASE=1/1000
START=0
END=2000
title=Opening
[CHAPTER]
TIMEBASE=1/1000
START=2000
END=5000
title=The Middle
[CHAPTER]
TIMEBASE=1/1000
START=5000
END=6000
title=The End
"""


def make_m4b(path, with_chapters=True):
    cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=6']
    if with_chapters:
        meta = path + '.txt'
        with open(meta, 'w') as f:
            f.write(CHAPTERS)
        cmd += ['-i', meta, '-map_metadata', '1', '-map_chapters', '1']
    cmd += ['-c:a', 'aac', '-b:a', '32k', '-f', 'ipod', path]
    subprocess.run(cmd, check=True, capture_output=True)
    with open(path, 'rb') as f:
        return f.read()


@unittest.skipUnless(HAVE_FFMPEG, 'ffmpeg/ffprobe not installed')
@override_settings(MEDIA_ROOT=MEDIA)
class M4BUploadTest(TestCase):
    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.work = tempfile.mkdtemp()
        cls.with_chapters = make_m4b(os.path.join(cls.work, 'book.m4b'))
        cls.without_chapters = make_m4b(os.path.join(cls.work, 'plain.m4b'), with_chapters=False)

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(cls.work, ignore_errors=True)
        shutil.rmtree(MEDIA, ignore_errors=True)

    def setUp(self):
        self.user = User.objects.create_user(username='u', password='pw')
        self.client.login(username='u', password='pw')

    def upload(self, *files):
        return self.client.post(reverse('upload_playlist'), {
            'name': 'Audiobook',
            'default_track_type': 'podcast',
            'tracks': list(files),
        }, HTTP_X_REQUESTED_WITH='XMLHttpRequest')

    def test_probe_reads_chapters_and_artist(self):
        info = m4b.probe(os.path.join(self.work, 'book.m4b'))
        self.assertEqual([c['title'] for c in info['chapters']], ['Opening', 'The Middle', 'The End'])
        self.assertEqual(info['artist'], 'Some Narrator')

    def test_m4b_becomes_one_track_per_chapter_in_order(self):
        response = self.upload(SimpleUploadedFile('My Book.m4b', self.with_chapters))
        self.assertEqual(response.status_code, 200, response.content)

        playlist = Playlist.objects.get(name='Audiobook')
        items = list(playlist.playlistitem_set.select_related('track').order_by('order'))
        self.assertEqual([i.track.name for i in items], ['Opening', 'The Middle', 'The End'])
        for item, expected in zip(items, [2, 3, 1]):
            track = item.track
            self.assertEqual(track.type, 'podcast')
            self.assertEqual(track.artist, 'Some Narrator')
            self.assertTrue(track.file.name.endswith('.m4a'))
            self.assertAlmostEqual(track.duration, expected, delta=0.1)
            self.assertEqual(track.file_size, os.path.getsize(track.file.path))
            # The stored piece really is playable audio of that length.
            real = m4b.probe(track.file.path)['duration']
            self.assertAlmostEqual(real, expected, delta=0.15)

    @override_settings(FILE_UPLOAD_MAX_MEMORY_SIZE=0)
    def test_large_upload_spooled_to_disk_is_split_too(self):
        response = self.upload(SimpleUploadedFile('My Book.m4b', self.with_chapters))
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(Track.objects.count(), 3)

    def test_m4b_without_chapters_is_a_single_track(self):
        response = self.upload(SimpleUploadedFile('Plain Book.m4b', self.without_chapters))
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(list(Track.objects.values_list('name', flat=True)), ['Plain Book'])

    def test_m4b_mixed_with_regular_files_keeps_upload_order(self):
        response = self.upload(
            SimpleUploadedFile('intro.mp3', b'not really audio'),
            SimpleUploadedFile('book.m4b', self.with_chapters),
        )
        self.assertEqual(response.status_code, 200, response.content)
        playlist = Playlist.objects.get(name='Audiobook')
        names = [i.track.name for i in playlist.playlistitem_set.order_by('order')]
        self.assertEqual(names, ['intro', 'Opening', 'The Middle', 'The End'])

    def test_unreadable_m4b_is_rejected_without_creating_anything(self):
        response = self.upload(SimpleUploadedFile('broken.m4b', b'garbage'))
        self.assertEqual(response.status_code, 400)
        self.assertIn('broken.m4b', response.content.decode())
        self.assertFalse(Playlist.objects.exists())
        self.assertFalse(Track.objects.exists())
