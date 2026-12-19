"""The playlists page's paged list: GET /api/playlists/?paged=1."""
from datetime import timedelta

from django.utils import timezone

from player.api import PLAYLISTS_PER_PAGE
from player.models import Playlist, PlaylistItem, UserTrackLastPlayed

from .utils import ApiTestCase


class PagedPlaylistListTest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('me')
        self.other = self.make_user('other')
        now = timezone.now()

        self.song = self.make_track(self.user, 'Song', artist='Band')
        self.talk = self.make_track(self.user, 'Talk', artist='Host')
        self.foreign = self.make_track(self.other, 'Foreign', artist='Band')

        self.alpha = self.playlist(self.user, 'alpha', [self.talk])
        self.beta = self.playlist(self.user, 'Beta', [self.song, self.talk])
        self.gamma = self.playlist(self.user, 'Gamma', [])
        self.shared = self.playlist(self.other, 'Shared', [self.foreign])
        self.shared.accessors.add(self.user)
        self.hidden = self.playlist(self.other, 'Hidden', [self.foreign])

        UserTrackLastPlayed.objects.create(user=self.user, track=self.talk, last_played=now - timedelta(days=2))
        UserTrackLastPlayed.objects.create(user=self.user, track=self.foreign, last_played=now)
        # Another user's plays don't count.
        UserTrackLastPlayed.objects.create(user=self.other, track=self.song, last_played=now + timedelta(days=1))

        Playlist.objects.filter(pk=self.alpha.pk).update(updated_at=now - timedelta(days=3))
        Playlist.objects.filter(pk=self.beta.pk).update(updated_at=now)
        Playlist.objects.filter(pk=self.gamma.pk).update(updated_at=now - timedelta(days=1))
        Playlist.objects.filter(pk=self.shared.pk).update(updated_at=now - timedelta(days=2))
        self.client.force_login(self.user)

    def playlist(self, owner, name, tracks):
        playlist = Playlist.objects.create(owner=owner, name=name)
        for order, track in enumerate(tracks):
            PlaylistItem.objects.create(playlist=playlist, track=track, order=order)
        return playlist

    def get(self, **params):
        response = self.client.get('/api/playlists/', {'paged': '1', **params})
        self.assertEqual(response.status_code, 200)
        return response.json()

    def names(self, **params):
        return [p['name'] for p in self.get(**params)['results']]

    def test_default_sort_is_last_played(self):
        # Shared (played today), then alpha and Beta (both hold Talk, played two
        # days ago; ties by name), then never played.
        self.assertEqual(self.names(), ['Shared', 'alpha', 'Beta', 'Gamma'])
        results = self.get()['results']
        self.assertIsNotNone(results[0]['last_played'])
        self.assertIsNone(results[3]['last_played'])

    def test_sort_by_name_ignores_case(self):
        self.assertEqual(self.names(sort='name'), ['alpha', 'Beta', 'Gamma', 'Shared'])

    def test_sort_by_last_modified(self):
        self.assertEqual(self.names(sort='last_modified'), ['Beta', 'Gamma', 'Shared', 'alpha'])

    def test_search(self):
        self.assertEqual(self.names(search='a', sort='name'), ['alpha', 'Beta', 'Gamma', 'Shared'])
        self.assertEqual(self.names(search='GAM'), ['Gamma'])

    def test_owner_filter(self):
        self.assertEqual(self.names(owner='mine', sort='name'), ['alpha', 'Beta', 'Gamma'])
        self.assertEqual(self.names(owner='shared'), ['Shared'])

    def test_artist_filter(self):
        self.assertEqual(self.names(artist='Band', sort='name'), ['Beta', 'Shared'])
        self.assertEqual(self.names(artist='Host', sort='name'), ['alpha', 'Beta'])

    def test_stats_not_inflated_by_last_played(self):
        beta = next(p for p in self.get()['results'] if p['name'] == 'Beta')
        self.assertEqual(beta['track_count'], 2)

    def test_pagination(self):
        for i in range(PLAYLISTS_PER_PAGE):
            self.playlist(self.user, f'Extra {i:02d}', [])
        first = self.get(sort='name')
        self.assertEqual(first['count'], PLAYLISTS_PER_PAGE + 4)
        self.assertEqual(first['num_pages'], 2)
        self.assertTrue(first['has_next'])
        self.assertEqual(len(first['results']), PLAYLISTS_PER_PAGE)
        second = self.get(sort='name', page='2')
        # alpha, Beta, Extra 00-09, Gamma, Shared: the last four on page 2.
        self.assertEqual(
            [p['name'] for p in second['results']],
            [f'Extra {PLAYLISTS_PER_PAGE - 2:02d}', f'Extra {PLAYLISTS_PER_PAGE - 1:02d}', 'Gamma', 'Shared'],
        )
        self.assertFalse(second['has_next'])

    def test_unpaged_list_unchanged(self):
        response = self.client.get('/api/playlists/')
        self.assertEqual(response.status_code, 200)
        body = response.json()
        self.assertIsInstance(body, list)
        self.assertEqual(len(body), 4)
        self.assertNotIn('last_played', body[0])
