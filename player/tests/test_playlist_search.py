from player.models import Playlist, PlaylistItem, Transcript

from .utils import ApiTestCase


class PlaylistSearchTest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

        self.track1 = self.make_track(self.user, 'Apple', artist='Artist A')
        self.track2 = self.make_track(self.user, 'Banana', artist='Artist B')
        self.track3 = self.make_track(self.user, 'Cherry', artist='Someone', type='podcast')
        Transcript.objects.create(track=self.track3, content='This is a cherry podcast transcript', status='completed')

        self.playlist = Playlist.objects.create(name='My Playlist', owner=self.user)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track1, order=0)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track2, order=1)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track3, order=2)

        self.url = f'/api/playlists/{self.playlist.id}/'

    def test_playlist_title_search(self):
        response = self.client.get(self.url, {'search': 'Apple'})
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual([t['name'] for t in data['items']], ['Apple'])
        # track_ids is never filtered: the player queues the whole playlist.
        self.assertEqual(data['track_ids'], [self.track1.id, self.track2.id, self.track3.id])
        # The summary stats describe the whole playlist too.
        self.assertEqual(data['track_count'], 3)

    def test_playlist_artist_search(self):
        data = self.client.get(self.url, {'search': 'artist b'}).json()
        self.assertEqual([t['name'] for t in data['items']], ['Banana'])

    def test_search_does_not_match_transcripts(self):
        # Transcript text is searched separately (/api/transcripts/search/).
        data = self.client.get(self.url, {'search': 'podcast transcript'}).json()
        self.assertEqual(data['items'], [])

    def test_items_carry_transcript_status_and_order(self):
        data = self.client.get(self.url).json()
        self.assertEqual([t['name'] for t in data['items']], ['Apple', 'Banana', 'Cherry'])
        self.assertEqual([t['transcript_status'] for t in data['items']], ['none', 'none', 'completed'])
