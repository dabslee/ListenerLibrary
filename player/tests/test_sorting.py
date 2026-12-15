from datetime import timedelta

from django.utils import timezone

from player.models import UserTrackLastPlayed

from .utils import ApiTestCase


class SortingTest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('testuser')
        self.user2 = self.make_user('testuser2')

        self.track1 = self.make_track(self.user, 'Track 1')
        self.track2 = self.make_track(self.user, 'Track 2')
        self.track3 = self.make_track(self.user, 'Track 3')

        # Track 1 played by user 1 yesterday
        UserTrackLastPlayed.objects.create(user=self.user, track=self.track1, last_played=timezone.now() - timedelta(days=1))
        # Track 2 played by user 1 today
        UserTrackLastPlayed.objects.create(user=self.user, track=self.track2, last_played=timezone.now())
        # Track 3 never played by user 1
        # Track 3 played by user 2 today (should not affect user 1's sorting)
        UserTrackLastPlayed.objects.create(user=self.user2, track=self.track3, last_played=timezone.now())

    def test_last_played_sorting(self):
        self.client.force_login(self.user)
        response = self.client.get('/api/tracks/', {'sort': 'last_played'})
        self.assertEqual(response.status_code, 200)
        results = response.json()['results']
        # Track 2 (today), Track 1 (yesterday), Track 3 (never: nulls last)
        self.assertEqual([t['name'] for t in results], ['Track 2', 'Track 1', 'Track 3'])
        self.assertIsNotNone(results[0]['last_played'])
        self.assertIsNone(results[2]['last_played'])

    def test_default_sort_is_by_name(self):
        self.client.force_login(self.user)
        results = self.client.get('/api/tracks/').json()['results']
        self.assertEqual([t['name'] for t in results], ['Track 1', 'Track 2', 'Track 3'])
