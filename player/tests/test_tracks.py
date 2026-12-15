from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test.utils import CaptureQueriesContext

from player.models import Playlist, PlaylistItem, PodcastProgress, Track, Transcript, UserTrackLastPlayed

from .utils import ApiTestCase, png_bytes, wav_bytes

SRT = b"1\n00:00:01,000 --> 00:00:02,000\nHello World\n"


class TrackListTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def test_pagination_shape(self):
        for i in range(12):
            self.make_track(self.user, f'Track {i:02d}')
        data = self.client.get('/api/tracks/').json()
        self.assertEqual(len(data['results']), 10)
        self.assertEqual(data['count'], 12)
        self.assertEqual(data['page'], 1)
        self.assertEqual(data['num_pages'], 2)
        self.assertTrue(data['has_next'])
        self.assertFalse(data['has_previous'])

        data = self.client.get('/api/tracks/', {'page': 2}).json()
        self.assertEqual([t['name'] for t in data['results']], ['Track 10', 'Track 11'])
        self.assertFalse(data['has_next'])
        self.assertTrue(data['has_previous'])

        # Out-of-range or junk page numbers fall back like Paginator.get_page.
        self.assertEqual(self.client.get('/api/tracks/', {'page': 99}).json()['page'], 2)
        self.assertEqual(self.client.get('/api/tracks/', {'page': 'x'}).json()['page'], 1)

    def test_filters(self):
        apple = self.make_track(self.user, 'Apple', artist='Fruit Band')
        self.make_track(self.user, 'Banana', artist='Other')
        cherry = self.make_track(self.user, 'Cherry', artist='Fruit Band')
        self.make_track(self.make_user('other'), 'Apple Too', artist='Fruit Band')
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        PlaylistItem.objects.create(playlist=playlist, track=cherry, order=0)

        def names(**query):
            return [t['name'] for t in self.client.get('/api/tracks/', query).json()['results']]

        self.assertEqual(names(), ['Apple', 'Banana', 'Cherry'])
        self.assertEqual(names(search='apple'), ['Apple'])
        self.assertEqual(names(search='fruit'), ['Apple', 'Cherry'])  # artist matches too
        self.assertEqual(names(artist='Fruit Band'), ['Apple', 'Cherry'])
        self.assertEqual(names(playlist=playlist.id), ['Cherry'])
        self.assertEqual(names(search='app', artist='Fruit Band'), [apple.name])

    def test_track_dto(self):
        podcast = self.make_track(self.user, 'Episode', type='podcast', artist='Host', duration=61.5)
        progress = PodcastProgress.objects.create(user=self.user, track=podcast, position=30)
        Transcript.objects.create(track=podcast, status='pending')
        [dto] = self.client.get('/api/tracks/').json()['results']
        self.assertEqual(dto['id'], podcast.id)
        self.assertEqual(dto['artist'], 'Host')
        self.assertEqual(dto['type'], 'podcast')
        self.assertEqual(dto['duration'], 61.5)
        self.assertEqual(dto['file_size'], 0)
        self.assertIsNone(dto['icon_url'])
        self.assertEqual(dto['stream_url'], f'/track/{podcast.id}/stream/')
        self.assertEqual(dto['download_url'], f'/track/{podcast.id}/download/')
        self.assertEqual(dto['position'], 30)
        self.assertEqual(dto['position_recorded_at_ms'], int(progress.recorded_at.timestamp() * 1000))
        self.assertIsNone(dto['last_played'])
        self.assertEqual(dto['transcript_status'], 'pending')
        self.assertTrue(dto['is_owner'])
        self.assertEqual(dto['playlist_ids'], [])

    def test_position_recorded_at_is_zero_without_progress(self):
        self.make_track(self.user, 'Song', type='song')
        [dto] = self.client.get('/api/tracks/').json()['results']
        self.assertEqual(dto['position'], 0)
        self.assertEqual(dto['position_recorded_at_ms'], 0)

    def test_list_query_count_is_constant(self):
        def count_queries():
            with CaptureQueriesContext(connection) as ctx:
                self.client.get('/api/tracks/', {'sort': 'last_played'})
            return len(ctx.captured_queries)

        track = self.make_track(self.user, 'One', type='podcast')
        PodcastProgress.objects.create(user=self.user, track=track, position=1)
        baseline = count_queries()
        for i in range(5):
            track = self.make_track(self.user, f'More {i}', type='podcast')
            PodcastProgress.objects.create(user=self.user, track=track, position=1)
            UserTrackLastPlayed.objects.create(user=self.user, track=track)
            Transcript.objects.create(track=track, status='completed')
            PlaylistItem.objects.create(playlist=Playlist.objects.create(name=f'P{i}', owner=self.user), track=track)
        self.assertEqual(count_queries(), baseline)

    def test_library_and_options(self):
        self.make_track(self.user, 'B', artist='Zed')
        self.make_track(self.user, 'A', artist='Abe')
        self.make_track(self.user, 'C', artist='')
        self.make_track(self.user, 'D', artist='Abe')
        playlist = Playlist.objects.create(name='Mine', owner=self.user)
        shared = Playlist.objects.create(name='Shared', owner=self.make_user('other'))
        shared.accessors.add(self.user)

        data = self.client.get('/api/library/').json()
        self.assertEqual(data['artists'], ['Abe', 'Zed'])
        self.assertEqual(data['playlists'], [{'id': playlist.id, 'name': 'Mine'}])
        self.assertEqual(set(data['storage']), {'usage', 'limit', 'percentage'})

        options = self.client.get('/api/tracks/options/').json()
        self.assertEqual([o['name'] for o in options], ['A', 'B', 'C', 'D'])
        self.assertEqual(set(options[0]), {'id', 'name', 'artist'})

    def test_profile(self):
        self.make_track(self.user, 'A', file_size=1024)
        Playlist.objects.create(name='Mine', owner=self.user)
        data = self.client.get('/api/profile/').json()
        self.assertEqual(data['user']['username'], 'listener')
        self.assertEqual(data['track_count'], 1)
        self.assertEqual(data['playlist_count'], 1)
        self.assertEqual(data['storage']['usage'], 1024)


class TrackUploadEditTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.user.userprofile.storage_limit_gb = 1
        self.user.userprofile.save()
        self.client.force_login(self.user)

    def audio(self, seconds=3.0, name='silent.wav'):
        return SimpleUploadedFile(name, wav_bytes(seconds), content_type='audio/wav')

    def test_upload_calculates_duration_and_size(self):
        upload = self.audio(3.0)
        response = self.client.post('/api/tracks/', {
            'name': 'Silent Track', 'artist': 'The Sound of Silence', 'type': 'song', 'file': upload,
        })
        self.assertEqual(response.status_code, 201)
        dto = response.json()['track']
        self.assertEqual(dto['name'], 'Silent Track')
        self.assertAlmostEqual(dto['duration'], 3.0, places=3)
        track = Track.objects.get(pk=dto['id'])
        self.assertEqual(track.owner, self.user)
        self.assertEqual(track.file_size, upload.size)
        self.assertEqual(dto['transcript_status'], 'none')

    def test_upload_with_srt_creates_completed_transcript(self):
        response = self.client.post('/api/tracks/', {
            'name': 'With SRT', 'type': 'podcast', 'file': self.audio(),
            'source_file': SimpleUploadedFile('subs.srt', SRT),
        })
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()['track']['transcript_status'], 'completed')
        self.assertIn('Hello World', Transcript.objects.get().content)

    def test_upload_requesting_transcript(self):
        response = self.client.post('/api/tracks/', {
            'name': 'Needs transcript', 'type': 'podcast', 'file': self.audio(), 'request_transcript': 'on',
        })
        self.assertEqual(response.json()['track']['transcript_status'], 'pending')

    def test_upload_rejects_invalid_srt(self):
        response = self.client.post('/api/tracks/', {
            'name': 'Bad', 'type': 'song', 'file': self.audio(),
            'source_file': SimpleUploadedFile('subs.txt', b'text'),
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn('source_file', response.json()['errors'])
        self.assertFalse(Track.objects.exists())

    def test_upload_validation_errors(self):
        response = self.client.post('/api/tracks/', {'name': '', 'type': 'nope'})
        self.assertEqual(response.status_code, 400)
        errors = response.json()['errors']
        self.assertIn('name', errors)
        self.assertIn('type', errors)
        self.assertIn('file', errors)

    def test_upload_respects_storage_limit(self):
        self.user.userprofile.storage_limit_gb = 0.000001  # ~1 KB
        self.user.userprofile.save()
        response = self.client.post('/api/tracks/', {'name': 'Big', 'type': 'song', 'file': self.audio()})
        self.assertEqual(response.status_code, 400)
        self.assertIn('storage limit', response.json()['errors']['__all__'][0])
        self.assertFalse(Track.objects.exists())

    def test_get_detail(self):
        track = self.make_track(self.user, 'Mine')
        data = self.client.get(f'/api/tracks/{track.id}/').json()
        self.assertEqual(data['track']['id'], track.id)
        self.assertIsNone(data['transcript'])
        Transcript.objects.create(track=track, status='completed', content=SRT.decode())
        transcript = self.client.get(f'/api/tracks/{track.id}/').json()['transcript']
        self.assertEqual(transcript['status'], 'completed')
        self.assertEqual(transcript['export_url'], f'/track/{track.id}/transcript/export/')

    def test_edit_partial_fields(self):
        track = self.make_track(self.user, 'Old', artist='Someone', duration=5)
        old_file = track.file.name
        response = self.client.post(f'/api/tracks/{track.id}/', {'name': 'New'})
        self.assertEqual(response.status_code, 200)
        track.refresh_from_db()
        self.assertEqual(track.name, 'New')
        self.assertEqual(track.artist, 'Someone')
        self.assertEqual(track.file.name, old_file)
        self.assertEqual(track.duration, 5)

    def test_edit_replacing_file_and_icon(self):
        track = self.make_track(self.user, 'Old')
        upload = self.audio(2.0, 'new.wav')
        response = self.client.post(f'/api/tracks/{track.id}/', {
            'file': upload, 'type': 'podcast',
            'icon': SimpleUploadedFile('icon.png', png_bytes(), content_type='image/png'),
        })
        self.assertEqual(response.status_code, 200)
        dto = response.json()['track']
        self.assertAlmostEqual(dto['duration'], 2.0, places=3)
        self.assertEqual(dto['type'], 'podcast')
        self.assertTrue(dto['icon_url'].startswith('/media/track_icons/'))
        self.assertEqual(Track.objects.get(pk=track.id).file_size, upload.size)

    def test_delete(self):
        track = self.make_track(self.user, 'Doomed')
        response = self.client.delete(f'/api/tracks/{track.id}/')
        self.assertEqual(response.json(), {'status': 'success', 'message': 'Track "Doomed" deleted successfully.'})
        self.assertFalse(Track.objects.exists())

    def test_other_users_track_is_404(self):
        foreign = self.make_track(self.make_user('other'), 'Foreign')
        self.assertEqual(self.client.get(f'/api/tracks/{foreign.id}/').status_code, 404)
        self.assertEqual(self.client.post(f'/api/tracks/{foreign.id}/', {'name': 'x'}).status_code, 404)
        self.assertEqual(self.client.delete(f'/api/tracks/{foreign.id}/').status_code, 404)
        self.assertTrue(Track.objects.filter(pk=foreign.id).exists())

    def test_download(self):
        track = self.make_track(self.user, 'Mine', content=b'bytes!')
        response = self.client.get(f'/track/{track.id}/download/')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(b''.join(response.streaming_content), b'bytes!')
        self.assertIn('attachment', response['Content-Disposition'])
