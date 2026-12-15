from django.test import Client

from player.models import Playlist, PlaylistItem, PodcastProgress

from .utils import ApiTestCase


class PlaylistAccessorTest(ApiTestCase):
    """Users a playlist is shared with (accessors) can view and play it, but
    only the owner can edit it."""

    def setUp(self):
        self.owner = self.make_user('owner')
        self.accessor = self.make_user('accessor')
        self.stranger = self.make_user('stranger')

        self.track1 = self.make_track(self.owner, 'Song One', duration=90)
        self.track2 = self.make_track(self.owner, 'Song Two', duration=150, type='podcast')

        self.playlist = Playlist.objects.create(name='Shared Playlist', owner=self.owner)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track1, order=0)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track2, order=1)
        self.playlist.accessors.add(self.accessor)

        self.detail_url = f'/api/playlists/{self.playlist.id}/'

    def as_user(self, user):
        client = Client()
        client.force_login(user)
        return client

    def test_owner_can_view(self):
        response = self.as_user(self.owner).get(self.detail_url)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertTrue(data['is_owner'])
        self.assertEqual(data['owner_username'], 'owner')
        self.assertEqual([t['id'] for t in data['items']], [self.track1.id, self.track2.id])
        self.assertTrue(all(t['is_owner'] for t in data['items']))

    def test_accessor_can_view_but_not_edit(self):
        client = self.as_user(self.accessor)
        response = client.get(self.detail_url)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertFalse(data['is_owner'])
        self.assertEqual(data['track_ids'], [self.track1.id, self.track2.id])
        # Accessors may stream but not download someone else's tracks.
        self.assertFalse(data['items'][0]['is_owner'])
        self.assertIsNone(data['items'][0]['download_url'])

        self.assertEqual(client.post(self.detail_url, {'name': 'Hijacked'}).status_code, 404)
        self.assertEqual(client.delete(self.detail_url).status_code, 404)
        self.assertEqual(
            self.post_json(f'{self.detail_url}reorder/', {'track_ids': [self.track2.id, self.track1.id]},
                           client=client).status_code,
            404,
        )
        self.assertEqual(
            self.post_json(f'{self.detail_url}tracks/', {'track_id': self.track1.id}, client=client).status_code,
            404,
        )
        self.assertEqual(client.delete(f'{self.detail_url}tracks/{self.track1.id}/').status_code, 404)
        self.playlist.refresh_from_db()
        self.assertEqual(self.playlist.name, 'Shared Playlist')
        self.assertEqual(self.playlist.playlistitem_set.count(), 2)

    def test_stranger_cannot_view(self):
        response = self.as_user(self.stranger).get(self.detail_url)
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json()['error'], 'Not found.')

    def test_accessor_can_stream_track_but_stranger_cannot(self):
        response = self.as_user(self.accessor).get(f'/track/{self.track1.id}/stream/')
        self.assertEqual(response.status_code, 200)
        b''.join(response.streaming_content)  # consume, closing the file
        response = self.as_user(self.stranger).get(f'/track/{self.track1.id}/stream/')
        self.assertEqual(response.status_code, 404)

    def test_accessor_cannot_download_track(self):
        response = self.as_user(self.accessor).get(f'/track/{self.track1.id}/download/')
        self.assertEqual(response.status_code, 404)

    def test_accessor_can_report_progress(self):
        response = self.post_json('/api/playback/', {'track_id': self.track2.id, 'position': 12},
                                  client=self.as_user(self.accessor))
        self.assertEqual(response.status_code, 200)
        self.assertEqual(PodcastProgress.objects.get(user=self.accessor, track=self.track2).position, 12)
        response = self.post_json('/api/playback/', {'track_id': self.track2.id, 'position': 12},
                                  client=self.as_user(self.stranger))
        self.assertEqual(response.status_code, 404)

    def test_total_duration_and_count(self):
        data = self.as_user(self.owner).get(self.detail_url).json()
        self.assertEqual(data['total_duration'], 240)
        self.assertEqual(data['track_count'], 2)

    def test_accessor_sees_playlist_in_list(self):
        response = self.as_user(self.accessor).get('/api/playlists/')
        self.assertEqual(response.status_code, 200)
        [summary] = response.json()
        self.assertEqual(summary['name'], 'Shared Playlist')
        self.assertFalse(summary['is_owner'])
        self.assertEqual(summary['track_count'], 2)
        self.assertEqual(summary['total_duration'], 240)

    def test_list_counts_not_inflated_by_several_accessors(self):
        self.playlist.accessors.add(self.stranger)
        [summary] = self.as_user(self.owner).get('/api/playlists/').json()
        self.assertEqual(summary['track_count'], 2)
        self.assertEqual(summary['total_duration'], 240)

    def test_stranger_does_not_see_playlist_in_list(self):
        response = self.as_user(self.stranger).get('/api/playlists/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    def test_accessor_can_search_shared_transcripts(self):
        from player.models import Transcript
        Transcript.objects.create(
            track=self.track2, status='completed',
            content='1\n00:00:01,000 --> 00:00:02,000\nshared words here\n',
        )
        hits = self.as_user(self.accessor).get('/api/transcripts/search/', {'q': 'shared'}).json()
        self.assertEqual([h['track']['id'] for h in hits], [self.track2.id])
        self.assertEqual(self.as_user(self.stranger).get('/api/transcripts/search/', {'q': 'shared'}).json(), [])
