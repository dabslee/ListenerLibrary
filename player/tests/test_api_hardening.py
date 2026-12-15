"""Input validation and robustness of the JSON API: non-finite and
overflowing numbers, unexpected errors, the legacy CSRF-exempt playback
alias, request size bounds, and stale form posts to SPA routes."""
import json
import shutil
import tempfile
import time
from pathlib import Path
from unittest import mock

from django.test import Client, SimpleTestCase, override_settings

from player import spa
from player.models import Bookmark, Playlist, PlaylistItem, PodcastProgress, UserPlaybackState

from .utils import ApiTestCase

LEGACY_URL = '/api/update_playback_state/'


def strict_json(response):
    """Parse like the browser's JSON.parse: NaN/Infinity tokens are errors."""
    def reject(token):
        raise ValueError(f'non-standard JSON token {token}')
    return json.loads(response.content, parse_constant=reject)


class NumberValidationTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)
        self.song = self.make_track(self.user, 'Song')
        self.podcast = self.make_track(self.user, 'Podcast', type='podcast', duration=600)
        self.playlist = Playlist.objects.create(name='List', owner=self.user)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.song, order=0)

    def post_raw(self, url, body, client=None):
        return (client or self.client).post(url, data=body, content_type='application/json')

    def test_overflowing_ids_are_400_not_500(self):
        # json.loads turns 1e400 and Infinity into float('inf'); int() of
        # that raises OverflowError.
        cases = [
            ('/api/playback/', '{"track_id": 1e400, "position": 1}'),
            ('/api/playback/', '{"track_id": Infinity, "position": 1}'),
            ('/api/bookmarks/', '{"name": "x", "track_id": 1e400}'),
            (f'/api/playlists/{self.playlist.id}/reorder/', '{"track_ids": [1e400]}'),
            (f'/api/playlists/{self.playlist.id}/tracks/', '{"track_id": 1e400}'),
            ('/api/playlists/', '{"name": "x", "tracks": [1e400]}'),
        ]
        for url, body in cases:
            with self.subTest(url=url, body=body):
                response = self.post_raw(url, body)
                self.assertEqual(response.status_code, 400)
                self.assertIn('error', response.json())

    def test_non_finite_positions_are_rejected(self):
        for raw in ['NaN', 'Infinity', '-Infinity', '1e400', '"inf"', '"nan"']:
            with self.subTest(position=raw):
                response = self.post_raw('/api/playback/', f'{{"track_id": {self.podcast.id}, "position": {raw}}}')
                self.assertEqual(response.status_code, 400)
                response = self.post_raw('/api/bookmarks/', f'{{"name": "b", "track_id": {self.podcast.id}, "position": {raw}}}')
                self.assertEqual(response.status_code, 400)
        self.assertFalse(UserPlaybackState.objects.exists())
        self.assertFalse(PodcastProgress.objects.exists())
        self.assertFalse(Bookmark.objects.exists())

    def test_non_finite_recorded_at_falls_back_to_now(self):
        response = self.post_raw(
            '/api/playback/', f'{{"track_id": {self.song.id}, "position": 3, "recorded_at": Infinity}}',
        )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.json()['applied_state'])

    def test_negative_positions_are_clamped_to_zero(self):
        response = self.post_json('/api/playback/', {'track_id': self.podcast.id, 'position': -5})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(UserPlaybackState.objects.get(user=self.user).last_played_position, 0)
        self.assertEqual(PodcastProgress.objects.get(user=self.user).position, 0)
        response = self.post_json('/api/bookmarks/', {'name': 'b', 'track_id': self.podcast.id, 'position': -1})
        self.assertEqual(response.json()['bookmark']['position'], 0)

    def test_stored_non_finite_values_still_give_valid_json(self):
        # Rows written before positions were validated (Postgres stores
        # NaN/Infinity in float8) must not make whole responses unparseable.
        UserPlaybackState.objects.create(user=self.user, track=self.podcast, last_played_position=float('inf'))
        PodcastProgress.objects.create(user=self.user, track=self.podcast, position=float('inf'))
        Bookmark.objects.create(user=self.user, name='b', track=self.podcast, position=float('inf'))
        self.podcast.duration = float('inf')
        self.podcast.save()

        playback = strict_json(self.client.get('/api/playback/'))
        self.assertEqual(playback['state']['position'], 0)
        tracks = strict_json(self.client.get('/api/tracks/'))
        podcast = next(t for t in tracks['results'] if t['id'] == self.podcast.id)
        self.assertEqual(podcast['position'], 0)
        self.assertEqual(podcast['duration'], 0)
        self.assertEqual(strict_json(self.client.get('/api/bookmarks/'))[0]['position'], 0)

    def test_unexpected_error_is_logged_json_500(self):
        with mock.patch('player.api.playback_state_dto', side_effect=RuntimeError('boom')):
            with self.assertLogs(level='ERROR') as logs:
                response = self.client.get('/api/playback/')
        self.assertEqual(response.status_code, 500)
        self.assertEqual(response['Content-Type'], 'application/json')
        self.assertIn('error', response.json())
        self.assertIn('boom', '\n'.join(logs.output))

    def test_nan_in_a_response_fails_loudly_instead_of_corrupting_it(self):
        with mock.patch('player.api.playback_state_dto', return_value={'position': float('nan')}):
            with self.assertLogs(level='ERROR'):
                response = self.client.get('/api/playback/')
        self.assertEqual(response.status_code, 500)
        strict_json(response)


