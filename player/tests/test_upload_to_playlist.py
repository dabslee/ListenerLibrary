"""Uploading a track straight into playlists: POST /api/tracks/ with the
optional repeated `playlists` field."""
from datetime import timedelta

from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone

from player.models import Playlist, PlaylistItem, Track

from .utils import ApiTestCase, wav_bytes


class UploadTrackToPlaylistTest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('u')
        self.other = self.make_user('o')
        self.a = Playlist.objects.create(name='A', owner=self.user)
        self.b = Playlist.objects.create(name='B', owner=self.user)
        self.foreign = Playlist.objects.create(name='Theirs', owner=self.other)
        existing = self.make_track(self.user, 'Existing')
        PlaylistItem.objects.create(playlist=self.a, track=existing, order=5)
        self.client.force_login(self.user)

    def post(self, playlists):
        return self.client.post('/api/tracks/', {
            'name': 'New',
            'type': 'song',
            'file': SimpleUploadedFile('new.wav', wav_bytes()),
            'playlists': [p.id if isinstance(p, Playlist) else p for p in playlists],
        })

    def test_adds_new_track_to_end_of_selected_playlists(self):
        response = self.post([self.a, self.b])
        self.assertEqual(response.status_code, 201, response.content)
        track = Track.objects.get(name='New')
        self.assertEqual(PlaylistItem.objects.get(playlist=self.a, track=track).order, 6)
        self.assertEqual(PlaylistItem.objects.get(playlist=self.b, track=track).order, 0)
        # The response says which of the user's playlists now contain it.
        self.assertEqual(sorted(response.json()['track']['playlist_ids']), sorted([self.a.id, self.b.id]))

    def test_marks_the_playlists_modified(self):
        old = timezone.now() - timedelta(days=1)
        Playlist.objects.filter(pk__in=[self.a.pk, self.b.pk]).update(updated_at=old)
        self.post([self.a])
        self.a.refresh_from_db()
        self.b.refresh_from_db()
        self.assertGreater(self.a.updated_at, old)
        self.assertEqual(self.b.updated_at, old)

    def test_no_playlists_is_fine(self):
        response = self.post([])
        self.assertEqual(response.status_code, 201, response.content)
        track = Track.objects.get(name='New')
        self.assertFalse(PlaylistItem.objects.filter(track=track).exists())
        self.assertEqual(response.json()['track']['playlist_ids'], [])

    def test_cannot_add_to_someone_elses_playlist(self):
        response = self.post([self.foreign])
        self.assertEqual(response.status_code, 400)
        self.assertIn('playlists', response.json()['errors'])
        self.assertFalse(Track.objects.filter(name='New').exists())
        self.assertFalse(PlaylistItem.objects.filter(playlist=self.foreign).exists())

    def test_cannot_add_to_a_playlist_shared_with_me(self):
        # Accessors can listen to a shared playlist but not change it.
        self.foreign.accessors.add(self.user)
        response = self.post([self.foreign])
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Track.objects.filter(name='New').exists())

    def test_malformed_playlist_id_is_rejected(self):
        response = self.post(['abc'])
        self.assertEqual(response.status_code, 400)
        self.assertIn('playlists', response.json()['errors'])
        self.assertFalse(Track.objects.filter(name='New').exists())

    def test_library_lists_the_playlists_that_can_be_picked(self):
        # The upload page offers the user's own playlists, from /api/library/.
        playlists = self.client.get('/api/library/').json()['playlists']
        self.assertEqual({p['id'] for p in playlists}, {self.a.id, self.b.id})
