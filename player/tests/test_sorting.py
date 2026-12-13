from django.test import TestCase
from django.contrib.auth.models import User
from player.models import Track, UserTrackLastPlayed
from django.utils import timezone
from datetime import timedelta

class SortingTest(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='testuser', password='password')
        self.user2 = User.objects.create_user(username='testuser2', password='password')

        self.track1 = Track.objects.create(name='Track 1', owner=self.user, type='song')
        self.track2 = Track.objects.create(name='Track 2', owner=self.user, type='song')
        self.track3 = Track.objects.create(name='Track 3', owner=self.user, type='song')

        # Track 1 played by user 1 yesterday
        UserTrackLastPlayed.objects.create(user=self.user, track=self.track1, last_played=timezone.now() - timedelta(days=1))
        # Track 2 played by user 1 today
        UserTrackLastPlayed.objects.create(user=self.user, track=self.track2, last_played=timezone.now())
        # Track 3 never played by user 1

        # Track 3 played by user 2 today (should not affect user 1's sorting)
        UserTrackLastPlayed.objects.create(user=self.user2, track=self.track3, last_played=timezone.now())

    def test_last_played_sorting(self):
        self.client.login(username='testuser', password='password')
        response = self.client.get('/?sort=last_played')
        self.assertEqual(response.status_code, 200)

        tracks = list(response.context['tracks'].object_list)
        # Expected order: Track 2 (today), Track 1 (yesterday), Track 3 (never)
        # Currently, Track 3 might be first or in some other order depending on DB null handling

        self.assertEqual(tracks[0].name, 'Track 2')
        self.assertEqual(tracks[1].name, 'Track 1')
        self.assertEqual(tracks[2].name, 'Track 3')


class LastModifiedSortingTest(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='testuser', password='password')
        self.old = Track.objects.create(name='A Old', owner=self.user, type='song')
        self.mid = Track.objects.create(name='B Mid', owner=self.user, type='song')
        self.new = Track.objects.create(name='C New', owner=self.user, type='song')
        now = timezone.now()
        Track.objects.filter(pk=self.old.pk).update(updated_at=now - timedelta(days=2))
        Track.objects.filter(pk=self.mid.pk).update(updated_at=now - timedelta(days=1))
        Track.objects.filter(pk=self.new.pk).update(updated_at=now)
        self.client.login(username='testuser', password='password')

    def names(self):
        response = self.client.get('/?sort=last_modified')
        self.assertEqual(response.status_code, 200)
        return [t.name for t in response.context['tracks'].object_list]

    def test_newest_modified_first(self):
        self.assertEqual(self.names(), ['C New', 'B Mid', 'A Old'])

    def test_saving_a_track_bumps_it_to_the_top(self):
        self.old.name = 'A Old (edited)'
        self.old.save()
        self.assertEqual(self.names()[0], 'A Old (edited)')
