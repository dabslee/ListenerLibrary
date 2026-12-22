from django.core.files.uploadedfile import SimpleUploadedFile

from player.models import Playlist, PlaylistItem, Track

from .utils import ApiTestCase, png_bytes, wav_bytes


def ordered_ids(playlist):
    return list(playlist.playlistitem_set.order_by('order', 'id').values_list('track_id', flat=True))


class PlaylistCrudTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)
        self.a = self.make_track(self.user, 'A', duration=10)
        self.b = self.make_track(self.user, 'B', duration=20)
        self.c = self.make_track(self.user, 'C', duration=30)

    def test_create(self):
        response = self.client.post('/api/playlists/', {
            'name': 'Mix', 'tracks': [self.c.id, self.a.id],
            'image': SimpleUploadedFile('cover.png', png_bytes(), content_type='image/png'),
        })
        self.assertEqual(response.status_code, 201)
        summary = response.json()['playlist']
        self.assertEqual(summary['name'], 'Mix')
        self.assertEqual(summary['track_count'], 2)
        self.assertEqual(summary['total_duration'], 40)
        self.assertTrue(summary['is_owner'])
        self.assertTrue(summary['image_url'].startswith('/media/playlist_images/'))
        playlist = Playlist.objects.get(pk=summary['id'])
        self.assertEqual(ordered_ids(playlist), [self.c.id, self.a.id])

    def test_create_validation(self):
        response = self.client.post('/api/playlists/', {'name': ''})
        self.assertEqual(response.status_code, 400)
        errors = response.json()['errors']
        self.assertIn('name', errors)
        self.assertIn('tracks', errors)

    def test_create_rejects_other_users_tracks(self):
        foreign = self.make_track(self.make_user('other'), 'Foreign')
        response = self.client.post('/api/playlists/', {'name': 'Mix', 'tracks': [foreign.id]})
        self.assertEqual(response.status_code, 400)
        self.assertIn('tracks', response.json()['errors'])
        self.assertFalse(Playlist.objects.exists())

    def test_update_replaces_tracks_keeping_order(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        PlaylistItem.objects.create(playlist=playlist, track=self.c, order=0)
        PlaylistItem.objects.create(playlist=playlist, track=self.a, order=1)
        PlaylistItem.objects.create(playlist=playlist, track=self.b, order=2)
        # Drop C, keep B and A (in their existing relative order), add a new one.
        d = self.make_track(self.user, 'D')
        response = self.client.post(f'/api/playlists/{playlist.id}/', {
            'name': 'Renamed', 'tracks': [d.id, self.b.id, self.a.id],
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['playlist']['name'], 'Renamed')
        self.assertEqual(ordered_ids(playlist), [self.a.id, self.b.id, d.id])

    def test_update_without_tracks_keeps_membership(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        PlaylistItem.objects.create(playlist=playlist, track=self.a, order=0)
        response = self.client.post(f'/api/playlists/{playlist.id}/', {'name': 'Renamed'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(ordered_ids(playlist), [self.a.id])
        playlist.refresh_from_db()
        self.assertEqual(playlist.name, 'Renamed')

    def test_delete(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        response = self.client.delete(f'/api/playlists/{playlist.id}/')
        self.assertEqual(response.json(), {'status': 'success'})
        self.assertFalse(Playlist.objects.exists())
        # The tracks themselves stay.
        self.assertEqual(Track.objects.count(), 3)

    def test_reorder(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        for order, track in enumerate([self.a, self.b, self.c]):
            PlaylistItem.objects.create(playlist=playlist, track=track, order=order)
        response = self.post_json(f'/api/playlists/{playlist.id}/reorder/', {'track_ids': [self.c.id, self.a.id, self.b.id]})
        self.assertEqual(response.json(), {'status': 'success'})
        self.assertEqual(ordered_ids(playlist), [self.c.id, self.a.id, self.b.id])

        response = self.post_json(f'/api/playlists/{playlist.id}/reorder/', {'track_ids': 'nope'})
        self.assertEqual(response.status_code, 400)

    def test_toggle(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        PlaylistItem.objects.create(playlist=playlist, track=self.a, order=0)
        url = f'/api/playlists/{playlist.id}/tracks/'

        data = self.post_json(url, {'track_id': self.b.id}).json()
        self.assertEqual(data['action'], 'added')
        self.assertEqual(data['message'], 'Added B to Mix.')
        self.assertEqual(ordered_ids(playlist), [self.a.id, self.b.id])

        data = self.post_json(url, {'track_id': self.b.id}).json()
        self.assertEqual(data['action'], 'removed')
        self.assertEqual(data['message'], 'Removed B from Mix.')
        self.assertEqual(ordered_ids(playlist), [self.a.id])

    def test_add_and_remove_can_be_asked_for(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        url = f'/api/playlists/{playlist.id}/tracks/'
        for action, ids in (('add', [self.a.id]), ('add', [self.a.id]), ('remove', []), ('remove', [])):
            response = self.post_json(url, {'track_id': self.a.id, 'action': action})
            self.assertEqual(response.status_code, 200)
            self.assertEqual(ordered_ids(playlist), ids)
        self.assertEqual(self.post_json(url, {'track_id': self.a.id, 'action': 'x'}).status_code, 400)

    def test_detail_reports_playlist_membership(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        other = Playlist.objects.create(name='Other', owner=self.user)
        for p in (playlist, other):
            PlaylistItem.objects.create(playlist=p, track=self.a, order=0)
        items = self.client.get(f'/api/playlists/{playlist.id}/').json()['items']
        self.assertCountEqual(items[0]['playlist_ids'], [playlist.id, other.id])

    def test_search_finds_names_and_authors_in_any_word_order(self):
        book = Playlist.objects.create(name='Pride and Prejudice', owner=self.user)
        Playlist.objects.create(name='Mix', owner=self.user)
        chapter = self.make_track(self.user, 'Chapter 1', artist='Jane Austen')
        PlaylistItem.objects.create(playlist=book, track=chapter, order=0)
        for search in ('prejudice pride', 'austen jane'):
            results = self.client.get('/api/playlists/', {'paged': 1, 'search': search}).json()['results']
            self.assertEqual([p['id'] for p in results], [book.id])
        results = self.client.get('/api/tracks/', {'search': 'austen chapter'}).json()['results']
        self.assertEqual([t['id'] for t in results], [chapter.id])

    def test_toggle_appends_after_default_order_items(self):
        # Items created with the field default order leave no room to append.
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        PlaylistItem.objects.create(playlist=playlist, track=self.a)
        self.post_json(f'/api/playlists/{playlist.id}/tracks/', {'track_id': self.b.id})
        self.assertEqual(ordered_ids(playlist), [self.a.id, self.b.id])

    def test_toggle_rejects_foreign_track(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        foreign = self.make_track(self.make_user('other'), 'Foreign')
        response = self.post_json(f'/api/playlists/{playlist.id}/tracks/', {'track_id': foreign.id})
        self.assertEqual(response.status_code, 404)
        response = self.post_json(f'/api/playlists/{playlist.id}/tracks/', {})
        self.assertEqual(response.status_code, 400)

    def test_remove_track(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        PlaylistItem.objects.create(playlist=playlist, track=self.a, order=0)
        response = self.client.delete(f'/api/playlists/{playlist.id}/tracks/{self.a.id}/')
        self.assertEqual(response.json()['status'], 'success')
        self.assertEqual(ordered_ids(playlist), [])
        response = self.client.delete(f'/api/playlists/{playlist.id}/tracks/{self.a.id}/')
        self.assertEqual(response.status_code, 404)

    def test_track_list_reports_playlist_membership(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.user)
        PlaylistItem.objects.create(playlist=playlist, track=self.a, order=0)
        results = self.client.get('/api/tracks/').json()['results']
        memberships = {t['name']: t['playlist_ids'] for t in results}
        self.assertEqual(memberships, {'A': [playlist.id], 'B': [], 'C': []})


class UploadPlaylistTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.user.userprofile.storage_limit_gb = 1
        self.user.userprofile.save()
        self.client.force_login(self.user)

    def audio(self, name):
        return SimpleUploadedFile(name, wav_bytes(1.0), content_type='audio/wav')

    def test_upload_creates_tracks_sharing_the_default_icon(self):
        response = self.client.post('/api/playlists/upload/', {
            'name': 'Audiobook',
            'default_track_type': 'podcast',
            'default_track_icon': SimpleUploadedFile('icon.png', png_bytes(), content_type='image/png'),
            'tracks': [self.audio('01 Intro.wav'), self.audio('02 Chapter.wav')],
        })
        self.assertEqual(response.status_code, 201)
        playlist = Playlist.objects.get(pk=response.json()['playlist']['id'])
        tracks = [item.track for item in playlist.playlistitem_set.order_by('order')]
        self.assertEqual([t.name for t in tracks], ['01 Intro', '02 Chapter'])
        self.assertTrue(all(t.type == 'podcast' for t in tracks))
        self.assertTrue(all(abs(t.duration - 1.0) < 0.01 for t in tracks))
        # The default icon is stored once and shared by every track.
        self.assertTrue(tracks[0].icon.name.startswith('track_icons/'))
        self.assertEqual(tracks[0].icon.name, tracks[1].icon.name)
        self.assertTrue(tracks[0].icon.storage.exists(tracks[0].icon.name))

    def test_upload_requires_files(self):
        response = self.client.post('/api/playlists/upload/', {'name': 'Empty', 'default_track_type': 'song'})
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()['error'], 'Please select at least one track file.')

    def test_upload_respects_storage_limit(self):
        self.user.userprofile.storage_limit_gb = 0.000001  # ~1 KB
        self.user.userprofile.save()
        response = self.client.post('/api/playlists/upload/', {
            'name': 'Too big', 'default_track_type': 'song', 'tracks': [self.audio('a.wav')],
        })
        self.assertEqual(response.status_code, 400)
        self.assertIn('storage limit', response.json()['error'])
        self.assertFalse(Playlist.objects.exists())
