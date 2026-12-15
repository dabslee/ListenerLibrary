from datetime import timedelta

from django.utils import timezone

from player.models import Playlist, PlaylistItem

from .utils import ApiTestCase


class PlaylistUpdatedAtTest(ApiTestCase):
    """Any change to a playlist's track list bumps updated_at (the playlist
    list can sort by it)."""

    def setUp(self):
        self.user = self.make_user('owner')
        self.client.force_login(self.user)
        self.track1 = self.make_track(self.user, 'Song One')
        self.track2 = self.make_track(self.user, 'Song Two')
        self.playlist = Playlist.objects.create(name='Mix', owner=self.user)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track1, order=0)
        self.url = f'/api/playlists/{self.playlist.id}/'
        self.backdate()

    def backdate(self):
        self.old = timezone.now() - timedelta(days=1)
        Playlist.objects.filter(pk=self.playlist.pk).update(updated_at=self.old)

    def assertTouched(self):
        self.playlist.refresh_from_db()
        self.assertGreater(self.playlist.updated_at, self.old)

    def test_adding_and_removing_track_touches_playlist(self):
        self.post_json(f'{self.url}tracks/', {'track_id': self.track2.id})
        self.assertTouched()
        self.backdate()
        self.post_json(f'{self.url}tracks/', {'track_id': self.track2.id})
        self.assertTouched()

    def test_remove_endpoint_touches_playlist(self):
        response = self.client.delete(f'{self.url}tracks/{self.track1.id}/')
        self.assertEqual(response.status_code, 200)
        self.assertTouched()

    def test_reorder_touches_playlist(self):
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track2, order=1)
        self.backdate()
        self.post_json(f'{self.url}reorder/', {'track_ids': [self.track2.id, self.track1.id]})
        self.assertTouched()

    def test_editing_tracks_touches_playlist(self):
        self.client.post(self.url, {'name': 'Mix', 'tracks': [self.track1.id, self.track2.id]})
        self.assertTouched()

    def test_playlist_list_has_updated_at(self):
        [summary] = self.client.get('/api/playlists/').json()
        self.assertEqual(summary['updated_at'], self.old.isoformat())
