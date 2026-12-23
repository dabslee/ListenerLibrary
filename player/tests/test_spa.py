import shutil
import tempfile
from pathlib import Path

from django.test import SimpleTestCase, override_settings

from player import spa

INDEX = b'<!doctype html><html><body><div id="root"></div><script src="/static/assets/index-abc.js"></script></body></html>'
SW = b"const VERSION = '__SW_VERSION__';\nself.addEventListener('fetch', () => {});\n"


class SpaTests(SimpleTestCase):
    """The catch-all serves frontend/dist/index.html; FRONTEND_DIR points at a
    temporary directory holding a fake build."""

    def setUp(self):
        self.frontend = Path(tempfile.mkdtemp(prefix='ll-test-frontend-'))
        (self.frontend / 'dist').mkdir()
        (self.frontend / 'public').mkdir()
        override = override_settings(FRONTEND_DIR=self.frontend, DEBUG=True)
        override.enable()
        self.addCleanup(override.disable)
        self.addCleanup(shutil.rmtree, self.frontend, ignore_errors=True)
        spa._file_cache.clear()
        self.addCleanup(spa._file_cache.clear)

    def write(self, relative, content):
        (self.frontend / relative).write_bytes(content)

    def test_spa_routes_return_index(self):
        self.write('dist/index.html', INDEX)
        for url in ['/', '/playlists/', '/playlists/3/edit/', '/track/5/edit/', '/login/', '/play_focus/', '/downloads']:
            with self.subTest(url=url):
                response = self.client.get(url)
                self.assertEqual(response.status_code, 200)
                self.assertEqual(response.content, INDEX)
                self.assertEqual(response['Content-Type'], 'text/html; charset=utf-8')
                self.assertEqual(response['Cache-Control'], 'no-cache')

    def test_missing_build_is_503_with_instructions(self):
        response = self.client.get('/')
        self.assertEqual(response.status_code, 503)
        self.assertIn(b'npm run build', response.content)
        self.assertIn(b'localhost:5173', response.content)

    def test_django_paths_are_not_swallowed(self):
        self.write('dist/index.html', INDEX)
        response = self.client.get('/api/does-not-exist/')
        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.json(), {'error': 'Not found.'})
        # Anonymous: the stream view redirects to the SPA login page.
        self.assertEqual(self.client.get('/track/1/stream/').status_code, 302)
        for url in ['/track/1/download', '/ebook/1/download']:
            self.assertRedirects(self.client.get(url), f'{url}/', 301, 302)
        for url in ['/static/assets/missing.js', '/media/nothing.png', '/favicon.ico', '/favicon.ico/']:
            with self.subTest(url=url):
                # follow: an APPEND_SLASH redirect must not land on the shell either.
                response = self.client.get(url, follow=True)
                self.assertEqual(response.status_code, 404)
                self.assertNotEqual(response.content, INDEX)

    def test_index_is_cached_when_not_debug(self):
        self.write('dist/index.html', INDEX)
        with override_settings(DEBUG=False):
            self.assertEqual(self.client.get('/').content, INDEX)
            self.write('dist/index.html', b'new build')
            self.assertEqual(self.client.get('/').content, INDEX)
        # In DEBUG every request reads the file, so rebuilds show up.
        self.assertEqual(self.client.get('/').content, b'new build')

    def test_service_worker_headers_and_version(self):
        self.write('dist/index.html', INDEX)
        self.write('dist/sw.js', SW)
        response = self.client.get('/sw.js')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/javascript')
        self.assertEqual(response['Service-Worker-Allowed'], '/')
        self.assertEqual(response['Cache-Control'], 'no-cache')
        self.assertNotIn(b'__SW_VERSION__', response.content)
        version = response.content.split(b"'")[1]
        self.assertEqual(len(version), 12)

        # A new build (different index.html) changes the version.
        self.write('dist/index.html', INDEX.replace(b'abc', b'def'))
        self.assertNotEqual(self.client.get('/sw.js').content.split(b"'")[1], version)

    def test_service_worker_falls_back_to_public(self):
        self.write('public/sw.js', SW)
        response = self.client.get('/sw.js')
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"'dev'", response.content)

    def test_service_worker_missing(self):
        self.assertEqual(self.client.get('/sw.js').status_code, 404)

    def test_manifest(self):
        response = self.client.get('/manifest.webmanifest')
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/manifest+json')
        manifest = response.json()
        self.assertEqual(manifest['name'], 'ListenerLibrary')
        self.assertEqual(manifest['start_url'], '/')
        self.assertEqual(manifest['display'], 'standalone')
        self.assertEqual({icon['src'] for icon in manifest['icons']}, {'/static/images/logo.png'})
