from player.models import Playlist, PlaylistItem, Transcript

from .utils import ApiTestCase


class TranscriptSearchAPITest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

        self.track = self.make_track(self.user, 'Test Track', type='podcast')
        self.transcript_content = """1
00:00:01,000 --> 00:00:04,000
Hello this is a test transcript.

2
00:01:05,000 --> 00:01:08,000
Searching for the keyword apple here.
"""
        Transcript.objects.create(track=self.track, content=self.transcript_content, status='completed')

        self.playlist = Playlist.objects.create(name='Test Playlist', owner=self.user)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track, order=0)
        self.url = '/api/transcripts/search/'

    def test_search_transcripts_success(self):
        response = self.client.get(self.url, {'q': 'apple'})
        self.assertEqual(response.status_code, 200)
        [hit] = response.json()
        self.assertEqual(hit['track']['id'], self.track.id)
        self.assertEqual(hit['track']['name'], 'Test Track')
        self.assertIn('apple', hit['text'])
        self.assertEqual(hit['start_time'], 65.0)
        self.assertEqual(hit['start_time_formatted'], '00:01:05')

    def test_search_transcripts_with_playlist(self):
        response = self.client.get(self.url, {'q': 'apple', 'playlist_id': self.playlist.id})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()), 1)

        # A different playlist (not containing the track) finds nothing.
        other_playlist = Playlist.objects.create(name='Other', owner=self.user)
        response = self.client.get(self.url, {'q': 'apple', 'playlist_id': other_playlist.id})
        self.assertEqual(response.json(), [])

    def test_numbers_are_looked_for_in_the_text_only(self):
        def srt(number, text):
            return f'{number}\n00:00:01,000 --> 00:00:02,000\n{text}\n'

        # Enough of these to use up the search on their own.
        for i in range(12):
            other = self.make_track(self.user, f'Long {i}')
            Transcript.objects.create(track=other, content=srt(1984, 'Nothing here'), status='completed')
        book = self.make_track(self.user, 'Orwell')
        Transcript.objects.create(track=book, content=srt(1, 'It was') + '\n' + srt(2, '1984'), status='completed')
        hits = self.client.get(self.url, {'q': '1984'}).json()
        self.assertEqual([(h['track']['name'], h['text']) for h in hits], [('Orwell', '1984')])

    def test_quotes_are_found_however_they_are_typed(self):
        for i, text in enumerate(('I don\u2019t (know)', "I don't (know)")):
            Transcript.objects.create(
                track=self.make_track(self.user, f'Quotes {i}'), content=f'1\n00:00:01,000 --> 00:00:02,000\n{text}\n', status='completed',
            )
        for query in ('DON\u2019T (know)', "don't (know)"):
            hits = self.client.get(self.url, {'q': query}).json()
            self.assertEqual([h['track']['name'] for h in hits], ['Quotes 0', 'Quotes 1'])

    def test_search_transcripts_min_length(self):
        response = self.client.get(self.url, {'q': 'a'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), [])

    def test_search_results_are_capped(self):
        content = ''.join(
            f'{i}\n00:00:{i:02d},000 --> 00:00:{i:02d},500\nrepeat word\n\n' for i in range(1, 40)
        )
        Transcript.objects.filter(track=self.track).update(content=content)
        self.assertEqual(len(self.client.get(self.url, {'q': 'repeat'}).json()), 20)

    def test_other_users_transcripts_are_not_searched(self):
        stranger = self.make_user('stranger')
        theirs = self.make_track(stranger, 'Theirs')
        Transcript.objects.create(track=theirs, content=self.transcript_content.replace('apple', 'pear'), status='completed')
        self.assertEqual(self.client.get(self.url, {'q': 'pear'}).json(), [])


class PlaylistsPageTranscriptSearchTest(ApiTestCase):
    """in_playlists=1: hits only from tracks in playlists the user can open,
    one per playlist, each naming its playlist."""

    def setUp(self):
        self.user = self.make_user('me')
        self.other = self.make_user('other')
        self.client.force_login(self.user)
        srt = '1\n00:00:02,000 --> 00:00:04,000\nthe apple tree\n'
        self.in_two = self.make_track(self.user, 'In Two')
        self.loose = self.make_track(self.user, 'Loose')
        self.theirs = self.make_track(self.other, 'Theirs')
        for track in (self.in_two, self.loose, self.theirs):
            Transcript.objects.create(track=track, content=srt, status='completed')
        self.zeta = Playlist.objects.create(name='zeta', owner=self.user)
        self.alpha = Playlist.objects.create(name='Alpha', owner=self.user)
        self.shared = Playlist.objects.create(name='Shared', owner=self.other)
        self.shared.accessors.add(self.user)
        self.hidden = Playlist.objects.create(name='Hidden', owner=self.other)
        PlaylistItem.objects.create(playlist=self.zeta, track=self.in_two, order=0)
        PlaylistItem.objects.create(playlist=self.alpha, track=self.in_two, order=0)
        PlaylistItem.objects.create(playlist=self.shared, track=self.theirs, order=0)
        # A playlist the user can't open doesn't make its tracks searchable here.
        PlaylistItem.objects.create(playlist=self.hidden, track=self.loose, order=0)

    def test_hits_name_their_playlist(self):
        hits = self.client.get('/api/transcripts/search/', {'q': 'apple', 'in_playlists': '1'}).json()
        pairs = sorted((h['track']['name'], h['playlist']['name']) for h in hits)
        self.assertEqual(pairs, [('In Two', 'Alpha'), ('In Two', 'zeta'), ('Theirs', 'Shared')])
        self.assertEqual(hits[0]['start_time'], 2.0)

    def test_library_search_has_no_playlist(self):
        hits = self.client.get('/api/transcripts/search/', {'q': 'apple'}).json()
        self.assertEqual(len(hits), 3)
        self.assertNotIn('playlist', hits[0])
