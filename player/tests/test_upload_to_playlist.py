import shutil
import tempfile

from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase, override_settings
from django.urls import reverse

from player.models import Playlist, PlaylistItem, Track

MEDIA = tempfile.mkdtemp()


@override_settings(MEDIA_ROOT=MEDIA)
class UploadTrackToPlaylistTest(TestCase):
    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(MEDIA, ignore_errors=True)

    def setUp(self):
        self.user = User.objects.create_user(username='u', password='pw')
        self.other = User.objects.create_user(username='o', password='pw')
        self.a = Playlist.objects.create(name='A', owner=self.user)
        self.b = Playlist.objects.create(name='B', owner=self.user)
        self.foreign = Playlist.objects.create(name='Theirs', owner=self.other)
        existing = Track.objects.create(name='Existing', owner=self.user, type='song')
        PlaylistItem.objects.create(playlist=self.a, track=existing, order=5)
        self.client.login(username='u', password='pw')

    def post(self, playlists, url=None):
        return self.client.post(url or reverse('upload_track'), {
            'name': 'New',
            'type': 'song',
            'file': SimpleUploadedFile('new.mp3', b'not really audio'),
            'playlists': [p.id for p in playlists],
        })

    def test_adds_new_track_to_end_of_selected_playlists(self):
        response = self.post([self.a, self.b])
        self.assertRedirects(response, reverse('track_list'), fetch_redirect_response=False)
        track = Track.objects.get(name='New')
        self.assertEqual(PlaylistItem.objects.get(playlist=self.a, track=track).order, 6)
        self.assertEqual(PlaylistItem.objects.get(playlist=self.b, track=track).order, 0)

    def test_no_playlists_is_fine(self):
        self.post([])
        track = Track.objects.get(name='New')
        self.assertFalse(PlaylistItem.objects.filter(track=track).exists())

    def test_cannot_add_to_someone_elses_playlist(self):
        response = self.post([self.foreign])
        self.assertEqual(response.status_code, 200)  # form re-rendered with an error
        self.assertFalse(Track.objects.filter(name='New').exists())

    def test_from_playlist_preselects_and_returns_there(self):
        url = reverse('upload_track') + f'?playlist={self.b.id}'
        page = self.client.get(url)
        self.assertEqual([p.id for p in page.context['form'].initial['playlists']], [self.b.id])
        response = self.post([self.b], url=url)
        self.assertRedirects(response, reverse('playlist_detail', args=[self.b.id]), fetch_redirect_response=False)

    def test_upload_form_only_offers_own_playlists(self):
        page = self.client.get(reverse('upload_track'))
        offered = set(page.context['form'].fields['playlists'].queryset)
        self.assertEqual(offered, {self.a, self.b})
