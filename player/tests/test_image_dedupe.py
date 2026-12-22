"""Identical track icons and playlist covers share one stored file
(player/storage.py), and the dedupe_images command merges ones stored before."""
import hashlib
import io

from django.core.files.base import ContentFile
from django.core.files.storage import FileSystemStorage
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command

from player.models import Playlist, Track

from .utils import ApiTestCase, png_bytes


def stored(name):
    return bool(name) and Track._meta.get_field('icon').storage.exists(name)


class SharedImageTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def test_identical_icons_share_a_file_named_by_content(self):
        a = self.make_track(self.user, 'A', icon=ContentFile(png_bytes(), name='a.PNG'))
        b = self.make_track(self.user, 'B', icon=ContentFile(png_bytes(), name='b.png'))
        c = self.make_track(self.user, 'C', icon=ContentFile(png_bytes((9, 9, 9)), name='c.png'))
        digest = hashlib.sha256(png_bytes()).hexdigest()
        self.assertEqual(a.icon.name, f'track_icons/{digest}.png')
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


class DedupeImagesCommandTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        # Files as they were stored before deduplication: one copy per row,
        # under the uploaded name.
        self.plain = FileSystemStorage()
        self.tracks = []
        self.legacy = []
        for i in range(3):
            track = self.make_track(self.user, f'T{i}')
            legacy = self.plain.save(f'track_icons/cover_{i}.png', ContentFile(png_bytes()))
            self.legacy.append(legacy)
            Track.objects.filter(pk=track.pk).update(icon=legacy)
            self.tracks.append(Track.objects.get(pk=track.pk))
        self.other = self.make_track(self.user, 'Other')
        self.other_legacy = self.plain.save('track_icons/other.png', ContentFile(png_bytes((1, 2, 3))))
        Track.objects.filter(pk=self.other.pk).update(icon=self.other_legacy)
        self.playlist = Playlist.objects.create(name='P', owner=self.user)
        Playlist.objects.filter(pk=self.playlist.pk).update(
            image=self.plain.save('playlist_images/p.png', ContentFile(png_bytes())),
        )

    def run_command(self, *args):
        out = io.StringIO()
        with self.captureOnCommitCallbacks(execute=True):
            call_command('dedupe_images', *args, stdout=out)
        return out.getvalue()

    def test_dry_run_changes_nothing(self):
        before = list(Track.objects.order_by('id').values_list('icon', 'updated_at'))
        output = self.run_command('--dry-run')
        self.assertIn('Would free', output)
        self.assertEqual(list(Track.objects.order_by('id').values_list('icon', 'updated_at')), before)
        self.assertTrue(all(self.plain.exists(name) for name in self.legacy))

    def test_merges_identical_icons_into_one_content_named_file(self):
        updated = [t.updated_at for t in self.tracks]
        self.run_command()
        target = f'track_icons/{hashlib.sha256(png_bytes()).hexdigest()}.png'
        for track, was_updated in zip(self.tracks, updated):
            track.refresh_from_db()
            self.assertEqual(track.icon.name, target)
            self.assertEqual(track.updated_at, was_updated)  # not shown as modified
        self.assertTrue(stored(target))
        self.assertFalse(any(self.plain.exists(name) for name in self.legacy))
        # A distinct icon is renamed to its content name, not merged.
        self.other.refresh_from_db()
        self.assertEqual(self.other.icon.name, f'track_icons/{hashlib.sha256(png_bytes((1, 2, 3))).hexdigest()}.png')
        self.assertTrue(stored(self.other.icon.name))
        self.assertFalse(self.plain.exists(self.other_legacy))
        # Playlist covers are deduplicated in their own folder.
        self.playlist.refresh_from_db()
        self.assertEqual(self.playlist.image.name, f'playlist_images/{hashlib.sha256(png_bytes()).hexdigest()}.png')
        self.assertTrue(stored(self.playlist.image.name))

    def test_new_uploads_reuse_merged_files_and_a_rerun_does_nothing(self):
        self.run_command()
        track = self.make_track(self.user, 'New', icon=ContentFile(png_bytes(), name='x.png'))
        self.tracks[0].refresh_from_db()
        self.assertEqual(track.icon.name, self.tracks[0].icon.name)
        output = self.run_command()
        self.assertIn('Freed 0 B in total', output)

    def test_missing_files_are_skipped(self):
        Track.objects.filter(pk=self.other.pk).update(icon='track_icons/gone.png')
        output = self.run_command()
        self.assertIn('1 missing', output)
        self.other.refresh_from_db()
        self.assertEqual(self.other.icon.name, 'track_icons/gone.png')
