from django.utils import timezone

from player.models import Bookmark, Playlist, PlaylistItem, UserPlaybackState

from .utils import ApiTestCase, ms


class BookmarkTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)
        self.track = self.make_track(self.user, 'Episode', type='podcast')
        self.playlist = Playlist.objects.create(name='Show', owner=self.user)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track, order=0)

    def test_create_from_explicit_state(self):
        response = self.post_json('/api/bookmarks/', {
            'name': 'Good part', 'track_id': self.track.id, 'position': 61.5,
            'playlist_id': self.playlist.id, 'shuffle': True,
        })
        self.assertEqual(response.status_code, 201)
        bookmark = response.json()['bookmark']
        self.assertEqual(bookmark['name'], 'Good part')
        self.assertEqual(bookmark['track'], {'id': self.track.id, 'name': 'Episode'})
        self.assertEqual(bookmark['position'], 61.5)
        self.assertEqual(bookmark['playlist'], {'id': self.playlist.id, 'name': 'Show'})
        self.assertTrue(bookmark['shuffle'])

    def test_create_from_stored_playback_state(self):
        UserPlaybackState.objects.create(
            user=self.user, track=self.track, last_played_position=123.45, playlist=self.playlist,
        )
        response = self.post_json('/api/bookmarks/', {'name': 'My Test Bookmark'})
        self.assertEqual(response.status_code, 201)
        bookmark = Bookmark.objects.get(user=self.user, name='My Test Bookmark')
        self.assertEqual(bookmark.track, self.track)
        self.assertEqual(bookmark.position, 123.45)
        self.assertEqual(bookmark.playlist, self.playlist)

    def test_create_without_any_state(self):
        response = self.post_json('/api/bookmarks/', {'name': 'Will Not Be Created'})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()['error'], 'No current playback state to bookmark.')
        self.assertFalse(Bookmark.objects.exists())

    def test_create_requires_name(self):
        response = self.post_json('/api/bookmarks/', {'track_id': self.track.id})
        self.assertEqual(response.status_code, 400)
        self.assertIn('name', response.json()['errors'])

    def test_create_with_foreign_track(self):
        foreign = self.make_track(self.make_user('other'), 'Foreign')
        response = self.post_json('/api/bookmarks/', {'name': 'x', 'track_id': foreign.id})
        self.assertEqual(response.status_code, 404)

    def test_list_by_name_and_delete(self):
        b = Bookmark.objects.create(user=self.user, name='B', track=self.track)
        Bookmark.objects.create(user=self.user, name='A', track=self.track)
        Bookmark.objects.create(user=self.make_user('other'), name='Theirs', track=self.track)
        self.assertEqual([x['name'] for x in self.client.get('/api/bookmarks/').json()], ['A', 'B'])

        response = self.client.delete(f'/api/bookmarks/{b.id}/')
        self.assertEqual(response.json(), {'status': 'success', 'message': 'Bookmark deleted.'})
        self.assertEqual([x['name'] for x in self.client.get('/api/bookmarks/').json()], ['A'])
        self.assertEqual(self.client.delete(f'/api/bookmarks/{b.id}/').status_code, 404)

    def test_play_sets_playback_state_on_caller_device(self):
        bookmark = Bookmark.objects.create(
            user=self.user, name='Test Bookmark', track=self.track, position=99.9,
            playlist=self.playlist, shuffle=True,
        )
        before = ms(timezone.now())
        response = self.post_json(f'/api/bookmarks/{bookmark.id}/play/', {'device_id': 'dev-a', 'device_name': 'Laptop'})
        self.assertEqual(response.status_code, 200)
        state = response.json()['state']
        self.assertEqual(state['track']['id'], self.track.id)
        self.assertEqual(state['track']['name'], 'Episode')
        self.assertEqual(state['position'], 99.9)
        self.assertEqual(state['playlist'], {'id': self.playlist.id, 'name': 'Show'})
        self.assertTrue(state['shuffle'])
        # The caller autoplays it, so other devices should hand off.
        self.assertTrue(state['is_playing'])
        self.assertEqual(state['device_id'], 'dev-a')
        self.assertGreaterEqual(state['recorded_at_ms'], before - 1000)

        stored = UserPlaybackState.objects.get(user=self.user)
        self.assertEqual(stored.last_played_position, 99.9)
        self.assertEqual(stored.device_name, 'Laptop')

    def test_play_other_users_bookmark_is_404(self):
        theirs = Bookmark.objects.create(user=self.make_user('other'), name='x', track=self.track)
        self.assertEqual(self.post_json(f'/api/bookmarks/{theirs.id}/play/').status_code, 404)
