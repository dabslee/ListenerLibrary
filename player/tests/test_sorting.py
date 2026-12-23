from datetime import timedelta

from django.utils import timezone

from player.models import Track, UserTrackLastPlayed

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


class LastModifiedSortingTest(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('testuser')
        self.old = self.make_track(self.user, 'A Old')
        self.mid = self.make_track(self.user, 'B Mid')
        self.new = self.make_track(self.user, 'C New')
        now = timezone.now()
        Track.objects.filter(pk=self.old.pk).update(updated_at=now - timedelta(days=2))
        Track.objects.filter(pk=self.mid.pk).update(updated_at=now - timedelta(days=1))
        Track.objects.filter(pk=self.new.pk).update(updated_at=now - timedelta(hours=1))
        self.client.force_login(self.user)

    def names(self):
        response = self.client.get('/api/tracks/', {'sort': 'last_modified'})
        self.assertEqual(response.status_code, 200)
        return [t['name'] for t in response.json()['results']]

    def test_newest_modified_first(self):
        self.assertEqual(self.names(), ['C New', 'B Mid', 'A Old'])

    def test_saving_a_track_bumps_it_to_the_top(self):
        self.old.name = 'A Old (edited)'
        self.old.save()
        self.assertEqual(self.names()[0], 'A Old (edited)')

    def test_editing_through_the_api_bumps_it_to_the_top(self):
        response = self.client.post(f'/api/tracks/{self.old.pk}/', {'name': 'A Old (renamed)'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.names()[0], 'A Old (renamed)')

    def test_track_dto_carries_updated_at(self):
        results = self.client.get('/api/tracks/', {'sort': 'last_modified'}).json()['results']
        self.old.refresh_from_db()
        self.assertEqual(results[-1]['updated_at'], self.old.updated_at.isoformat())

    def test_duration_repair_does_not_bump_it(self):
        # fix_track_durations saves only `duration`, which leaves updated_at.
        self.old.duration = 12.5
        self.old.save(update_fields=['duration'])
        self.assertEqual(self.names(), ['C New', 'B Mid', 'A Old'])
