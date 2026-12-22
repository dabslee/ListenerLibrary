"""Stored images (player/storage.py): resized WebP, one shared file per
distinct image; the compact_images and prune_media commands; files of a
failed playlist upload being deleted."""
import io
import os
import time
from unittest import mock

from django.conf import settings
from django.core.files.base import ContentFile
from django.core.files.storage import FileSystemStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from PIL import Image

from player.models import Playlist, PlaylistItem, Track
from player.storage import MAX_IMAGE_SIZE

from .utils import ApiTestCase, png_bytes, wav_bytes


def image_bytes(size=(1, 1), color=(0, 0, 0), mode='RGB', fmt='PNG'):
    buffer = io.BytesIO()
    Image.new(mode, size, color).save(buffer, format=fmt)
    return buffer.getvalue()


def stored(name):
    return bool(name) and Track._meta.get_field('icon').storage.exists(name)


def open_stored(name):
    storage = Track._meta.get_field('icon').storage
    with storage.open(name, 'rb') as handle:
        image = Image.open(io.BytesIO(handle.read()))
        image.load()
    return image


class ImageConversionTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()

    def icon(self, data, name='icon.png'):
        return self.make_track(self.user, 'T', icon=ContentFile(data, name=name)).icon.name

    def test_large_images_are_shrunk_to_fit_keeping_their_shape(self):
        name = self.icon(image_bytes((2000, 1000), fmt='JPEG'), 'photo.jpg')
        self.assertTrue(name.startswith('track_icons/') and name.endswith('.webp'))
        image = open_stored(name)
        self.assertEqual(image.format, 'WEBP')
        self.assertEqual(image.size, (MAX_IMAGE_SIZE, MAX_IMAGE_SIZE // 2))

    def test_a_phone_photo_is_turned_upright(self):
        for mode in ('RGB', 'L'):
            photo = Image.new(mode, (3000, 2000), 255 if mode == 'L' else (255, 255, 255))
            photo.paste(0, (0, 0, 3000, 1000))  # the top half is black
            exif = Image.Exif()
            exif[0x0112] = 6  # to be shown turned a quarter clockwise
            buffer = io.BytesIO()
            photo.save(buffer, format='JPEG', exif=exif)
            image = open_stored(self.icon(buffer.getvalue(), f'{mode}.jpg'))
            self.assertEqual(image.size, (341, MAX_IMAGE_SIZE))
            self.assertLess(max(image.convert('L').getpixel((300, y)) for y in (10, 500)), 20)
            self.assertGreater(min(image.convert('L').getpixel((40, y)) for y in (10, 500)), 235)

    def test_images_with_a_palette_keep_their_transparency(self):
        buffer = io.BytesIO()
        image = Image.new('P', (1000, 1000), 0)
        image.putpalette([255, 0, 0, 0, 0, 255])
        image.save(buffer, format='PNG', transparency=0)
        self.assertEqual(open_stored(self.icon(buffer.getvalue())).getpixel((5, 5))[3], 0)

    def test_small_images_are_never_upscaled(self):
        image = open_stored(self.icon(image_bytes((300, 200))))
        self.assertEqual(image.format, 'WEBP')
        self.assertEqual(image.size, (300, 200))

    def test_transparency_is_kept(self):
        image = open_stored(self.icon(image_bytes((10, 10), (0, 0, 0, 0), mode='RGBA')))
        self.assertEqual(image.mode, 'RGBA')

    def test_a_webp_that_fits_is_stored_unchanged(self):
        data = image_bytes((100, 100), (10, 20, 30), fmt='WEBP')
        name = self.icon(data, 'small.webp')
        with Track._meta.get_field('icon').storage.open(name, 'rb') as handle:
            self.assertEqual(handle.read(), data)

    def test_playlist_covers_are_converted_too(self):
        playlist = Playlist.objects.create(
            name='P', owner=self.user, image=ContentFile(image_bytes((1024, 1024)), name='cover.png'),
        )
        self.assertTrue(playlist.image.name.startswith('playlist_images/'))
        self.assertEqual(open_stored(playlist.image.name).size, (MAX_IMAGE_SIZE, MAX_IMAGE_SIZE))


class SharedImageTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def test_identical_icons_share_a_file(self):
        a = self.make_track(self.user, 'A', icon=ContentFile(png_bytes(), name='a.PNG'))
        b = self.make_track(self.user, 'B', icon=ContentFile(png_bytes(), name='b.png'))
        c = self.make_track(self.user, 'C', icon=ContentFile(png_bytes((9, 9, 9)), name='c.png'))
        self.assertEqual(b.icon.name, a.icon.name)
        self.assertNotEqual(c.icon.name, a.icon.name)

    def test_shared_icon_is_deleted_only_with_its_last_track(self):
        a = self.make_track(self.user, 'A', icon=ContentFile(png_bytes(), name='a.png'))
        b = self.make_track(self.user, 'B', icon=ContentFile(png_bytes(), name='b.png'))
        name = a.icon.name
        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(f'/api/tracks/{a.id}/')
        self.assertTrue(stored(name))
        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(f'/api/tracks/{b.id}/')
        self.assertFalse(stored(name))

    def test_replacing_an_icon_keeps_it_while_another_track_uses_it(self):
        a = self.make_track(self.user, 'A', icon=ContentFile(png_bytes(), name='a.png'))
        b = self.make_track(self.user, 'B', icon=ContentFile(png_bytes(), name='b.png'))
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(f'/api/tracks/{a.id}/', {
                'icon': SimpleUploadedFile('new.png', png_bytes((255, 0, 0)), content_type='image/png'),
            })
        self.assertEqual(response.status_code, 200)
        self.assertTrue(stored(b.icon.name))

    def test_reuploading_the_same_icon_keeps_the_file(self):
        a = self.make_track(self.user, 'A', icon=ContentFile(png_bytes(), name='a.png'))
        name = a.icon.name
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post(f'/api/tracks/{a.id}/', {
                'icon': SimpleUploadedFile('again.png', png_bytes(), content_type='image/png'),
            })
        self.assertEqual(response.status_code, 200)
        a.refresh_from_db()
        self.assertEqual(a.icon.name, name)
        self.assertTrue(stored(name))


class FailedPlaylistUploadTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.user.userprofile.storage_limit_gb = 1
        self.user.userprofile.save()
        self.client.force_login(self.user)

    def test_files_of_a_failed_upload_are_deleted(self):
        before = {
            d: set(os.listdir(os.path.join(settings.MEDIA_ROOT, d)))
            for d in ('tracks', 'track_icons', 'playlist_images')
            if os.path.isdir(os.path.join(settings.MEDIA_ROOT, d))
        }
        # The test runs inside a transaction, so deletions wait for its commit.
        with mock.patch.object(PlaylistItem.objects, 'create', side_effect=RuntimeError('boom')), \
                self.captureOnCommitCallbacks(execute=True):
            with self.assertLogs(level='ERROR'):
                response = self.client.post('/api/playlists/upload/', {
                    'name': 'Broken', 'default_track_type': 'song',
                    'image': SimpleUploadedFile('cover.png', png_bytes((4, 4, 4)), content_type='image/png'),
                    'default_track_icon': SimpleUploadedFile('i.png', png_bytes((5, 5, 5)), content_type='image/png'),
                    'tracks': [SimpleUploadedFile('a.wav', wav_bytes(1.0), content_type='audio/wav')],
                })
        self.assertEqual(response.status_code, 500)
        self.assertFalse(Track.objects.exists())
        for d in ('tracks', 'track_icons', 'playlist_images'):
            path = os.path.join(settings.MEDIA_ROOT, d)
            now = set(os.listdir(path)) if os.path.isdir(path) else set()
            self.assertEqual(now - before.get(d, set()), set(), d)


class CompactImagesCommandTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        # Images as stored before: one full-size PNG copy per row, under the
        # uploaded name.
        self.plain = FileSystemStorage()
        self.tracks, self.legacy = [], []
        for i in range(3):
            track = self.make_track(self.user, f'T{i}')
            legacy = self.plain.save(f'track_icons/cover_{i}.png', ContentFile(image_bytes((800, 800))))
            self.legacy.append(legacy)
            Track.objects.filter(pk=track.pk).update(icon=legacy)
            self.tracks.append(Track.objects.get(pk=track.pk))
        self.other = self.make_track(self.user, 'Other')
        self.other_legacy = self.plain.save('track_icons/other.png', ContentFile(png_bytes((1, 2, 3))))
        Track.objects.filter(pk=self.other.pk).update(icon=self.other_legacy)
        self.playlist = Playlist.objects.create(name='P', owner=self.user)
        Playlist.objects.filter(pk=self.playlist.pk).update(
            image=self.plain.save('playlist_images/p.png', ContentFile(image_bytes((800, 800)))),
        )

    def run_command(self, *args):
        out = io.StringIO()
        with self.captureOnCommitCallbacks(execute=True):
            call_command('compact_images', *args, stdout=out)
        return out.getvalue()

    def test_dry_run_changes_nothing(self):
        before = list(Track.objects.order_by('id').values_list('icon', 'updated_at'))
        output = self.run_command('--dry-run')
        self.assertIn('Would free', output)
        self.assertIn('4 to convert or merge into 2 files', output)
        self.assertEqual(list(Track.objects.order_by('id').values_list('icon', 'updated_at')), before)
        self.assertTrue(all(self.plain.exists(name) for name in self.legacy))

    def test_converts_and_merges_identical_images(self):
        updated = [t.updated_at for t in self.tracks]
        self.run_command()
        names = set()
        for track, was_updated in zip(self.tracks, updated):
            track.refresh_from_db()
            names.add(track.icon.name)
            self.assertEqual(track.updated_at, was_updated)  # not shown as modified
        self.assertEqual(len(names), 1)
        name = names.pop()
        self.assertTrue(name.endswith('.webp'))
        self.assertEqual(open_stored(name).size, (MAX_IMAGE_SIZE, MAX_IMAGE_SIZE))
        self.assertFalse(any(self.plain.exists(n) for n in self.legacy))
        self.other.refresh_from_db()
        self.assertTrue(self.other.icon.name.endswith('.webp') and stored(self.other.icon.name))
        self.assertFalse(self.plain.exists(self.other_legacy))
        self.playlist.refresh_from_db()
        self.assertTrue(self.playlist.image.name.startswith('playlist_images/'))
        self.assertTrue(stored(self.playlist.image.name))

    def test_new_uploads_reuse_converted_files_and_a_rerun_does_nothing(self):
        self.run_command()
        track = self.make_track(self.user, 'New', icon=ContentFile(image_bytes((800, 800)), name='x.png'))
        self.tracks[0].refresh_from_db()
        self.assertEqual(track.icon.name, self.tracks[0].icon.name)
        output = self.run_command()
        self.assertIn('0 converted or merged', output)
        self.assertIn('Freed 0 B in total', output)

    def test_missing_files_are_skipped(self):
        Track.objects.filter(pk=self.other.pk).update(icon='track_icons/gone.png')
        output = self.run_command()
        self.assertIn('1 missing', output)
        self.other.refresh_from_db()
        self.assertEqual(self.other.icon.name, 'track_icons/gone.png')


class PruneMediaCommandTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.plain = FileSystemStorage()
        self.track = self.make_track(self.user, 'Kept', icon=ContentFile(png_bytes(), name='i.png'))
        old = time.time() - 48 * 3600
        self.unused_audio = self.plain.save('tracks/orphan.mp3', ContentFile(b'audio'))
        self.unused_icon = self.plain.save('track_icons/orphan.png', ContentFile(b'icon'))
        for name in (self.unused_audio, self.unused_icon, self.track.file.name, self.track.icon.name):
            path = self.plain.path(name)
            os.utime(path, (old, old))
        self.recent = self.plain.save('tracks/uploading.mp3', ContentFile(b'audio'))

    def run_command(self, *args):
        out = io.StringIO()
        call_command('prune_media', *args, stdout=out)
        return out.getvalue()

    def test_dry_run_deletes_nothing(self):
        output = self.run_command('--dry-run')
        self.assertIn(f'would delete {self.unused_audio}', output)
        self.assertTrue(self.plain.exists(self.unused_audio) and self.plain.exists(self.unused_icon))

    def test_deletes_old_unused_files_only(self):
        self.run_command()
        self.assertFalse(self.plain.exists(self.unused_audio))
        self.assertFalse(self.plain.exists(self.unused_icon))
        self.assertTrue(self.plain.exists(self.track.file.name))
        self.assertTrue(self.plain.exists(self.track.icon.name))
        self.assertTrue(self.plain.exists(self.recent))  # may belong to an upload in progress
