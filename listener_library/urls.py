from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.urls import include, path, re_path
from django.views.generic import RedirectView

from player import spa

urlpatterns = [
    path("admin/", admin.site.urls),
    # Login lives in the SPA; Django's password-reset pages link here.
    path("accounts/login/", RedirectView.as_view(url="/login/", query_string=True), name="login"),
    path("accounts/logout/", spa.logout_redirect, name="logout"),
    # Password change/reset pages stay Django's built-in views.
    path("accounts/", include("django.contrib.auth.urls")),
    path("", include("player.urls")),
]

if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)

# Everything else is a client-side route: serve the SPA's index.html. Paths
# owned by Django (API, admin, static/media files, accounts pages, file
# endpoints) and paths that look like files (with or without a trailing
# slash, so APPEND_SLASH can't turn /favicon.ico into /favicon.ico/) are
# excluded, so their 404s stay real 404s instead of turning into the app shell.
urlpatterns += [
    re_path(
        r"^(?!(?:api|admin|static|media|accounts)(?:/|$))"
        r"(?!track/\d+/(?:stream|download|transcript/export)/?$)"
        r"(?!.*\.[A-Za-z0-9]+/?$)",
        spa.index,
        name="spa",
    ),
]
