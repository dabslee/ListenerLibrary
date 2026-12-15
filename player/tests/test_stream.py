from django.test import override_settings

from .utils import ApiTestCase


class StreamTrackTests(ApiTestCase):
    def setUp(self):
        self.owner = self.make_user('owner')
        self.other = self.make_user('other')
        self.track = self.make_track(self.owner, 'my book', type='podcast', duration=60, content=b'0123456789')
        self.url = f'/track/{self.track.id}/stream/'

    def test_streams_whole_file_without_range(self):
        self.client.force_login(self.owner)
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Length'], '10')
        self.assertEqual(response['Accept-Ranges'], 'bytes')
        self.assertEqual(b''.join(response.streaming_content), b'0123456789')

    def test_streams_range_without_accel(self):
        self.client.force_login(self.owner)
        response = self.client.get(self.url, HTTP_RANGE='bytes=2-5')
        self.assertEqual(response.status_code, 206)
        self.assertEqual(response['Content-Range'], 'bytes 2-5/10')
        self.assertEqual(response['Content-Length'], '4')
        self.assertEqual(b''.join(response.streaming_content), b'2345')
        self.assertNotIn('X-Accel-Redirect', response)

    def test_open_ended_range(self):
        self.client.force_login(self.owner)
        response = self.client.get(self.url, HTTP_RANGE='bytes=7-')
        self.assertEqual(response['Content-Range'], 'bytes 7-9/10')
        self.assertEqual(b''.join(response.streaming_content), b'789')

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

    def test_anonymous_is_redirected_to_spa_login(self):
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, 302)
        self.assertTrue(response['Location'].startswith('/login/?next='))

    def test_anonymous_navigation_is_redirected_to_spa_login(self):
        response = self.client.get(self.url, headers={'Sec-Fetch-Mode': 'navigate'})
        self.assertEqual(response.status_code, 302)

    def test_anonymous_media_or_fetch_request_gets_401_not_login_page(self):
        # An <audio> element (no-cors) or the offline download fetch (cors)
        # must not receive the login page's HTML in place of audio.
        for mode in ('no-cors', 'cors', 'same-origin'):
            response = self.client.get(self.url, headers={'Sec-Fetch-Mode': mode})
            self.assertEqual(response.status_code, 401, mode)
            self.assertNotIn('Location', response)
            self.assertEqual(response['Content-Type'], 'text/plain')
