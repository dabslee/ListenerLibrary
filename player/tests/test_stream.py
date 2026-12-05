from django.contrib.auth.models import User
from django.core.files.base import ContentFile
from django.test import TestCase, override_settings

from player.models import Track


class StreamTrackTests(TestCase):
    def setUp(self):
        self.owner = User.objects.create_user('owner', password='pw')
        self.other = User.objects.create_user('other', password='pw')
        self.track = Track.objects.create(
            name='Book', owner=self.owner, type='podcast', duration=60,
            file=ContentFile(b'0123456789', name='my book.mp3'),
        )
        self.url = f'/track/{self.track.id}/stream/'

    def tearDown(self):
        self.track.file.delete(save=False)

    def test_streams_range_without_accel(self):
        self.client.force_login(self.owner)
        response = self.client.get(self.url, HTTP_RANGE='bytes=2-5')
        self.assertEqual(response.status_code, 206)
        self.assertEqual(b''.join(response.streaming_content), b'2345')
        self.assertNotIn('X-Accel-Redirect', response)

    @override_settings(MEDIA_ACCEL_REDIRECT_PREFIX='/protected-media/')
    def test_hands_off_to_nginx_with_accel(self):
        self.client.force_login(self.owner)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(
            response['X-Accel-Redirect'],
            '/protected-media/' + self.track.file.name.replace(' ', '%20'),
        )
        self.assertEqual(response['Content-Type'], 'audio/mpeg')
        self.assertEqual(response.content, b'')

    @override_settings(MEDIA_ACCEL_REDIRECT_PREFIX='/protected-media/')
    def test_other_user_gets_404_and_no_redirect(self):
        self.client.force_login(self.other)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 404)
        self.assertNotIn('X-Accel-Redirect', response)

    def test_anonymous_is_redirected_to_login(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 302)
