"""Serve the React single-page app: index.html for every client-side route,
the service worker at /sw.js, and the PWA manifest.

The SPA is built by `npm run build` in frontend/ into frontend/dist (see
docs/react-port.md); collectstatic copies its hashed bundles to /static/.
"""
import hashlib
from pathlib import Path

from django.conf import settings
from django.contrib.auth import logout as auth_logout
from django.http import Http404, HttpResponse, HttpResponseNotAllowed, JsonResponse
from django.shortcuts import redirect
from django.templatetags.static import static
from django.views.decorators.http import require_http_methods

# File contents read from disk, keyed by path. Only used when DEBUG is off:
# in development a rebuild must show up without restarting Django.
_file_cache = {}

MISSING_BUILD_HTML = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>ListenerLibrary: frontend not built</title></head>
<body style="font-family: sans-serif; max-width: 40rem; margin: 3rem auto;">
<h1>Frontend not built</h1>
<p>The React frontend has not been built, so there is no
<code>frontend/dist/index.html</code> to serve.</p>
<p>Run <code>npm ci &amp;&amp; npm run build</code> in <code>frontend/</code>, or
for development run <code>npm run dev</code> there and open the Vite dev server
at <a href="http://localhost:5173/">http://localhost:5173/</a>.</p>
</body>
</html>
"""


# Answer to a POST (or other unsafe method) on an SPA route. Template pages
# that were open when the React frontend was deployed still submit their
# forms to these URLs (/upload/, /track/<id>/edit/, /bookmark/create/, ...).
# Serving the app shell with a 200 would look like success while the
# submitted data is silently dropped.
STALE_FORM_HTML = """<!DOCTYPE html>
<html lang="en">
<head><meta charset="utf-8"><title>ListenerLibrary: page out of date</title>
<meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="font-family: sans-serif; max-width: 40rem; margin: 3rem auto; padding: 0 1rem;">
<h1>This page is out of date</h1>
<p>ListenerLibrary was updated while this page was open, so what you just
submitted was <strong>not saved</strong>.</p>
<p><a href="/">Open the app</a> and try again.</p>
</body>
</html>
"""


def _dist_dir():
    return Path(settings.FRONTEND_DIR) / 'dist'


def _read(path):
    """Bytes of `path`, or None if it doesn't exist. Cached unless DEBUG.
    Missing files are not cached, so a build made after startup is found."""
    path = Path(path)
    if not settings.DEBUG and path in _file_cache:
        return _file_cache[path]
    try:
        content = path.read_bytes()
    except FileNotFoundError:
        return None
    if not settings.DEBUG:
        _file_cache[path] = content
    return content


def _index_html():
    return _read(_dist_dir() / 'index.html')


def index(request, *args, **kwargs):
    """Every SPA route: the built index.html. React Router renders the page.
    Only GET and HEAD: anything else is a stale form post (STALE_FORM_HTML)."""
    if request.method not in ('GET', 'HEAD'):
        response = HttpResponseNotAllowed(['GET', 'HEAD'], content=STALE_FORM_HTML)
        response['Content-Type'] = 'text/html; charset=utf-8'
        return response
    content = _index_html()
    if content is None:
        return HttpResponse(MISSING_BUILD_HTML, status=503)
    response = HttpResponse(content, content_type='text/html; charset=utf-8')
    # index.html names the current hashed bundles, so always revalidate it.
    response['Cache-Control'] = 'no-cache'
    return response


def service_worker(request):
    """Serve the service worker from the site root so its scope covers the
    whole origin. The literal __SW_VERSION__ in it is replaced with a hash of
    index.html, so every frontend deploy (new bundle hashes) changes the
    worker's bytes and browsers install the new version. A backend-only
    deploy keeps the same version (see the header of frontend/public/sw.js)."""
    source = _read(_dist_dir() / 'sw.js') or _read(Path(settings.FRONTEND_DIR) / 'public' / 'sw.js')
    if source is None:
        raise Http404('Service worker not found.')
    index_html = _index_html()
    version = hashlib.sha256(index_html).hexdigest()[:12] if index_html is not None else 'dev'
    body = source.replace(b'__SW_VERSION__', version.encode())
    response = HttpResponse(body, content_type='application/javascript')
    response['Service-Worker-Allowed'] = '/'
    response['Cache-Control'] = 'no-cache'
    return response


def web_manifest(request):
    """The PWA web app manifest."""
    logo = static('images/logo.png')
    manifest = {
        'name': 'ListenerLibrary',
        'short_name': 'Listener',
        'description': 'Your personal music and podcast library, playable offline.',
        'start_url': '/',
        'scope': '/',
        'display': 'standalone',
        'orientation': 'portrait',
        'background_color': '#212529',
        'theme_color': '#212529',
        'icons': [
            {'src': logo, 'sizes': '192x192', 'type': 'image/png', 'purpose': 'any'},
            {'src': logo, 'sizes': '512x512', 'type': 'image/png', 'purpose': 'any'},
        ],
    }
    return JsonResponse(manifest, content_type='application/manifest+json')


@require_http_methods(['GET', 'POST'])
def logout_redirect(request):
    """/accounts/logout/: pages cached from the template frontend logged out
    with a POST form here (CsrfViewMiddleware checks its token), so a POST
    still logs out. Either way the browser lands on the SPA login page."""
    if request.method == 'POST':
        auth_logout(request)
    return redirect('/login/')
