import re

from django.conf import settings
from django.contrib.auth.models import User
from django.core import mail
from django.test import Client, override_settings

from player.models import UserProfile

from .utils import ApiTestCase

# Every endpoint that needs a login, with a method it accepts.
PROTECTED = [
    ('get', '/api/profile/'),
    ('get', '/api/tracks/'),
    ('post', '/api/tracks/'),
    ('get', '/api/library/'),
    ('get', '/api/tracks/options/'),
    ('get', '/api/tracks/1/'),
    ('post', '/api/tracks/1/transcript/'),
    ('post', '/api/tracks/1/transcript/cancel/'),
    ('get', '/api/tracks/1/transcript/segments/'),
    ('get', '/api/transcripts/'),
    ('get', '/api/transcripts/search/'),
    ('get', '/api/playlists/'),
    ('post', '/api/playlists/upload/'),
    ('get', '/api/playlists/1/'),
    ('post', '/api/playlists/1/reorder/'),
    ('post', '/api/playlists/1/tracks/'),
    ('delete', '/api/playlists/1/tracks/1/'),
    ('get', '/api/playback/'),
    ('post', '/api/playback/'),
    ('post', '/api/update_playback_state/'),
    ('get', '/api/bookmarks/'),
    ('delete', '/api/bookmarks/1/'),
    ('post', '/api/bookmarks/1/play/'),
]


class AnonymousTests(ApiTestCase):
    def test_protected_endpoints_return_json_401(self):
        for method, url in PROTECTED:
            with self.subTest(url=url, method=method):
                response = getattr(self.client, method)(url)
                self.assertEqual(response.status_code, 401)
                self.assertEqual(response.json(), {'error': 'Authentication required.'})

    def test_session_when_anonymous_sets_csrf_cookie(self):
        response = self.client.get('/api/session/')
        self.assertEqual(response.json(), {'authenticated': False, 'user': None})
        self.assertIn(settings.CSRF_COOKIE_NAME, response.cookies)

    def test_wrong_method_is_405(self):
        response = self.client.delete('/api/session/')
        self.assertEqual(response.status_code, 405)
        self.assertEqual(response['Allow'], 'GET')
        self.assertIn('error', response.json())

    def test_unknown_api_path_is_json_404(self):
        response = self.client.get('/api/nope/')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {'error': 'Not found.'})


class AuthTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('listener', 'secret-pass-123')

    def test_login_and_session(self):
        response = self.post_json('/api/auth/login/', {'username': 'listener', 'password': 'secret-pass-123'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {'user': {'id': self.user.id, 'username': 'listener', 'avatar_url': None, 'appearance': None, 'background_url': None}})
        session = self.client.get('/api/session/').json()
        self.assertEqual(session, {'authenticated': True, 'user': {'id': self.user.id, 'username': 'listener', 'avatar_url': None, 'appearance': None, 'background_url': None}})

    def test_bad_credentials(self):
        response = self.post_json('/api/auth/login/', {'username': 'listener', 'password': 'wrong'})
        self.assertEqual(response.status_code, 400)
        body = response.json()
        self.assertIn('error', body)
        self.assertIn('__all__', body['errors'])
        self.assertFalse(self.client.get('/api/session/').json()['authenticated'])

    def test_logout(self):
        self.client.force_login(self.user)
        response = self.post_json('/api/auth/logout/')
        self.assertEqual(response.json(), {'status': 'success'})
        self.assertFalse(self.client.get('/api/session/').json()['authenticated'])

    def test_login_with_form_encoded_body(self):
        response = self.client.post('/api/auth/login/', {'username': 'listener', 'password': 'secret-pass-123'})
        self.assertEqual(response.status_code, 200)


@override_settings(DEFAULT_USER_STORAGE_LIMIT_GB=10, STORAGE_LIMIT_GB_TOTAL=100)
class RegisterTests(ApiTestCase):
    def register(self, username='newbie', password='a-Strong-pass-42', password2=None):
        return self.post_json('/api/auth/register/', {
            'username': username, 'password1': password, 'password2': password2 or password,
        })

    def test_register_logs_in(self):
        response = self.register()
        self.assertEqual(response.status_code, 200)
        user = User.objects.get(username='newbie')
        self.assertEqual(response.json(), {'user': {'id': user.id, 'username': 'newbie', 'avatar_url': None, 'appearance': None, 'background_url': None}})
        self.assertTrue(UserProfile.objects.filter(user=user).exists())
        self.assertTrue(self.client.get('/api/session/').json()['authenticated'])

    def test_register_field_errors(self):
        response = self.register(password='a-Strong-pass-42', password2='different-pass-42')
        self.assertEqual(response.status_code, 400)
        self.assertIn('password2', response.json()['errors'])
        self.assertFalse(User.objects.filter(username='newbie').exists())

    def test_register_closed_by_storage_cap(self):
        existing = self.make_user('existing')
        # 95 GB allocated + 10 GB default > 100 GB total.
        UserProfile.objects.filter(user=existing).update(storage_limit_gb=95)
        response = self.register()
        self.assertEqual(response.status_code, 400)
        self.assertEqual(
            response.json()['errors']['__all__'],
            ['Registration is currently disabled due to storage limitations.'],
        )
        self.assertFalse(User.objects.filter(username='newbie').exists())


class CsrfTests(ApiTestCase):
    """Session auth means CSRF stays enforced on unsafe API requests."""

    def setUp(self):
        self.user = self.make_user('listener', 'secret-pass-123')
        self.client = Client(enforce_csrf_checks=True)

    def token(self):
        self.client.get('/api/session/')
        return self.client.cookies[settings.CSRF_COOKIE_NAME].value

    def test_login_requires_csrf(self):
        payload = {'username': 'listener', 'password': 'secret-pass-123'}
        response = self.post_json('/api/auth/login/', payload)
        self.assertEqual(response.status_code, 403)
        self.assertIn('CSRF', response.json()['error'])
        response = self.post_json('/api/auth/login/', payload, HTTP_X_CSRFTOKEN=self.token())
        self.assertEqual(response.status_code, 200)

    def test_unsafe_endpoints_require_csrf(self):
        self.client.force_login(self.user)
        track = self.make_track(self.user, 'Song')
        cases = [
            ('post', '/api/tracks/', None),
            ('delete', f'/api/tracks/{track.id}/', None),
            ('post', '/api/playlists/', None),
            ('post', '/api/bookmarks/', {'name': 'x'}),
            ('post', '/api/auth/logout/', None),
        ]
        for method, url, payload in cases:
            with self.subTest(url=url):
                if method == 'post':
                    response = self.post_json(url, payload)
                else:
                    response = self.client.delete(url)
                self.assertEqual(response.status_code, 403)
        self.assertTrue(type(track).objects.filter(pk=track.id).exists())

    def test_safe_methods_need_no_token(self):
        self.client.force_login(self.user)
        self.assertEqual(self.client.get('/api/tracks/').status_code, 200)


class AccountsRedirectTests(ApiTestCase):
    def test_accounts_login_redirects_to_spa(self):
        response = self.client.get('/accounts/login/?next=/playlists/')
        self.assertEqual(response.status_code, 302)
        self.assertEqual(response['Location'], '/login/?next=/playlists/')

    def test_accounts_logout_redirects_and_post_logs_out(self):
        user = self.make_user()
        self.client.force_login(user)
        response = self.client.get('/accounts/logout/')
        self.assertRedirects(response, '/login/', fetch_redirect_response=False)
        self.assertTrue(self.client.get('/api/session/').json()['authenticated'])
        response = self.client.post('/accounts/logout/')
        self.assertRedirects(response, '/login/', fetch_redirect_response=False)
        self.assertFalse(self.client.get('/api/session/').json()['authenticated'])

    def test_password_reset_pages_stay_django(self):
        response = self.client.get('/accounts/password_reset/')
        self.assertEqual(response.status_code, 200)
        self.assertIn(b'<form', response.content)

    def test_password_reset_flow_renders_admin_templates(self):
        # The app ships no registration/ templates: every reset page and the
        # email come from django.contrib.admin's defaults.
        user = self.make_user()
        user.email = 'reset@example.com'
        user.save()
        response = self.client.post('/accounts/password_reset/', {'email': user.email}, follow=True)
        self.assertEqual(response.status_code, 200)
        self.assertTemplateUsed(response, 'registration/password_reset_done.html')
        self.assertEqual(len(mail.outbox), 1)
        link = re.search(r'https?://[^/]+(/accounts/reset/\S+/)', mail.outbox[0].body).group(1)
        response = self.client.get(link, follow=True)
        self.assertEqual(response.status_code, 200)
        self.assertTemplateUsed(response, 'registration/password_reset_confirm.html')
        self.assertTrue(response.context['validlink'])

    def test_csrf_failure_outside_api_is_django_page(self):
        client = Client(enforce_csrf_checks=True)
        client.force_login(self.make_user())
        response = client.post('/accounts/logout/')
        self.assertEqual(response.status_code, 403)
        self.assertIn('text/html', response['Content-Type'])
