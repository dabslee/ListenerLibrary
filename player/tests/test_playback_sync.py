from datetime import timedelta

from django.conf import settings
from django.test import Client
from django.utils import timezone

from player.models import (
    Playlist, PlaylistItem, PodcastProgress, UserPlaybackState, UserTrackLastPlayed,
)

from .utils import ApiTestCase, ms

PLAYBACK_URL = '/api/playback/'
LEGACY_URL = '/api/update_playback_state/'


class PlaybackSyncTests(ApiTestCase):
    """Recency-based conflict resolution for playback state sync.

    Devices replaying progress captured while offline send a recorded_at
    timestamp; the server keeps whichever state (cloud or replayed) is newer.
    """

    def setUp(self):
        self.user = self.make_user()
        self.podcast = self.make_track(self.user, 'Podcast', type='podcast', duration=600)
        self.song = self.make_track(self.user, 'Song', type='song', duration=180)
        self.client.force_login(self.user)

    def post_state(self, url=PLAYBACK_URL, **payload):
        return self.post_json(url, payload)

    def test_no_recorded_at_behaves_as_before(self):
        response = self.post_state(track_id=self.song.id, position=12.5)
        self.assertEqual(response.status_code, 200)
        data = response.json()
        self.assertEqual(data['status'], 'success')
        self.assertTrue(data['applied_state'])
        self.assertFalse(data['applied_podcast'])
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertEqual(state.track_id, self.song.id)
        self.assertEqual(state.last_played_position, 12.5)
        # Songs keep no resume position.
        self.assertFalse(PodcastProgress.objects.filter(user=self.user).exists())

    def test_podcast_updates_progress(self):
        response = self.post_state(track_id=self.podcast.id, position=77.7)
        self.assertTrue(response.json()['applied_podcast'])
        self.assertEqual(PodcastProgress.objects.get(user=self.user, track=self.podcast).position, 77.7)
        self.assertEqual(UserPlaybackState.objects.get(user=self.user).track_id, self.podcast.id)

    def test_response_includes_state_and_server_time(self):
        before = ms(timezone.now())
        response = self.post_state(
            track_id=self.podcast.id, position=30, shuffle=True, is_playing=True,
            device_id='dev-a', device_name='Chrome on Windows',
        )
        data = response.json()
        self.assertGreaterEqual(data['server_time_ms'], before)
        state = data['state']
        self.assertEqual(state['track']['id'], self.podcast.id)
        self.assertEqual(state['track']['position'], 30)
        self.assertEqual(state['position'], 30)
        self.assertTrue(state['shuffle'])
        self.assertTrue(state['is_playing'])
        self.assertEqual(state['device_id'], 'dev-a')
        self.assertEqual(state['device_name'], 'Chrome on Windows')
        self.assertIsNone(state['playlist'])
        self.assertGreaterEqual(state['recorded_at_ms'], before - 1000)

    def test_get_playback(self):
        response = self.client.get(PLAYBACK_URL)
        self.assertEqual(response.status_code, 200)
        self.assertIsNone(response.json()['state'])
        self.assertIn('server_time_ms', response.json())

        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        UserPlaybackState.objects.create(
            user=self.user, track=self.song, last_played_position=9, playlist=playlist,
            device_id='dev-a', device_name='Phone',
        )
        state = self.client.get(PLAYBACK_URL).json()['state']
        self.assertEqual(state['track']['id'], self.song.id)
        self.assertEqual(state['playlist'], {'id': playlist.id, 'name': 'Mix'})
        self.assertEqual(state['device_name'], 'Phone')
        self.assertFalse(state['is_playing'])

    def test_newer_replay_overwrites_older_cloud_state(self):
        old = timezone.now() - timedelta(hours=2)
        UserPlaybackState.objects.create(
            user=self.user, track=self.song, last_played_position=5, recorded_at=old,
        )
        newer = timezone.now() - timedelta(hours=1)
        response = self.post_state(track_id=self.podcast.id, position=99, recorded_at=ms(newer))
        self.assertTrue(response.json()['applied_state'])
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertEqual(state.track_id, self.podcast.id)
        self.assertEqual(state.last_played_position, 99)

    def test_stale_replay_does_not_overwrite_newer_cloud_state(self):
        recent = timezone.now() - timedelta(minutes=5)
        UserPlaybackState.objects.create(
            user=self.user, track=self.song, last_played_position=50, recorded_at=recent,
        )
        PodcastProgress.objects.create(
            user=self.user, track=self.podcast, position=300, recorded_at=recent,
        )
        stale = timezone.now() - timedelta(hours=3)
        response = self.post_state(track_id=self.podcast.id, position=10, recorded_at=ms(stale))
        data = response.json()
        self.assertFalse(data['applied_state'])
        self.assertFalse(data['applied_podcast'])
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertEqual(state.track_id, self.song.id)
        self.assertEqual(state.last_played_position, 50)
        self.assertEqual(PodcastProgress.objects.get(user=self.user, track=self.podcast).position, 300)
        # The response reports the state that won.
        self.assertEqual(data['state']['track']['id'], self.song.id)

    def test_podcast_only_updates_progress_but_not_current_track(self):
        UserPlaybackState.objects.create(
            user=self.user, track=self.song, last_played_position=42,
            recorded_at=timezone.now() - timedelta(hours=5),
        )
        response = self.post_state(
            track_id=self.podcast.id, position=120,
            recorded_at=ms(timezone.now()), podcast_only=True,
        )
        data = response.json()
        self.assertFalse(data['applied_state'])
        self.assertTrue(data['applied_podcast'])
        # Current-track state untouched even though the replay was newer.
        self.assertEqual(UserPlaybackState.objects.get(user=self.user).track_id, self.song.id)
        self.assertEqual(PodcastProgress.objects.get(user=self.user, track=self.podcast).position, 120)

    def test_last_played_only_moves_forward(self):
        recent = timezone.now() - timedelta(minutes=1)
        UserTrackLastPlayed.objects.create(user=self.user, track=self.podcast, last_played=recent)
        stale = timezone.now() - timedelta(days=1)
        self.post_state(track_id=self.podcast.id, position=1, recorded_at=ms(stale))
        last = UserTrackLastPlayed.objects.get(user=self.user, track=self.podcast)
        self.assertEqual(last.last_played, recent)

        self.post_state(track_id=self.podcast.id, position=2)
        last.refresh_from_db()
        self.assertGreater(last.last_played, recent)

    def test_future_timestamp_clamped_to_now(self):
        future = timezone.now() + timedelta(days=365)
        self.post_state(track_id=self.song.id, position=1, recorded_at=ms(future))
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertLessEqual(state.recorded_at, timezone.now())
        # A fast clock must not lock out subsequent normal updates.
        response = self.post_state(track_id=self.podcast.id, position=2)
        self.assertTrue(response.json()['applied_state'])

    def test_invalid_recorded_at_falls_back_to_now(self):
        response = self.post_state(track_id=self.song.id, position=3, recorded_at='not-a-number')
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['applied_state'])

    def test_invalid_data(self):
        self.assertEqual(self.post_state(track_id=self.song.id).status_code, 400)
        self.assertEqual(self.post_state(position=50).status_code, 400)
        self.assertEqual(self.post_state(track_id='abc', position=1).status_code, 400)
        response = self.client.post(PLAYBACK_URL, data='this is not json', content_type='application/json')
        self.assertEqual(response.status_code, 400)
        self.assertIn('error', response.json())

    def test_unknown_or_foreign_track_is_404(self):
        stranger = self.make_user('stranger')
        foreign = self.make_track(stranger, 'Foreign')
        self.assertEqual(self.post_state(track_id=foreign.id, position=1).status_code, 404)
        self.assertEqual(self.post_state(track_id=999999, position=1).status_code, 404)

    def test_progress_is_saved_when_the_playlist_is_gone(self):
        response = self.post_state(track_id=self.podcast.id, position=42, playlist_id=999999)
        self.assertEqual(response.status_code, 200)
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertEqual((state.track_id, state.playlist_id), (self.podcast.id, None))
        self.assertEqual(PodcastProgress.objects.get(user=self.user, track=self.podcast).position, 42)

    def test_playlist_is_stored(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        self.post_state(track_id=self.song.id, position=1, playlist_id=playlist.id, shuffle=True)
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertEqual(state.playlist_id, playlist.id)
        self.assertTrue(state.shuffle)

    def test_accessor_can_report_progress_for_shared_track(self):
        accessor = self.make_user('accessor')
        playlist = Playlist.objects.create(name='Shared', owner=self.user)
        PlaylistItem.objects.create(playlist=playlist, track=self.podcast, order=0)
        playlist.accessors.add(accessor)
        client = Client()
        client.force_login(accessor)
        response = self.post_json(
            PLAYBACK_URL, {'track_id': self.podcast.id, 'position': 15, 'playlist_id': playlist.id},
            client=client,
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(PodcastProgress.objects.get(user=accessor, track=self.podcast).position, 15)
        # The accessor's state is theirs alone; the owner's is untouched.
        self.assertEqual(UserPlaybackState.objects.get(user=accessor).playlist_id, playlist.id)
        self.assertFalse(UserPlaybackState.objects.filter(user=self.user).exists())

    def test_legacy_alias_works(self):
        response = self.post_state(LEGACY_URL, track_id=self.song.id, position=4)
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['applied_state'])


class ActiveDeviceGuardTests(ApiTestCase):
    """A paused/idle device must not replace the state of a device that is
    playing (reported is_playing under 30 s ago); starting playback always
    takes over."""

    def setUp(self):
        self.user = self.make_user()
        self.song = self.make_track(self.user, 'Song')
        self.other_song = self.make_track(self.user, 'Other Song')
        self.client.force_login(self.user)

    def playing_elsewhere(self, age=timedelta(seconds=5), is_playing=True):
        UserPlaybackState.objects.create(
            user=self.user, track=self.song, last_played_position=100,
            recorded_at=timezone.now() - age, is_playing=is_playing,
            device_id='phone', device_name='Phone',
        )

    def post_state(self, **payload):
        payload.setdefault('track_id', self.other_song.id)
        payload.setdefault('position', 3)
        payload.setdefault('device_id', 'laptop')
        payload.setdefault('device_name', 'Laptop')
        return self.post_json(PLAYBACK_URL, payload)

    def test_paused_device_cannot_clobber_playing_device(self):
        self.playing_elsewhere()
        data = self.post_state(is_playing=False).json()
        self.assertFalse(data['applied_state'])
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertEqual(state.device_id, 'phone')
        self.assertEqual(state.track_id, self.song.id)
        self.assertEqual(data['state']['device_name'], 'Phone')

    def test_starting_playback_takes_over(self):
        self.playing_elsewhere()
        data = self.post_state(is_playing=True).json()
        self.assertTrue(data['applied_state'])
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertEqual(state.device_id, 'laptop')
        self.assertTrue(state.is_playing)
        self.assertEqual(state.track_id, self.other_song.id)

    def test_stale_playing_device_no_longer_blocks(self):
        # The phone said it was playing 31 s ago and has gone quiet since.
        self.playing_elsewhere(age=timedelta(seconds=31))
        data = self.post_state(is_playing=False).json()
        self.assertTrue(data['applied_state'])
        self.assertEqual(UserPlaybackState.objects.get(user=self.user).device_id, 'laptop')

    def test_paused_other_device_does_not_block(self):
        self.playing_elsewhere(is_playing=False)
        self.assertTrue(self.post_state(is_playing=False).json()['applied_state'])

    def test_same_device_can_pause_itself(self):
        self.playing_elsewhere()
        data = self.post_state(device_id='phone', is_playing=False).json()
        self.assertTrue(data['applied_state'])
        self.assertFalse(UserPlaybackState.objects.get(user=self.user).is_playing)

    def test_requests_without_device_id_are_not_guarded(self):
        # Legacy clients send no device id.
        self.playing_elsewhere()
        self.assertTrue(self.post_state(device_id='', is_playing=False).json()['applied_state'])

    def test_blocked_update_still_records_podcast_progress(self):
        podcast = self.make_track(self.user, 'Podcast', type='podcast')
        self.playing_elsewhere()
        data = self.post_state(track_id=podcast.id, position=40, is_playing=False).json()
        self.assertFalse(data['applied_state'])
        self.assertTrue(data['applied_podcast'])
        self.assertEqual(PodcastProgress.objects.get(user=self.user, track=podcast).position, 40)


    def test_heartbeat_loses_to_a_takeover_it_has_not_seen(self):
        # The laptop's heartbeat read the state before the phone took over;
        # its capture is newer than the takeover but must not undo it.
        self.playing_elsewhere(age=timedelta(seconds=1))
        stored = UserPlaybackState.objects.get(user=self.user)
        seen = ms(stored.recorded_at) - 2000
        data = self.post_state(
            is_playing=True, recorded_at=ms(timezone.now()), seen_recorded_at_ms=seen,
        ).json()
        self.assertFalse(data['applied_state'])
        self.assertEqual(UserPlaybackState.objects.get(user=self.user).device_id, 'phone')
        self.assertEqual(data['state']['device_id'], 'phone')

    def test_heartbeat_that_saw_the_stored_state_applies(self):
        self.playing_elsewhere(age=timedelta(seconds=1))
        stored = UserPlaybackState.objects.get(user=self.user)
        data = self.post_state(is_playing=True, seen_recorded_at_ms=ms(stored.recorded_at)).json()
        self.assertTrue(data['applied_state'])
        self.assertEqual(UserPlaybackState.objects.get(user=self.user).device_id, 'laptop')

    def test_heartbeat_over_its_own_newer_state_applies(self):
        # The stored row is this device's own: nothing to protect.
        self.playing_elsewhere(age=timedelta(seconds=1))
        data = self.post_state(device_id='phone', is_playing=True, seen_recorded_at_ms=0).json()
        self.assertTrue(data['applied_state'])

    def test_heartbeat_with_no_stored_state_applies(self):
        self.assertTrue(self.post_state(is_playing=True, seen_recorded_at_ms=0).json()['applied_state'])

    def test_legacy_alias_ignores_seen_recorded_at(self):
        UserPlaybackState.objects.create(
            user=self.user, track=self.song, last_played_position=100,
            recorded_at=timezone.now() - timedelta(seconds=60), device_id='phone',
        )
        data = self.post_json(LEGACY_URL, {
            'track_id': self.other_song.id, 'position': 3, 'seen_recorded_at_ms': 0,
        }).json()
        self.assertTrue(data['applied_state'])

class PlaybackCsrfTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.song = self.make_track(self.user, 'Song')
        self.csrf_client = Client(enforce_csrf_checks=True)
        self.csrf_client.force_login(self.user)

    def test_new_endpoint_requires_csrf(self):
        response = self.post_json(PLAYBACK_URL, {'track_id': self.song.id, 'position': 1}, client=self.csrf_client)
        self.assertEqual(response.status_code, 403)
        self.assertIn('error', response.json())
        self.assertFalse(UserPlaybackState.objects.filter(user=self.user).exists())

    def test_new_endpoint_accepts_token(self):
        self.csrf_client.get('/api/session/')
        token = self.csrf_client.cookies[settings.CSRF_COOKIE_NAME].value
        response = self.post_json(
            PLAYBACK_URL, {'track_id': self.song.id, 'position': 1},
            client=self.csrf_client, HTTP_X_CSRFTOKEN=token,
        )
        self.assertEqual(response.status_code, 200)

    def test_legacy_alias_stays_csrf_exempt(self):
        # Pages cached by the old service worker keep posting here without a
        # token during the rollout.
        response = self.post_json(LEGACY_URL, {'track_id': self.song.id, 'position': 1}, client=self.csrf_client)
        self.assertEqual(response.status_code, 200)