class LegacyPlaybackAliasTests(ApiTestCase):
    """/api/update_playback_state/ is CSRF-exempt for old cached clients, which
    always posted JSON and never sent device fields."""

    def setUp(self):
        self.user = self.make_user()
        self.song = self.make_track(self.user, 'Song')
        self.csrf_client = Client(enforce_csrf_checks=True)
        self.csrf_client.force_login(self.user)

    def test_form_encoded_and_text_bodies_are_refused(self):
        # What a plain HTML form or a no-cors fetch (no CORS preflight) can send.
        bodies = [
            ('application/x-www-form-urlencoded', f'track_id={self.song.id}&position=1'),
            ('text/plain', json.dumps({'track_id': self.song.id, 'position': 1})),
        ]
        for content_type, body in bodies:
            with self.subTest(content_type=content_type):
                response = self.csrf_client.post(LEGACY_URL, data=body, content_type=content_type)
                self.assertEqual(response.status_code, 415)
                self.assertIn('error', response.json())
        response = self.csrf_client.post(LEGACY_URL, {'track_id': self.song.id, 'position': 1})  # multipart
        self.assertEqual(response.status_code, 415)
        self.assertFalse(UserPlaybackState.objects.exists())

    def test_json_without_token_still_works(self):
        response = self.post_json(LEGACY_URL, {'track_id': self.song.id, 'position': 7}, client=self.csrf_client)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(UserPlaybackState.objects.get(user=self.user).last_played_position, 7)

    def test_device_fields_and_is_playing_are_ignored(self):
        response = self.post_json(LEGACY_URL, {
            'track_id': self.song.id, 'position': 1,
            'is_playing': True, 'device_id': 'evil', 'device_name': 'Attacker',
        }, client=self.csrf_client)
        self.assertEqual(response.status_code, 200)
        state = UserPlaybackState.objects.get(user=self.user)
        self.assertFalse(state.is_playing)
        self.assertEqual(state.device_id, '')
        self.assertEqual(state.device_name, '')


class PlaylistTrackBoundsTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)
        self.a = self.make_track(self.user, 'A')
        self.b = self.make_track(self.user, 'B')
        self.playlist = Playlist.objects.create(name='List', owner=self.user)

    def test_duplicates_are_dropped_keeping_first_order(self):
        response = self.client.post('/api/playlists/', {'name': 'P', 'tracks': [self.b.id, self.a.id, self.b.id]})
        self.assertEqual(response.status_code, 201)
        playlist = Playlist.objects.get(pk=response.json()['playlist']['id'])
        ids = list(playlist.playlistitem_set.order_by('order').values_list('track_id', flat=True))
        self.assertEqual(ids, [self.b.id, self.a.id])

    def test_huge_track_lists_are_refused_quickly(self):
        # A JSON body isn't limited by DATA_UPLOAD_MAX_NUMBER_FIELDS.
        many = list(range(1, 50001))
        started = time.monotonic()
        response = self.post_json('/api/playlists/', {'name': 'P', 'tracks': many})
        self.assertEqual(response.status_code, 400)
        self.assertIn('at most', response.json()['errors']['tracks'][0])
        response = self.post_json(f'/api/playlists/{self.playlist.id}/reorder/', {'track_ids': many})
        self.assertEqual(response.status_code, 400)
        self.assertLess(time.monotonic() - started, 5)

    def test_many_distinct_ids_under_the_cap_are_linear(self):
        # 5000 distinct ids used to cost O(n^2) list scans.
        started = time.monotonic()
        response = self.post_json('/api/playlists/', {'name': 'P', 'tracks': list(range(10**6, 10**6 + 5000))})
        self.assertEqual(response.status_code, 400)  # not the user's tracks
        self.assertIn('not one of the available choices', response.json()['errors']['tracks'][0])
        self.assertLess(time.monotonic() - started, 5)


class SpaStaleFormPostTests(SimpleTestCase):
    """Forms on template pages open before the deploy post to URLs that are
    now SPA routes; they must not get the app shell with a 200."""

    def setUp(self):
        self.frontend = Path(tempfile.mkdtemp(prefix='ll-test-frontend-'))
        (self.frontend / 'dist').mkdir()
        (self.frontend / 'dist' / 'index.html').write_bytes(b'<!doctype html><div id="root"></div>')
        override = override_settings(FRONTEND_DIR=self.frontend)
        override.enable()
        self.addCleanup(override.disable)
        self.addCleanup(shutil.rmtree, self.frontend, ignore_errors=True)
        spa._file_cache.clear()
        self.addCleanup(spa._file_cache.clear)

    def test_post_to_spa_route_is_405_with_explanation(self):
        for url in ['/upload/', '/track/3/edit/', '/bookmark/create/', '/playlists/add_track/']:
            with self.subTest(url=url):
                response = self.client.post(url, {'name': 'x'})
                self.assertEqual(response.status_code, 405)
                self.assertEqual(response['Allow'], 'GET, HEAD')
                self.assertIn(b'not saved', response.content)

    def test_get_and_head_still_serve_the_app(self):
        self.assertEqual(self.client.get('/upload/').status_code, 200)
        self.assertEqual(self.client.head('/upload/').status_code, 200)
