"""JSON API for the React frontend. The contract (paths, bodies, DTO shapes,
sync rules) is documented in docs/react-port.md.

Plain Django function views: session-cookie auth, CSRF enforced by
CsrfViewMiddleware (the client sends X-CSRFToken), JSON in and out except for
file uploads, which are multipart.
"""
import json
import logging
import math
import os
import tempfile
import unicodedata
import uuid
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone as dt_timezone
from functools import wraps

import pysrt
from django.conf import settings
from django.contrib.auth import login as auth_login, logout as auth_logout
from django.contrib.auth.forms import AuthenticationForm, UserCreationForm
from django.core.exceptions import RequestDataTooBig, SuspiciousOperation
from django.core.files.base import File
from django.core.paginator import Paginator
from django.db import connection, models, transaction
from django.db.models.functions import Lower
from django.http import Http404, HttpResponse, JsonResponse as DjangoJsonResponse, QueryDict
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.utils.cache import get_conditional_response
from django.views.csrf import csrf_failure as django_csrf_failure
from django.views.decorators.csrf import csrf_exempt, ensure_csrf_cookie
from mutagen import File as MutagenFile

from . import bookmarks as all_bookmarks, booknotes, booksearch, devices, epub, friends as friendships, m4b, readalong, shared_sessions
from .epub_css import storable
from .forms import (
    PictureForm, BookmarkForm, PlaylistForm, PlaylistUploadForm, TrackForm, TrackUploadForm, TranscriptUploadForm,
)
from .media_types import is_audio_filename, unsupported_audio_message
from .models import (
    Bookmark, Ebook, EbookAnnotation, EbookContent, EbookReading, Playlist, PlaylistItem, PodcastProgress, Track, Transcript,
    UserPlaybackState, UserProfile, UserTrackLastPlayed, delete_file_if_unused,
)
from .progress import place_in_book
from .serializers import (
    accessible_playlist_ids, accessible_track_ids, annotation_dto, bookmark_dto, ebook_dto, file_url, finite, is_finished,
    matches, person_dto, playback_state_dto, playlist_detail,
    playlist_ref, playlist_summary_dto, reading_dto, serialize_tracks, storage_info, storage_limit, storage_usage,
    track_dto, track_option_dto, transcript_dto, user_dto, with_playlist_stats, with_transcript_status,
)

TRACKS_PER_PAGE = 10
PLAYLISTS_PER_PAGE = 10
TRANSCRIPTS_PER_PAGE = 20
# Largest ?per_page= the track and playlist lists accept.
MAX_PER_PAGE = 60
# Items per shelf on the home page, and how many recently played podcast and
# audiobook tracks are looked through to fill "Continue listening".
HOME_SHELF_SIZE = 12
HOME_CONTINUE_BATCH = 50
# Transcript search parses at most this many matching transcripts' SRT (of the
# first SEARCH_MAX_CANDIDATES the database finds) and returns at most this many segments, to bound the work per request.
SEARCH_MAX_TRANSCRIPTS = 10
SEARCH_MAX_CANDIDATES = 100
SEARCH_MAX_RESULTS = 20
# A device that reported is_playing this recently is treated as the active
# device: a paused/idle device can't replace its state (see _update_playback).
ACTIVE_DEVICE_WINDOW = timedelta(seconds=30)
# PlaylistItem.order is a PositiveIntegerField (a 32-bit integer in Postgres).
MAX_ORDER = 2147483647
# Most track ids one playlist save or reorder may send. Bounds the work per
# request (DATA_UPLOAD_MAX_NUMBER_FIELDS in settings.py leaves room for it) and
# stays far below Postgres's 65535 bind parameters for the pk__in lookup.
MAX_PLAYLIST_TRACKS = 5000
# Largest transcript (.srt) upload read into memory. A multi-hour podcast's
# SRT is well under 1 MB.
MAX_SRT_BYTES = 10 * 1024 * 1024
# Highlights, notes and bookmarks one user may have in one book, and the
# characters in a note or in the text it is about.
MAX_ANNOTATIONS = 5000
MAX_NOTE_LENGTH = 10_000
# How far ahead of the server's a device's clock may be. A note from later than
# that is taken to be from now, or no other device could change it until then.
MAX_CLOCK_AHEAD_MS = 10_000


# --- Plumbing ---

class JsonResponse(DjangoJsonResponse):
    """JsonResponse that refuses NaN and Infinity. json.dumps would otherwise
    write bare NaN/Infinity tokens, which the browser's JSON.parse rejects, so
    one bad float would make a whole response unreadable. Inputs are validated
    (_float) and the serializers clamp stored floats, so this only fires on a
    new bug, and then as a logged JSON 500 (api_view) rather than a corrupt
    body."""

    def __init__(self, data, *args, json_dumps_params=None, **kwargs):
        params = {'allow_nan': False, **(json_dumps_params or {})}
        super().__init__(data, *args, json_dumps_params=params, **kwargs)


class ApiError(Exception):
    """Raised inside a view to return {error, errors} with a status code."""

    def __init__(self, status, message, errors=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.errors = errors


def error_response(status, message, errors=None):
    body = {'error': message}
    if errors:
        body['errors'] = errors
    return JsonResponse(body, status=status)


def validation_error(errors):
    """400 for a {field: [messages]} dict; the first message is the summary."""
    first = next((msgs[0] for msgs in errors.values() if msgs), 'Invalid input.')
    return ApiError(400, first, errors)


def form_errors(form):
    return {field: [e['message'] for e in errs] for field, errs in form.errors.get_json_data().items()}


def _parse_body(request):
    """JSON bodies become a dict; form/multipart bodies stay a QueryDict
    (request.POST, with files in request.FILES)."""
    if request.content_type == 'application/json':
        if not request.body:
            return {}
        try:
            data = json.loads(request.body)
        except (ValueError, UnicodeDecodeError):
            raise ApiError(400, 'Invalid JSON.')
        if not isinstance(data, dict):
            raise ApiError(400, 'Expected a JSON object.')
        return data
    return request.POST


def api_view(*methods, auth=True):
    """Wrap a JSON API view: 405 for other methods (with Allow), 401 JSON when
    `auth` and the user is anonymous (never a login redirect), the parsed body
    in request.data, and ApiError / Http404 turned into {error, errors}. Any
    other exception is logged and becomes a JSON 500, so API clients never
    get Django's HTML error page."""
    def decorator(view):
        @wraps(view)
        def wrapper(request, *args, **kwargs):
            if request.method not in methods:
                response = error_response(405, f'Method {request.method} not allowed.')
                response['Allow'] = ', '.join(methods)
                return response
            if auth and not request.user.is_authenticated:
                return error_response(401, 'Authentication required.')
            try:
                request.data = _parse_body(request)
                return view(request, *args, **kwargs)
            except ApiError as e:
                return error_response(e.status, e.message, e.errors)
            except Http404:
                return error_response(404, 'Not found.')
            except RequestDataTooBig:
                return error_response(413, 'Request body too large.')
            except SuspiciousOperation as e:
                # Too many fields/files, malformed multipart, etc.: Django
                # itself answers these with a 400.
                logging.warning(f"Bad API request to {request.path}: {e}")
                return error_response(400, 'Bad request.')
            except Exception:
                logging.exception(f"Unhandled error in API view {request.method} {request.path}")
                return error_response(500, 'Server error. Please try again.')
        return wrapper
    return decorator


def not_found(request, *args, **kwargs):
    """Unknown /api/ paths get a JSON 404 rather than the SPA or an HTML page."""
    return error_response(404, 'Not found.')


def csrf_failure(request, reason=''):
    """CSRF_FAILURE_VIEW: JSON 403 for the API, Django's page elsewhere."""
    if request.path.startswith('/api/'):
        return error_response(403, 'CSRF verification failed. Reload the page and try again.')
    return django_csrf_failure(request, reason=reason)


def _getlist(data, key):
    if isinstance(data, QueryDict):
        return data.getlist(key)
    value = data.get(key)
    if value is None:
        return []
    return value if isinstance(value, list) else [value]


def _bool(value):
    if isinstance(value, str):
        return value.strip().lower() in ('1', 'true', 'on', 'yes')
    return bool(value)


def _track_id_list(raw, too_many):
    if isinstance(raw, list) and len(raw) > MAX_PLAYLIST_TRACKS:
        raise validation_error({'track_ids': [too_many]})
    track_ids = [_int(v) for v in raw] if isinstance(raw, list) else None
    if track_ids is None or None in track_ids:
        raise validation_error({'track_ids': ['Expected a list of track ids.']})
    return track_ids


def _int(value):
    """int(value), or None when missing or not an integer. JSON's 1e400 and
    Infinity parse to float('inf'), which int() refuses with OverflowError."""
    if value is None or value == '' or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return None


def _float(value):
    """float(value), or None when missing, malformed or not finite (NaN,
    Infinity, 1e400): those can't be written back out as JSON."""
    if value is None or value == '' or isinstance(value, bool):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return result if math.isfinite(result) else None


def _position(value):
    """A playback position in seconds: None when invalid (see _float);
    negative values are clamped to 0."""
    result = _float(value)
    return None if result is None else max(result, 0.0)


def _optional_id(data, key):
    """An optional id field: None when absent/null/'', 400 when malformed."""
    raw = data.get(key)
    if raw is None or raw == '':
        return None
    value = _int(raw)
    if value is None:
        raise validation_error({key: ['Enter a whole number.']})
    return value


def _now_ms():
    return int(timezone.now().timestamp() * 1000)


def _paginate(queryset, request, per_page):
    paginator = Paginator(queryset, per_page)
    page = paginator.get_page(request.GET.get('page'))
    meta = {
        'count': paginator.count,
        'page': page.number,
        'num_pages': paginator.num_pages,
        'has_next': page.has_next(),
        'has_previous': page.has_previous(),
    }
    return page, meta


def _per_page(request, default):
    """?per_page=, clamped to 1..MAX_PER_PAGE; `default` when missing or invalid."""
    value = _int(request.GET.get('per_page'))
    return default if value is None else max(1, min(value, MAX_PER_PAGE))


def _track_type(raw):
    """An optional track type: None when absent, 400 when unknown."""
    if not raw:
        return None
    if raw not in dict(Track.TYPE_CHOICES):
        raise validation_error({'type': [f'"{raw}" is not a valid track type.']})
    return raw


def _storage_error(user, new_bytes, what, exclude_track_id=None):
    """The storage-limit message if adding new_bytes would exceed the user's
    limit, else None."""
    if storage_usage(user, exclude_track_id) + new_bytes > storage_limit(user):
        return f"Uploading {what} would exceed your {user.userprofile.storage_limit_gb}GB storage limit."
    return None


def _audio_duration(audio_file):
    """Length in seconds read by mutagen, or 0 when unknown (the
    fix_track_durations worker retries tracks with duration 0)."""
    try:
        audio = MutagenFile(audio_file)
        # `is not None`, not truthiness: a mutagen FileType is a mapping of
        # its tags, so a file without tags is falsy despite having info.
        return audio.info.length if audio is not None else 0
    except Exception as e:
        logging.error(f"Error reading audio file metadata: {e}")
        return 0
    finally:
        audio_file.seek(0)


def _audio_artist(audio_file):
    """The artist in the file's tags, or None."""
    try:
        tags = MutagenFile(audio_file, easy=True)
        names = tags.get('artist') if tags is not None else None
        return _one_line(names[0]) or None if names else None
    except Exception as e:
        logging.warning(f"Error reading audio file tags: {e}")
        return None
    finally:
        audio_file.seek(0)


def _read_srt(srt_file):
    """(content, error) for an uploaded transcript file."""
    if not srt_file.name.lower().endswith('.srt'):
        return None, "Only .srt files are supported for upload."
    if srt_file.size > MAX_SRT_BYTES:
        return None, f"Transcript files must be under {MAX_SRT_BYTES // (1024 * 1024)} MB."
    try:
        content = srt_file.read().decode('utf-8')
        if not pysrt.from_string(content):
            return None, "This file has no transcript in it. An .srt file lists times and the words spoken at each."
        return content, None
    except Exception as e:
        return None, f"Invalid SRT file: {e}"
    finally:
        srt_file.seek(0)


def _owned_track(request, track_id):
    return get_object_or_404(Track.objects.select_related('transcript'), pk=track_id, owner=request.user)


def _owned_playlist(request, playlist_id):
    return get_object_or_404(Playlist.objects.select_related('owner'), pk=playlist_id, owner=request.user)


# --- Session and auth ---

@ensure_csrf_cookie
@api_view('GET', auth=False)
def session(request):
    user = request.user if request.user.is_authenticated else None
    return JsonResponse({'authenticated': user is not None, 'user': user_dto(user) if user else None})


@api_view('POST', auth=False)
def auth_login_view(request):
    form = AuthenticationForm(request, data={
        'username': request.data.get('username', ''),
        'password': request.data.get('password', ''),
    })
    if not form.is_valid():
        raise validation_error(form_errors(form))
    user = form.get_user()
    auth_login(request, user)
    return JsonResponse({'user': user_dto(user)})


@api_view('POST', auth=False)
def auth_logout_view(request):
    auth_logout(request)
    return JsonResponse({'status': 'success'})


@api_view('POST', auth=False)
def auth_register(request):
    form = UserCreationForm(data={
        'username': request.data.get('username', ''),
        'password1': request.data.get('password1', ''),
        'password2': request.data.get('password2', ''),
    })
    # Every account gets the default storage allowance, so registration
    # closes once the allowances would exceed the server's total storage.
    total_storage_limit = UserProfile.objects.aggregate(total=models.Sum('storage_limit_gb'))['total'] or 0
    if total_storage_limit + settings.DEFAULT_USER_STORAGE_LIMIT_GB > settings.STORAGE_LIMIT_GB_TOTAL:
        raise validation_error({'__all__': ["Sign-ups are closed because the server is out of space."]})
    if not form.is_valid():
        raise validation_error(form_errors(form))
    user = form.save()
    # UserProfile is created automatically by the post_save signal.
    auth_login(request, user, backend='django.contrib.auth.backends.ModelBackend')
    return JsonResponse({'user': user_dto(user)})


@api_view('GET')
def profile(request):
    user = request.user
    return JsonResponse({
        'user': user_dto(user),
        'storage': storage_info(user),
        'track_count': Track.objects.filter(owner=user).count(),
        'playlist_count': Playlist.objects.filter(owner=user).count(),
    })


def _set_picture(request, field_name):
    """Set (POST, multipart `picture`) or remove (DELETE) one of the user's pictures."""
    new = None
    if request.method == 'POST':
        form = PictureForm(request.POST, request.FILES)
        if not form.is_valid():
            raise validation_error(form_errors(form))
        new = form.cleaned_data['picture']
    with transaction.atomic():
        user_profile = UserProfile.objects.select_for_update().get(user=request.user)
        old = getattr(user_profile, field_name)
        old_name = old.name if old else ''
        setattr(user_profile, field_name, new)
        user_profile.save(update_fields=[field_name])
        # Pictures are named by content, so the same one again is the same file.
        delete_file_if_unused(UserProfile, field_name, old_name)
    request.user.userprofile = user_profile
    return JsonResponse({'user': user_dto(request.user)})


@api_view('POST', 'DELETE')
def avatar(request):
    return _set_picture(request, 'avatar')


@api_view('POST', 'DELETE')
def background(request):
    return _set_picture(request, 'background')


def _is_look_value(value):
    if isinstance(value, float):
        return math.isfinite(value)  # json.loads takes NaN; the database doesn't
    return value is None or isinstance(value, (bool, int)) or (isinstance(value, str) and len(value) <= 40)


@api_view('PUT')
def appearance(request):
    """Save how the app looks for this user: the options sent replace the
    saved ones, the others stay. Only the shape is checked: the
    options belong to the frontend, which ignores what it doesn't know."""
    look = request.data.get('appearance')
    if not isinstance(look, dict) or len(look) > 40 or not all(len(k) <= 40 and _is_look_value(v) for k, v in look.items()):
        raise ApiError(400, 'Invalid appearance.')
    # Merged into the saved look, so a device that changes the font doesn't
    # undo a color picked on another one meanwhile.
    with transaction.atomic():
        user_profile = UserProfile.objects.select_for_update().get(user=request.user)
        merged = {**(user_profile.appearance or {}), **look}
        if len(merged) > 40:
            merged = look
        UserProfile.objects.filter(pk=user_profile.pk).update(appearance=merged)
    return JsonResponse({'success': True})


@api_view('PUT')
def privacy(request):
    """What friends see: share_listening (what the user is listening to) and
    share_progress (where they are in audiobooks both can open). What isn't
    sent stays."""
    settings_sent = {name: request.data[name] for name in ('share_listening', 'share_progress') if name in request.data}
    errors = {name: ['Expected true or false.'] for name, value in settings_sent.items() if not isinstance(value, bool)}
    if errors or not settings_sent:
        raise validation_error(errors or {'__all__': ['Nothing to change.']})
    user_profile = request.user.userprofile
    for name, value in settings_sent.items():
        setattr(user_profile, name, value)
    user_profile.save(update_fields=list(settings_sent))
    return JsonResponse({'user': user_dto(request.user)})


@api_view('PUT')
def home_sections(request):
    """Which shelves the home page shows, and in which order. The names are the
    frontend's, which ignores what it doesn't know."""
    def names(value):
        return isinstance(value, list) and len(value) <= 20 and all(isinstance(n, str) and len(n) <= 40 for n in value)

    order, hidden = request.data.get('order'), request.data.get('hidden')
    if not names(order) or not names(hidden):
        raise ApiError(400, 'Invalid home sections.')
    user_profile = request.user.userprofile
    user_profile.home_sections = {'order': order, 'hidden': hidden}
    user_profile.save(update_fields=['home_sections'])
    return JsonResponse({'user': user_dto(request.user)})


# --- Tracks ---

@api_view('GET', 'POST')
def tracks(request):
    if request.method == 'POST':
        return _create_track(request)

    user = request.user
    queryset = with_transcript_status(Track.objects.filter(owner=user))

    search = request.GET.get('search')
    artist = request.GET.get('artist')
    playlist_id = _optional_id(request.GET, 'playlist')
    if search:
        queryset = queryset.filter(matches(search, 'name', 'artist'))
    if artist:
        queryset = queryset.filter(artist=artist)
    track_type = _track_type(request.GET.get('type'))
    if track_type:
        queryset = queryset.filter(type=track_type)
    if playlist_id is not None:
        queryset = queryset.filter(playlists__id=playlist_id)

    if request.GET.get('sort') == 'last_played':
        # Most recently played first; never-played tracks last.
        queryset = queryset.annotate(
            user_last_played=models.Max(
                'usertracklastplayed__last_played',
                filter=models.Q(usertracklastplayed__user=user),
            )
        ).order_by(models.F('user_last_played').desc(nulls_last=True), 'name', 'id')
    elif request.GET.get('sort') == 'last_modified':
        # Most recently uploaded or edited first (Track.updated_at).
        queryset = queryset.order_by('-updated_at', '-id')
    else:
        queryset = queryset.order_by('name', 'id')

    page, meta = _paginate(queryset, request, _per_page(request, TRACKS_PER_PAGE))
    return JsonResponse({'results': serialize_tracks(page.object_list, user, with_playlist_ids=True), **meta})


def _create_track(request):
    user = request.user
    form = TrackUploadForm(request.POST, request.FILES, user=user)
    request_transcript = _bool(request.POST.get('request_transcript'))
    transcript_file = request.FILES.get('source_file')
    transcript_content, transcript_error = _read_srt(transcript_file) if transcript_file else (None, None)

    errors = {} if form.is_valid() else form_errors(form)
    if transcript_error:
        errors['source_file'] = [transcript_error]
    if errors:
        raise validation_error(errors)

    audio_file = request.FILES['file']
    limit_error = _storage_error(user, audio_file.size, 'this track')
    if limit_error:
        raise validation_error({'__all__': [limit_error]})

    track = form.save(commit=False)
    track.owner = user
    track.file_size = audio_file.size
    track.duration = _audio_duration(audio_file)
    track.needs_transcode = True
    track.save()

    # Optional `playlists` (ids of the user's own playlists, validated by the
    # form): the new track is appended to the end of each one.
    for playlist in form.cleaned_data.get('playlists') or []:
        PlaylistItem.objects.create(playlist=playlist, track=track, order=_next_order(playlist))
        playlist.touch()

    if transcript_file:
        Transcript.objects.create(
            track=track, source_file=transcript_file, content=transcript_content,
            status='completed', error_message=None,
        )
    elif request_transcript:
        Transcript.objects.create(track=track, status='pending', content='')
    for playlist in form.cleaned_data.get('playlists') or []:
        readalong.tracks_added(playlist)

    track = Track.objects.select_related('transcript').get(pk=track.pk)
    return JsonResponse({'track': serialize_tracks([track], user, with_playlist_ids=True)[0]}, status=201)


@api_view('GET')
def library(request):
    user = request.user
    artists = (
        Track.objects.filter(owner=user).exclude(artist__isnull=True).exclude(artist='')
        .values_list('artist', flat=True).distinct().order_by('artist')
    )
    playlists = Playlist.objects.filter(owner=user).order_by('id')
    return JsonResponse({
        'artists': list(artists),
        'playlists': [playlist_ref(p) for p in playlists],
        'storage': storage_info(user),
    })


def _playlists_to_play_in(tracks, user):
    """{track id: the playlist it most likely belongs to}: one with nothing
    else but that type (a book rather than "Favorites"), then the longest,
    then the user's own, then the oldest."""
    playable = Playlist.objects.accessible_by(user)
    items = list(PlaylistItem.objects.filter(track__in=tracks, playlist__in=playable).select_related('playlist', 'track'))
    counts = {
        row['playlist_id']: row
        for row in PlaylistItem.objects.filter(playlist_id__in={i.playlist_id for i in items}).values('playlist_id').annotate(
            total=models.Count('id'),
            **{t: models.Count('id', filter=models.Q(track__type=t)) for t in Track.RESUMABLE_TYPES},
        )
    }

    def preference(item):
        count = counts[item.playlist_id]
        mixed = count[item.track.type] != count['total']
        return mixed, -count['total'], item.playlist.owner_id != user.id, item.playlist_id

    chosen = {}
    for item in sorted(items, key=preference):
        chosen.setdefault(item.track_id, item.playlist)
    return chosen


def _continue_listening(user):
    """What the user is part-way through, most recently played first: podcast
    episodes, and audiobooks (one entry per book, at the chapter to resume).

    A book is the playlist its chapters are in. When the chapter played last
    is finished, the entry moves on to the next one; a finished book, like a
    finished or barely opened episode, is left out."""
    positions = dict(PodcastProgress.objects.filter(user=user).values_list('track_id', 'position'))
    played = list(
        UserTrackLastPlayed.objects
        .filter(user=user, track__type__in=Track.RESUMABLE_TYPES, track__in=Track.objects.accessible_by(user))
        .order_by('-last_played', '-track_id').values_list('track_id', 'track__type', 'track__duration')
    )
    played_ids = {track_id for track_id, _, _ in played}

    def in_progress(track_id, duration):
        position = positions.get(track_id) or 0
        return position > 0 and not is_finished(position, duration)

    # Finished chapters still matter: the book goes on after them.
    waiting = [track_id for track_id, kind, duration in played if kind == 'audiobook' or in_progress(track_id, duration)]
    picks = []  # (track, playlist or None, book stats or None)
    seen = set()  # chapters of the books already dealt with
    while waiting and len(picks) < HOME_SHELF_SIZE:
        batch, waiting = waiting[:HOME_CONTINUE_BATCH], waiting[HOME_CONTINUE_BATCH:]
        tracks = Track.objects.in_bulk(batch)
        playlist_of = _playlists_to_play_in(tracks.values(), user)
        book_ids = {playlist_of[t.id].id for t in tracks.values() if t.type == 'audiobook' and t.id in playlist_of}
        chapters = {}  # playlist id -> its audiobook tracks in order
        for item in (
            PlaylistItem.objects.filter(playlist_id__in=book_ids, track__type='audiobook')
            .select_related('track').order_by('order', 'id')
        ):
            chapters.setdefault(item.playlist_id, []).append(item.track)

        for track_id in batch:
            track = tracks.get(track_id)
            if track is None or track_id in seen or len(picks) >= HOME_SHELF_SIZE:
                continue
            playlist = playlist_of.get(track_id)
            position = positions.get(track_id) or 0
            if track.type != 'audiobook' or playlist is None:
                if in_progress(track_id, track.duration):
                    picks.append((track, playlist, None))
                continue
            book = chapters[playlist.id]
            seen.update(t.id for t in book)
            index = next(i for i, t in enumerate(book) if t.id == track_id)
            place = place_in_book(book, index, positions, played_ids)
            if place is None:
                continue
            index, position = place
            picks.append((book[index], playlist, {
                'chapter': index + 1,
                'chapter_count': len(book),
                'elapsed': finite(sum(t.duration for t in book[:index]) + position),
                'duration': finite(sum(t.duration for t in book)),
            }))
        waiting = [track_id for track_id in waiting if track_id not in seen]

    ids = [track.id for track, _, _ in picks]
    fresh = {t.id: t for t in with_transcript_status(Track.objects.filter(pk__in=ids))}
    dtos = {dto['id']: dto for dto in serialize_tracks(fresh.values(), user)}
    return [
        {
            'track': dtos[track.id],
            'playlist': playlist_ref(playlist),
            'image_url': file_url(playlist.image if playlist and book else None) or dtos[track.id]['icon_url'],
            'book': book,
        }
        for track, playlist, book in picks
    ]


@api_view('GET')
def home(request):
    """The home page's shelves (see docs/react-port.md)."""
    user = request.user
    own = with_transcript_status(Track.objects.filter(owner=user))
    playlists = _with_last_played(with_playlist_stats(Playlist.objects.accessible_by(user)), user)

    def shelf(queryset):
        return [playlist_summary_dto(p, user) for p in queryset[:HOME_SHELF_SIZE]]

    audiobooks = playlists.filter(pk__in=PlaylistItem.objects.filter(track__type='audiobook').values('playlist_id'))
    songs = own.filter(type='song', usertracklastplayed__user=user).order_by('-usertracklastplayed__last_played', 'id')
    played = UserTrackLastPlayed.objects.filter(user=user).values('track_id')
    # Marked as played counts too; marked as unplayed is stored as position 0.
    started = PodcastProgress.objects.filter(user=user, position__gt=0).values('track_id')
    episodes = own.filter(type='podcast').exclude(pk__in=played).exclude(pk__in=started).order_by('-id')
    return JsonResponse({
        'continue_listening': _continue_listening(user),
        'recent_playlists': shelf(
            playlists.filter(user_last_played__isnull=False).order_by('-user_last_played', 'id')
        ),
        'new_playlists': shelf(playlists.order_by('-id')),
        'audiobooks': shelf(audiobooks.order_by(models.F('user_last_played').desc(nulls_last=True), '-id')),
        'new_episodes': serialize_tracks(episodes[:HOME_SHELF_SIZE], user),
        'recent_songs': serialize_tracks(songs[:HOME_SHELF_SIZE], user),
    })


@api_view('GET')
def track_options(request):
    tracks = Track.objects.filter(owner=request.user).order_by('name', 'id')
    return JsonResponse([track_option_dto(t) for t in tracks], safe=False)


@api_view('POST')
def track_access(request):
    """Which of these tracks the user may play. A browser asks it about the
    tracks saved in it, which may have been saved by someone else."""
    track_ids = _track_id_list(request.data.get('track_ids'), 'Too many tracks.')
    return JsonResponse({
        'user_id': request.user.pk,
        'track_ids': sorted(accessible_track_ids(request.user, track_ids)),
    })


@api_view('GET', 'POST', 'DELETE')
def track_detail(request, track_id):
    track = _owned_track(request, track_id)

    if request.method == 'GET':
        try:
            transcript = transcript_dto(track.transcript)
        except Transcript.DoesNotExist:
            transcript = None
        return JsonResponse({'track': track_dto(track, request.user), 'transcript': transcript})

    if request.method == 'DELETE':
        name = track.name
        track.delete()
        return JsonResponse({'status': 'success', 'message': f'Track "{name}" deleted successfully.'})

    # Every field is optional: start from the current values and apply
    # whatever was sent. Omitted files keep the current audio / icon.
    data = {'name': track.name, 'artist': track.artist or '', 'type': track.type}
    for key in data:
        if key in request.POST:
            data[key] = request.POST[key]
    form = TrackForm(data, request.FILES, instance=track)
    if not form.is_valid():
        raise validation_error(form_errors(form))

    edited = form.save(commit=False)
    # Only what was sent is written: run_transcode_worker may swap the audio
    # file at any moment, and its columns must not go back to the old one.
    changed = [key for key in data if key in request.POST] + ['updated_at']
    if 'icon' in form.changed_data:
        changed.append('icon')
    audio_file = request.FILES.get('file')
    if audio_file:
        limit_error = _storage_error(request.user, audio_file.size, 'this track', exclude_track_id=track.pk)
        if limit_error:
            raise validation_error({'__all__': [limit_error]})
        edited.file_size = audio_file.size
        edited.duration = _audio_duration(audio_file)
        edited.needs_transcode = True
        changed += ['file', 'file_size', 'duration', 'needs_transcode']
    with transaction.atomic():
        old_files = Track.objects.select_for_update().filter(pk=track.pk).values('file', 'icon').first()
        if old_files is None:
            raise Http404
        edited.save(update_fields=changed)
    # A replaced audio file or icon is no longer counted by the storage
    # quota, so it must not stay on disk.
    for field_name, old_name in old_files.items():
        if field_name in changed:
            delete_file_if_unused(Track, field_name, old_name)
    return JsonResponse({'track': track_dto(_owned_track(request, track_id), request.user)})


# --- Transcripts ---

@api_view('POST')
def track_transcript(request, track_id):
    track = _owned_track(request, track_id)
    action = request.data.get('action')
    # The source file stored so far; replaced below, so deleted afterwards.
    old_source = Transcript.objects.filter(track=track).values_list('source_file', flat=True).first() or ''

    if action == 'request':
        transcript, _ = Transcript.objects.update_or_create(
            track=track,
            defaults={'status': 'pending', 'source_file': None, 'error_message': None},
        )
    elif action == 'upload':
        form = TranscriptUploadForm(request.POST, request.FILES)
        if not form.is_valid():
            raise validation_error(form_errors(form))
        srt_file = request.FILES['source_file']
        transcript, _ = Transcript.objects.get_or_create(track=track)
        content, error = _read_srt(srt_file)
        if error and transcript.status == 'completed':
            # Keep the one that works.
            raise validation_error({'source_file': [error]})
        if error:
            # Saved as a failed transcript so the error shows in the UI. The
            # rejected file itself is not stored.
            transcript.status = 'failed'
            transcript.error_message = error
        else:
            transcript.source_file = srt_file
            transcript.content = content
            transcript.status = 'completed'
            transcript.error_message = None
        transcript.save()
    else:
        raise validation_error({'action': ["Expected 'request' or 'upload'."]})

    current_source = transcript.source_file.name if transcript.source_file else ''
    if old_source and old_source != current_source:
        delete_file_if_unused(Transcript, 'source_file', old_source)
    return JsonResponse({'transcript': transcript_dto(transcript)})


@api_view('POST')
def cancel_transcript(request, track_id):
    track = _owned_track(request, track_id)
    try:
        transcript = track.transcript
    except Transcript.DoesNotExist:
        raise ApiError(404, 'Transcript not found.')

    if transcript.status not in ('pending', 'processing'):
        raise ApiError(400, 'Only pending or processing transcripts can be canceled.')

    transcript.give_up('Canceled.')
    transcript.save()
    return JsonResponse({'transcript': transcript_dto(transcript)})


@api_view('GET')
def transcript_segments(request, track_id):
    # Owner or accessor: transcript search already exposes shared tracks'
    # text, and the focus player shows the transcript of whatever is playing,
    # also in a shared session.
    track = get_object_or_404(shared_sessions.hearable_tracks(request.user).select_related('transcript'), pk=track_id)
    try:
        transcript = track.transcript
    except Transcript.DoesNotExist:
        return JsonResponse({'status': 'unavailable'})
    if transcript.status != 'completed':
        return JsonResponse({'status': 'unavailable'})

    segments = [
        {'start': sub.start.ordinal / 1000.0, 'end': sub.end.ordinal / 1000.0, 'text': sub.text}
        for sub in pysrt.from_string(transcript.content)
    ]
    return JsonResponse({'status': 'success', 'transcript': segments})


@api_view('GET')
def transcripts(request):
    queryset = (
        Transcript.objects.filter(track__owner=request.user)
        .select_related('track').order_by('-created_at', '-id')
    )
    page, meta = _paginate(queryset, request, TRANSCRIPTS_PER_PAGE)
    transcripts = list(page.object_list)
    track_dtos = serialize_tracks([t.track for t in transcripts], request.user)
    results = [
        {'track': track, 'transcript': transcript_dto(t)}
        for t, track in zip(transcripts, track_dtos)
    ]
    return JsonResponse({'results': results, **meta})


def _is_spoken(needle, srt):
    """Whether the text has it, rather than a subtitle's number or time
    (a search for "1984" matches the 1984th subtitle of a long book)."""
    lines = booksearch.straight(srt.lower()).splitlines()
    return any(
        needle in line for line, after in zip(lines, [*lines[1:], ''])
        if '-->' not in line and '-->' not in after
    )


@api_view('GET')
def search_transcripts(request):
    """What is said in the tracks the user can reach: their own, or tracks in
    a playlist they have been granted access to. In the words of the playlist's
    EPUB where a track is lined up with one, else in those of its transcript,
    as for the parts of a track that aren't from the book."""
    query = booksearch.plain(request.GET.get('q') or '')
    if len(query) < 2:
        return JsonResponse([], safe=False)

    tracks = Track.objects.accessible_by(request.user)
    playlist_id = _optional_id(request.GET, 'playlist_id')
    if playlist_id is not None:
        tracks = tracks.filter(playlistitem__playlist_id=playlist_id)
    # The playlists page: only tracks in a playlist the user can open, and
    # each hit names the playlist it would play (one hit per playlist).
    in_playlists = _bool(request.GET.get('in_playlists'))
    if in_playlists:
        playlists = Playlist.objects.accessible_by(request.user)
        tracks = tracks.filter(pk__in=PlaylistItem.objects.filter(playlist__in=playlists).values('track_id'))

    with_book = set(tracks.filter(ebooksync__isnull=False).values_list('pk', flat=True))
    in_books, searched = booksearch.search(request.user, with_book, query, SEARCH_MAX_RESULTS, playlist_id) if with_book else ([], {})
    books_tracks = Track.objects.select_related('transcript').in_bulk({track_id for track_id, _, _ in in_books})
    hits = [(books_tracks[track_id], start, text) for track_id, start, text in in_books if track_id in books_tracks]

    pattern = booksearch.either_quotes(query)
    has_it = {'content__iregex': pattern} if pattern else {'content__icontains': query}
    queryset = Transcript.objects.filter(track__in=tracks, **has_it)
    needle = query.lower()
    parsed = 0
    candidates = queryset.select_related('track', 'track__transcript').order_by(
        models.Case(models.When(track__in=searched, then=1), default=0), 'id',
    )[:SEARCH_MAX_CANDIDATES]
    for transcript in candidates.iterator(chunk_size=SEARCH_MAX_TRANSCRIPTS):
        if len(hits) >= SEARCH_MAX_RESULTS:
            break
        if not _is_spoken(needle, transcript.content):
            continue
        parsed += 1
        if parsed > SEARCH_MAX_TRANSCRIPTS:
            break
        try:
            subs = pysrt.from_string(transcript.content)
        except Exception as e:
            logging.error(f"Error parsing transcript {transcript.id}: {e}")
            continue
        for sub in subs:
            start = sub.start.ordinal / 1000.0
            if needle in booksearch.straight(sub.text.lower()) and not booksearch.is_read(searched.get(transcript.track_id, []), start):
                hits.append((transcript.track, start, sub.text.replace('\n', ' ')))
                if len(hits) >= SEARCH_MAX_RESULTS:
                    break

    unique_tracks = list({track.id: track for track, _, _ in hits}.values())
    dto_by_id = {dto['id']: dto for dto in serialize_tracks(unique_tracks, request.user)}

    def hit_dto(track, start, text, **extra):
        return {
            'track': dto_by_id[track.id],
            'start_time': start,
            'start_time_formatted': str(timedelta(seconds=int(start))).zfill(8),  # HH:MM:SS
            'text': text,
            **extra,
        }

    if not in_playlists:
        return JsonResponse([hit_dto(*hit) for hit in hits], safe=False)

    playlists_by_track = {}
    items = (
        PlaylistItem.objects.filter(track__in=unique_tracks, playlist__in=playlists)
        .select_related('playlist').order_by(Lower('playlist__name'), 'playlist_id')
    )
    for item in items:
        playlists_by_track.setdefault(item.track_id, []).append(playlist_ref(item.playlist))
    results = [
        hit_dto(*hit, playlist=ref)
        for hit in hits
        for ref in playlists_by_track.get(hit[0].id, [])
    ]
    return JsonResponse(results[:SEARCH_MAX_RESULTS], safe=False)


# --- Playlists ---

def _parse_playlist_tracks(request, user):
    """Validate the repeated `tracks` field (ids of the user's own tracks).
    Returns (ids in submitted order without duplicates, errors list)."""
    raw = _getlist(request.data, 'tracks')
    if not raw:
        return [], ['This field is required.']
    if len(raw) > MAX_PLAYLIST_TRACKS:
        return [], [f'A playlist can have at most {MAX_PLAYLIST_TRACKS} tracks.']
    ids = []
    seen = set()
    for value in raw:
        track_id = _int(value)
        if track_id is None:
            return [], [f'"{value}" is not a valid track id.']
        if track_id not in seen:
            seen.add(track_id)
            ids.append(track_id)
    owned = set(Track.objects.filter(owner=user, pk__in=ids).values_list('pk', flat=True))
    missing = [i for i in ids if i not in owned]
    if missing:
        return [], [f'Select a valid choice. {missing[0]} is not one of the available choices.']
    return ids, []


def _replace_playlist_tracks(playlist, track_ids):
    """Make the playlist contain exactly track_ids: tracks that stay keep
    their relative order, new ones are appended in the order given."""
    wanted = set(track_ids)
    items = list(playlist.playlistitem_set.order_by('order', 'id'))
    removed = [item.pk for item in items if item.track_id not in wanted]
    if removed:
        PlaylistItem.objects.filter(pk__in=removed).delete()
    kept = [item for item in items if item.track_id in wanted]
    for index, item in enumerate(kept):
        item.order = index
    PlaylistItem.objects.bulk_update(kept, ['order'])
    kept_ids = {item.track_id for item in kept}
    new_ids = [tid for tid in track_ids if tid not in kept_ids]
    PlaylistItem.objects.bulk_create([
        PlaylistItem(playlist=playlist, track_id=tid, order=len(kept) + offset)
        for offset, tid in enumerate(new_ids)
    ])


def _next_order(playlist):
    """Order value that appends to the end of the playlist."""
    max_order = playlist.playlistitem_set.aggregate(m=models.Max('order'))['m']
    if max_order is None:
        return 0
    if max_order >= MAX_ORDER:
        # Items created with the field default (MAX_ORDER) leave no room to
        # append: renumber them 0..n-1 in their current order first.
        items = list(playlist.playlistitem_set.order_by('order', 'id'))
        for index, item in enumerate(items):
            item.order = index
        PlaylistItem.objects.bulk_update(items, ['order'])
        return len(items)
    return max_order + 1


def _playlist_summary(playlist, user):
    return playlist_summary_dto(with_playlist_stats(Playlist.objects.filter(pk=playlist.pk)).get(), user)


def _with_last_played(queryset, user):
    """Annotate playlists with user_last_played: when this user last played
    any of their tracks. A subquery, not a join, so the stats annotations
    (with_playlist_stats) aren't multiplied."""
    last_played = (
        UserTrackLastPlayed.objects.filter(user=user, track__playlistitem__playlist=models.OuterRef('pk'))
        .order_by('-last_played').values('last_played')[:1]
    )
    return queryset.annotate(user_last_played=models.Subquery(last_played))


def _paged_playlists(request):
    """The playlists page: one page of the user's accessible playlists,
    filtered and sorted like the track list.

    search: words in the name, or in the artist of a track in it (an
    audiobook by its author); owner: 'mine' or 'shared';
    artist: playlists holding at least one track by that artist;
    kind: playlists holding at least one track of that type;
    sort: 'last_played' (default: most recently played track first, never
    played last), 'name', 'last_modified' or 'last_shared' (shared with the
    user most recently first, their own last); page."""
    user = request.user
    queryset = Playlist.objects.accessible_by(user)

    search = request.GET.get('search')
    owner = request.GET.get('owner')
    artist = request.GET.get('artist')
    if search:
        queryset = queryset.filter(
            matches(search, 'name')
            | models.Q(pk__in=PlaylistItem.objects.filter(matches(search, 'track__artist')).values('playlist_id'))
        )
    if owner == 'mine':
        queryset = queryset.filter(owner=user)
    elif owner == 'shared':
        queryset = queryset.exclude(owner=user)
    if artist:
        # A subquery, not a join, so the stats annotations aren't multiplied.
        queryset = queryset.filter(
            pk__in=PlaylistItem.objects.filter(track__artist=artist).values('playlist_id')
        )
    kind = _track_type(request.GET.get('kind'))
    if kind:
        queryset = queryset.filter(pk__in=PlaylistItem.objects.filter(track__type=kind).values('playlist_id'))

    queryset = _with_last_played(with_playlist_stats(queryset), user)

    sort = request.GET.get('sort') or 'last_played'
    if sort == 'name':
        queryset = queryset.order_by(Lower('name'), 'id')
    elif sort == 'last_modified':
        queryset = queryset.order_by('-updated_at', '-id')
    elif sort == 'last_shared':
        shares = Playlist.accessors.through.objects.filter(user=user, playlist=models.OuterRef('pk'))
        queryset = queryset.annotate(share_id=models.Subquery(shares.values('id'))).order_by(
            models.F('share_id').desc(nulls_last=True), '-id',
        )
    else:
        queryset = queryset.order_by(
            models.F('user_last_played').desc(nulls_last=True), Lower('name'), 'id'
        )

    page, meta = _paginate(queryset, request, _per_page(request, PLAYLISTS_PER_PAGE))
    return JsonResponse({'results': [playlist_summary_dto(p, user) for p in page.object_list], **meta})


@api_view('GET', 'POST')
def playlists(request):
    user = request.user
    if request.method == 'GET':
        if _bool(request.GET.get('paged')):
            return _paged_playlists(request)
        queryset = with_playlist_stats(Playlist.objects.accessible_by(user)).order_by('id')
        return JsonResponse([playlist_summary_dto(p, user) for p in queryset], safe=False)

    form = PlaylistForm(request.POST, request.FILES)
    errors = {} if form.is_valid() else form_errors(form)
    track_ids, track_errors = _parse_playlist_tracks(request, user)
    if track_errors:
        errors['tracks'] = track_errors
    book = _uploaded_book(request, 'ebook', errors)
    if errors:
        raise validation_error(errors)

    with transaction.atomic():
        playlist = form.save(commit=False)
        playlist.owner = user
        playlist.save()
        PlaylistItem.objects.bulk_create([
            PlaylistItem(playlist=playlist, track_id=tid, order=index) for index, tid in enumerate(track_ids)
        ])
        if book:
            _set_book(playlist, book)
    return JsonResponse({'playlist': _playlist_summary(playlist, user)}, status=201)


def _one_line(text):
    """Tag text (an m4b chapter title or artist) as a one-line name: track
    names can't contain line breaks or other control characters (see
    TrackForm.clean_name)."""
    text = ' '.join((text or '').split())
    return ''.join(ch for ch in text if unicodedata.category(ch) != 'Cc')[:255]


def _expand_playlist_uploads(uploaded_files, work_dir, open_files):
    """Turn the files uploaded for a playlist into the tracks to create, in
    upload order.

    Ordinary audio files become one track each, with the artist from their tags. An .m4b audiobook is split at
    its chapter markers into one .m4a track per chapter, named after the
    chapter and tagged with the book's artist (see player/m4b.py); one without
    chapters becomes a single track named after the file. Each entry is a dict
    of name, artist, file (a Django File), duration and size. Raises
    m4b.M4BError, naming the file, when an .m4b can't be read or split.
    """
    entries = []
    for upload_index, audio_file in enumerate(uploaded_files):
        stem = os.path.splitext(os.path.basename(audio_file.name))[0]

        if not m4b.is_m4b(audio_file.name):
            entries.append({'name': stem, 'artist': _audio_artist(audio_file), 'file': audio_file,
                            'duration': _audio_duration(audio_file), 'size': audio_file.size})
            continue

        # ffmpeg needs a path. Large uploads are already on disk; small ones
        # are held in memory and get written out first.
        if hasattr(audio_file, 'temporary_file_path'):
            source_path = audio_file.temporary_file_path()
        else:
            source_path = os.path.join(work_dir, f'source-{upload_index}.m4b')
            with open(source_path, 'wb') as out:
                for chunk in audio_file.chunks():
                    out.write(chunk)

        try:
            info = m4b.probe(source_path)
            chapter_dir = os.path.join(work_dir, f'chapters-{upload_index}')
            os.makedirs(chapter_dir)
            pieces = m4b.split(source_path, info['chapters'], chapter_dir)
        except m4b.M4BError as e:
            raise m4b.M4BError(f'{os.path.basename(audio_file.name)}: {e}') from e

        artist = _one_line(info['artist']) or None
        for number, (chapter, piece) in enumerate(zip(info['chapters'], pieces), start=1):
            handle = open_files.enter_context(open(piece, 'rb'))
            entries.append({
                # A file without chapters keeps its own name.
                'name': _one_line(chapter['title']) or stem[:255],
                'artist': artist,
                'file': File(handle, name=f'{stem} - {number:03d}.m4a'),
                'duration': chapter['end'] - chapter['start'],
                'size': os.path.getsize(piece),
            })
    return entries


def _store_upload(model, field_name, upload, saved):
    """Store `upload` where model.field_name would, record it in `saved` and
    return its stored name."""
    field = model._meta.get_field(field_name)
    name = field.storage.save(
        field.generate_filename(None, os.path.basename(upload.name)), upload, max_length=field.max_length,
    )
    saved.append((model, field_name, name))
    return name


@api_view('POST')
def upload_playlist(request):
    """Create a playlist from a folder of audio files, one new track each; an
    .m4b audiobook among them becomes one track per chapter."""
    user = request.user
    form = PlaylistUploadForm(request.POST, request.FILES)
    if not form.is_valid():
        raise validation_error(form_errors(form))

    uploaded_tracks = request.FILES.getlist('tracks')
    if not uploaded_tracks:
        raise validation_error({'__all__': ["Please select at least one track file."]})
    unsupported = [f.name for f in uploaded_tracks if not is_audio_filename(f.name)]
    if unsupported:
        raise validation_error({'tracks': [unsupported_audio_message(name) for name in unsupported]})

    # Checked against the uploaded sizes; split chapters (stream-copied, no
    # re-encode) add up to roughly the size of their .m4b.
    tracks_size = sum(f.size for f in uploaded_tracks)
    limit_error = _storage_error(user, tracks_size, 'these tracks')
    if limit_error:
        raise validation_error({'__all__': [limit_error]})
    errors = {}
    book = _uploaded_book(request, 'ebook', errors, other_bytes=tracks_size)
    if errors:
        raise validation_error(errors)

    # Scratch space for .m4b chapter splits; the pieces are copied into media
    # storage as tracks are created, then this is removed.
    with tempfile.TemporaryDirectory() as work_dir, ExitStack() as open_files:
        try:
            entries = _expand_playlist_uploads(uploaded_tracks, work_dir, open_files)
        except m4b.M4BError as e:
            # Nothing has been created yet.
            raise validation_error({'__all__': [str(e)]})

        # Files are stored before their rows are created, so a failure part
        # way deletes them rather than leaving them on disk unused.
        saved = []
        try:
            with transaction.atomic():
                image = form.cleaned_data['image']
                playlist = Playlist.objects.create(
                    name=form.cleaned_data['name'], owner=user,
                    image=_store_upload(Playlist, 'image', image, saved) if image else None,
                )

                # The default icon is stored once and shared by every track
                # (images are content-addressed: see player/storage.py).
                default_icon = form.cleaned_data['default_track_icon']
                default_type = form.cleaned_data['default_track_type']
                artist = _one_line(form.cleaned_data['artist']) or None
                icon_name = _store_upload(Track, 'icon', default_icon, saved) if default_icon else None

                for order, entry in enumerate(entries):
                    track = Track.objects.create(
                        name=entry['name'],
                        artist=artist or entry['artist'],
                        owner=user,
                        file=_store_upload(Track, 'file', entry['file'], saved),
                        icon=icon_name,
                        duration=entry['duration'],
                        file_size=entry['size'],
                        type=default_type,
                        needs_transcode=True,
                    )
                    PlaylistItem.objects.create(playlist=playlist, track=track, order=order)
                if book:
                    book['file'] = _store_upload(Ebook, 'file', book['file'], saved)
                    _set_book(playlist, book)
        except Exception:
            logging.exception("Error uploading playlist")
            # Outside the rolled-back transaction, so these run now.
            for model, field_name, name in saved:
                delete_file_if_unused(model, field_name, name)
            message = 'An error occurred while uploading your playlist. Please try again.'
            raise ApiError(500, message, {'__all__': [message]})

    return JsonResponse({'playlist': _playlist_summary(playlist, user)}, status=201)


@api_view('GET', 'POST', 'DELETE')
def playlist_detail_view(request, playlist_id):
    user = request.user
    if request.method == 'GET':
        playlist = get_object_or_404(Playlist.objects.accessible_by(user).select_related('owner'), pk=playlist_id)
        return JsonResponse(playlist_detail(playlist, user, search=request.GET.get('search')))

    # Editing and deleting are owner-only; accessors get a 404.
    playlist = _owned_playlist(request, playlist_id)
    if request.method == 'DELETE':
        playlist.delete()
        return JsonResponse({'status': 'success'})

    data = {'name': request.POST.get('name', playlist.name)}
    old_image = playlist.image.name if playlist.image else ''
    form = PlaylistForm(data, request.FILES, instance=playlist)
    errors = {} if form.is_valid() else form_errors(form)
    # Optional: set every track in the playlist to this type (say, to turn a
    # book uploaded as podcasts into an audiobook).
    track_type = _track_type(request.POST.get('track_type'))
    track_ids = None
    if 'tracks' in request.POST:
        track_ids, track_errors = _parse_playlist_tracks(request, user)
        if track_errors:
            errors['tracks'] = track_errors
    book = _uploaded_book(request, 'ebook', errors, playlist)
    if errors:
        raise validation_error(errors)

    with transaction.atomic():
        form.save()
        if track_ids is not None:
            _replace_playlist_tracks(playlist, track_ids)
            playlist.touch()
        if track_type:
            # update(), so the tracks' updated_at (Last Modified sort) stays.
            Track.objects.filter(
                owner=user, pk__in=playlist.playlistitem_set.values('track_id'),
            ).update(type=track_type)
        if old_image != (playlist.image.name if playlist.image else ''):
            delete_file_if_unused(Playlist, 'image', old_image)
        if book:
            _set_book(playlist, book)
        elif _bool(request.POST.get('remove_ebook')):
            _remove_book(playlist)
        elif track_ids is not None:
            readalong.tracks_added(playlist)
    return JsonResponse({'playlist': _playlist_summary(playlist, user)})


@api_view('POST')
def reorder_playlist(request, playlist_id):
    playlist = _owned_playlist(request, playlist_id)
    raw = request.data.get('track_ids')
    track_ids = _track_id_list(raw, f'A playlist can have at most {MAX_PLAYLIST_TRACKS} tracks.')

    position = {track_id: index for index, track_id in enumerate(track_ids)}
    items = [item for item in playlist.playlistitem_set.all() if item.track_id in position]
    for item in items:
        item.order = position[item.track_id]
    PlaylistItem.objects.bulk_update(items, ['order'])
    playlist.touch()
    return JsonResponse({'status': 'success'})


@api_view('POST')
def toggle_playlist_track(request, playlist_id):
    """Add the track to the playlist, or remove it if it is already there.
    `action` ('add' or 'remove') says which one is meant, so that a client
    with an outdated view doesn't get the opposite."""
    playlist = _owned_playlist(request, playlist_id)
    track_id = _int(request.data.get('track_id'))
    if track_id is None:
        raise validation_error({'track_id': ['This field is required.']})
    track = get_object_or_404(Track, pk=track_id, owner=request.user)
    wanted = request.data.get('action')
    if wanted not in (None, 'add', 'remove'):
        raise validation_error({'action': ["Expected 'add' or 'remove'."]})

    with transaction.atomic():
        item = PlaylistItem.objects.filter(playlist=playlist, track=track).first()
        if wanted == 'add' and item:
            return JsonResponse({'status': 'success', 'action': 'added',
                                 'message': f'{track.name} is already in {playlist.name}.'})
        if item or wanted == 'remove':
            if item:
                item.delete()
            action = 'removed'
            message = f'Removed {track.name} from {playlist.name}.'
        else:
            PlaylistItem.objects.create(playlist=playlist, track=track, order=_next_order(playlist))
            readalong.tracks_added(playlist)
            action = 'added'
            message = f'Added {track.name} to {playlist.name}.'
        playlist.touch()
    return JsonResponse({'status': 'success', 'action': action, 'message': message})


@api_view('DELETE')
def remove_playlist_track(request, playlist_id, track_id):
    playlist = _owned_playlist(request, playlist_id)
    item = get_object_or_404(PlaylistItem, playlist=playlist, track_id=track_id, track__owner=request.user)
    item.delete()
    playlist.touch()
    return JsonResponse({'status': 'success', 'message': 'Track removed from playlist.'})


# --- Friends (player/friends.py) and the playlists they share ---

@api_view('GET')
def friends(request):
    """The user's friends, with what they are listening to, and the requests
    that wait for an answer, newest first."""
    friend_dtos, incoming, outgoing = friendships.overview(request.user)
    return JsonResponse({'friends': friend_dtos, 'incoming': incoming, 'outgoing': outgoing})


@api_view('POST')
def friend_requests(request):
    """Ask someone, by username, to be friends. Asking who has already asked
    the user accepts that."""
    username = request.data.get('username')
    username = username.strip() if isinstance(username, str) else ''
    if not username:
        raise validation_error({'username': ['Enter a username.']})
    try:
        other, accepted = friendships.ask(request.user, username)
    except friendships.CannotAsk as e:
        raise validation_error({'username': [str(e)]})
    return JsonResponse({'status': 'accepted' if accepted else 'requested', 'username': other.username}, status=201)


@api_view('POST', 'DELETE')
def friend_request(request, request_id):
    """Accept a request (POST: only who was asked), or decline or withdraw it."""
    done = (friendships.accept if request.method == 'POST' else friendships.drop_request)(request.user, request_id)
    if not done:
        raise ApiError(404, 'This friend request is no longer there.')
    return JsonResponse({'status': 'success'})


@api_view('DELETE')
def friend(request, user_id):
    """End a friendship. The playlists the two shared with each other are unshared."""
    if not friendships.end(request.user, user_id):
        raise Http404
    return JsonResponse({'status': 'success'})


@api_view('GET')
def playlist_shares(request, playlist_id):
    """Who the owner can share a playlist with (their friends) and who has it.
    The admin can give it to others, too."""
    playlist = _owned_playlist(request, playlist_id)
    having = {person.id: person for person in playlist.accessors.select_related('userprofile')}
    having.pop(request.user.id, None)
    people = {person.id: person for person in friendships.friends_of(request.user)}
    return JsonResponse({'people': [
        {**person_dto(person), 'is_friend': person.id in people, 'has_access': person.id in having}
        for person in sorted({**having, **people}.values(), key=lambda p: (p.username.lower(), p.id))
    ]})


@api_view('GET', 'PUT')
def playlist_friends(request, playlist_id):
    """Where the user's friends who can open this audiobook are in it, and
    whether the user wants to see that. Empty when not, and for other
    playlists."""
    user = request.user
    playlist = get_object_or_404(Playlist.objects.accessible_by(user), pk=playlist_id)
    if request.method == 'PUT':
        shown = request.data.get('shown')
        if not isinstance(shown, bool):
            raise ApiError(400, 'Invalid setting.')
        (playlist.friends_hidden_by.remove if shown else playlist.friends_hidden_by.add)(user)
    else:
        shown = not playlist.friends_hidden_by.filter(pk=user.pk).exists()
    return JsonResponse({'shown': shown, 'people': friendships.places_in_book(user, playlist) if shown else []})


@api_view('PUT', 'DELETE')
def playlist_share(request, playlist_id, user_id):
    """Share a playlist with a friend, or stop. Someone it is shared with can
    remove themselves, too."""
    user = request.user
    if request.method == 'DELETE' and user_id == user.id:
        mine = Playlist.accessors.through.objects.filter(user=user, playlist=playlist_id)
        if not mine.delete()[0]:
            raise Http404
        return JsonResponse({'status': 'success'})

    playlist = _owned_playlist(request, playlist_id)
    if request.method == 'DELETE':
        playlist.accessors.remove(user_id)
    elif not friendships.share(user, user_id, playlist):
        raise ApiError(400, 'You can only share with friends.')
    return JsonResponse({'status': 'success'})


# --- Shared sessions (player/shared_sessions.py) ---

def _session_state(request):
    """What the host's player reports: {field: value} for a SharedSession."""
    data, user = request.data, request.user
    track_ids = {name: _optional_id(data, name) for name in ('track_id', 'next_track_id')}
    # Whatever isn't the host's to play isn't theirs to play to others.
    known = accessible_track_ids(user, track_ids.values())
    playlist_id = _optional_id(data, 'playlist_id')
    rate = _float(data.get('playback_rate')) or 1
    state = {name: value if value in known else None for name, value in track_ids.items()}
    return {
        **state,
        'playlist_id': playlist_id if accessible_playlist_ids(user, [playlist_id]) else None,
        **{name: _id_list(data, name)[:shared_sessions.QUEUE_KEPT] for name in ('up_next_ids', 'rest_ids')},
        'position': _position(data.get('position')) or 0,
        'is_playing': state['track_id'] is not None and _bool(data.get('is_playing')),
        'playback_rate': min(max(rate, 0.25), 4),
        'recorded_at': _recorded_at(data.get('recorded_at'), timezone.now()),
    }


def _id_list(data, key):
    raw = data.get(key)
    ids = [_int(i) for i in raw] if isinstance(raw, list) else [] if raw is None else [None]
    # Larger ones than the database has fail when they are looked up.
    if any(i is None or not 0 < i < 2**63 for i in ids):
        raise validation_error({key: ['Expected a list of ids.']})
    return ids


def _session_client(request):
    client = request.data.get('client')
    if not isinstance(client, str) or not 0 < len(client) <= 64:
        raise validation_error({'client': ['Expected an id of up to 64 characters.']})
    return client


def _session_over():
    return ApiError(404, 'This shared session has ended.')


def _hosted_session(request, session_id):
    session = shared_sessions.hosted_by(request.user)
    if session is None or session.id != session_id:
        raise _session_over()
    return session


@api_view('GET', 'POST')
def shared_session_list(request):
    """The sessions friends invited the user to and the one they have open; or
    open one, with what plays."""
    user = request.user
    if request.method == 'POST':
        session = shared_sessions.start(user, _session_client(request), _session_state(request))
        return JsonResponse({'session': shared_sessions.host_dto(session)}, status=201)
    hosted = shared_sessions.hosted_by(user)
    return JsonResponse({
        'hosting': shared_sessions.host_dto(hosted) if hosted else None,
        'invitations': [shared_sessions.invitation_dto(m) for m in shared_sessions.invited(user)],
    })


@api_view('GET', 'POST', 'DELETE')
def shared_session(request, session_id):
    """GET: what plays, for who joined; with `known` (a version), as soon as
    that is another one. The host reports that (POST; `leaving` when the page
    closes) and ends the session (DELETE)."""
    if request.method == 'GET':
        known = request.GET.get('known')
        waited = shared_sessions.await_news(request.user, session_id, known) if known else 0
        member = shared_sessions.listen(request.user, session_id)
        if member is None:
            raise _session_over()
        # Not part of the round trip, which the guest sets its clock by.
        return JsonResponse({'session': shared_sessions.session_dto(member), 'waited_ms': waited})
    if request.method == 'DELETE':
        shared_sessions.end(session_id, request.user)
        return JsonResponse({'status': 'success'})
    state = None if _bool(request.data.get('leaving')) else _session_state(request)
    session = shared_sessions.report(session_id, request.user, _session_client(request), state)
    if session is None:
        raise _session_over()
    return JsonResponse({'session': shared_sessions.host_dto(session), 'server_time_ms': _now_ms()})


@api_view('GET')
def shared_session_queue(request, session_id):
    """What plays next, and a book's chapters, for who joined."""
    member = shared_sessions.listen(request.user, session_id)
    if member is None:
        raise _session_over()
    return JsonResponse(shared_sessions.queue_dto(member))


@api_view('POST', 'DELETE')
def shared_session_join(request, session_id):
    """Join (again), or leave."""
    if request.method == 'DELETE':
        shared_sessions.leave(request.user, session_id)
        return JsonResponse({'status': 'success'})
    try:
        member = shared_sessions.join(request.user, session_id)
    except shared_sessions.CannotJoin as e:
        raise ApiError(409, str(e))
    if member is None:
        raise _session_over()
    return JsonResponse({'session': shared_sessions.session_dto(member)})


@api_view('GET', 'POST')
def shared_session_commands(request, session_id):
    """POST: a guest who may presses something. GET: the host's player asks what
    they pressed since the command `after`, which it waits for."""
    if request.method == 'GET':
        found = shared_sessions.await_commands(
            request.user, session_id, request.GET.get('client', ''), max(0, _int(request.GET.get('after')) or 0),
        )
        if found is None:
            raise _session_over()
        commands, waited = found
        return JsonResponse({'commands': [shared_sessions.command_dto(c) for c in commands], 'waited_ms': waited})
    data = request.data
    action, value = data.get('action'), None
    if not isinstance(action, str) or action not in shared_sessions.COMMANDS:
        raise validation_error({'action': ['Unknown action.']})
    limits = shared_sessions.COMMANDS[action]
    if limits:
        value = _float(data.get('value'))
        if value is None:
            raise validation_error({'value': ['Expected a number.']})
        value = min(max(value, limits[0]), limits[1])
    done = shared_sessions.command(request.user, session_id, action, value, _optional_id(data, 'track_id'))
    if done is None:
        raise _session_over()
    if not done:
        raise ApiError(403, 'Only the host controls playback.')
    return JsonResponse({'status': 'success'})


@api_view('PUT', 'PATCH', 'DELETE')
def shared_session_member(request, session_id, user_id):
    """The host invites a friend, changes whether they can control the player,
    or takes someone out."""
    session = _hosted_session(request, session_id)
    can_control = _bool(request.data.get('can_control')) if request.method != 'DELETE' else False
    if request.method == 'DELETE':
        shared_sessions.remove(session, user_id)
    elif request.method == 'PATCH':
        if not shared_sessions.allow_control(session, user_id, can_control):
            raise ApiError(404, 'They are not invited any more.')
    elif not shared_sessions.invite(session, user_id, can_control):
        raise ApiError(400, 'You can only invite friends.')
    return JsonResponse({'session': shared_sessions.host_dto(session)})


# --- Books to read along in (player/readalong.py) ---

def _ebook_or_none(request, playlist_id):
    """The book of a playlist the user may open, without its text."""
    playlist = get_object_or_404(Playlist.objects.accessible_by(request.user), pk=playlist_id)
    return Ebook.objects.select_related('playlist').filter(playlist=playlist).first()


def _ebook(request, playlist_id):
    ebook = _ebook_or_none(request, playlist_id)
    if ebook is None:
        raise Http404
    return ebook


def _ebook_by_id(request, ebook_id, books=Ebook.objects):
    return get_object_or_404(books, pk=ebook_id, playlist__in=shared_sessions.readable_playlists(request.user))


def _ebook_dto(ebook):
    readalong.refresh(ebook)
    return ebook_dto(ebook, readalong.track_statuses(ebook))


def _uploaded_book(request, field, errors, playlist=None, other_bytes=0):
    """The EPUB in a form's `field`, read (the fields of an Ebook), or None.
    What is wrong with it goes in `errors`. It replaces the book `playlist`
    has, and is uploaded together with `other_bytes` of other files."""
    upload = request.FILES.get(field)
    if upload is None:
        return None
    replaced = Ebook.objects.filter(playlist=playlist).values_list('file_size', flat=True).first() if playlist else None
    if not upload.name.lower().endswith('.epub'):
        error = 'Only .epub files are supported.'
    elif upload.size > epub.MAX_EPUB_BYTES:
        error = f'EPUB files must be under {epub.MAX_EPUB_BYTES // (1024 * 1024)} MB.'
    else:
        error = _storage_error(request.user, upload.size + other_bytes - (replaced or 0), 'this book')
    if not error:
        try:
            book = epub.parse_epub(upload)
        except epub.EpubError as e:
            error = str(e)
    if error:
        errors[field] = [error]
        return None
    upload.seek(0)
    # Production's nginx serves most of /media/ to anyone who knows the address.
    upload.name = f'{uuid.uuid4().hex}.epub'
    return {'file': upload, 'file_size': upload.size, **book}


def _remove_book(playlist):
    with transaction.atomic():
        # The lock readalong.refresh stores its results under: one stored
        # halfway through would be left without its book.
        for ebook in Ebook.objects.select_for_update().filter(playlist=playlist):
            ebook.delete()


def _set_book(playlist, book):
    """Give the playlist a book (from _uploaded_book) instead of the one it
    has, with everyone's notes in that, and queue the transcripts it needs.
    Call it in a transaction."""
    # The lock keeps two uploads at once from both adding a book.
    Playlist.objects.select_for_update().get(pk=playlist.pk)
    replaced = Ebook.objects.select_for_update().filter(playlist=playlist).first()
    notes = booknotes.moved(replaced, book['content']) if replaced else []
    _remove_book(playlist)
    fields = {name: value for name, value in book.items() if name != 'content'}
    ebook = Ebook.objects.create(playlist=playlist, **fields)
    EbookContent.objects.create(ebook=ebook, data=book['content'])
    booknotes.keep(ebook, notes)
    readalong.request_transcripts(playlist)
    return ebook


@api_view('GET', 'POST', 'DELETE')
def playlist_ebook(request, playlist_id):
    """The playlist's book: add or replace it (multipart `file`), or remove it."""
    if request.method == 'GET':
        ebook = _ebook_or_none(request, playlist_id)
        return JsonResponse({'ebook': _ebook_dto(ebook) if ebook else None})

    playlist = _owned_playlist(request, playlist_id)
    if request.method == 'DELETE':
        if not Ebook.objects.filter(playlist=playlist).exists():
            raise Http404
        _remove_book(playlist)
        return JsonResponse({'status': 'success'})

    errors = {}
    book = _uploaded_book(request, 'file', errors, playlist)
    if book is None:
        raise validation_error(errors or {'file': ['Choose an EPUB file.']})
    with transaction.atomic():
        ebook = _set_book(playlist, book)
    return JsonResponse({'ebook': _ebook_dto(ebook)}, status=201)


@api_view('POST')
def transcribe_for_ebook(request, playlist_id):
    """Queue the tracks that have no transcript, or whose transcription failed."""
    _owned_playlist(request, playlist_id)
    ebook = _ebook(request, playlist_id)
    readalong.request_transcripts(ebook.playlist)
    return JsonResponse({'ebook': _ebook_dto(ebook)})


@api_view('GET')
def ebook_content(request, ebook_id):
    """The whole book (see player/epub.py). It never changes under the same
    id, so a browser that has it is only told so (304)."""
    ebook = _ebook_by_id(request, ebook_id)
    # Another number when what epub.py makes of a book changes.
    etag = f'"ebook-{ebook.id}-2"'
    response = get_conditional_response(request, etag=etag)
    if response is None:
        content = readalong.current_content(ebook)
        if content is None:
            raise Http404
        response = JsonResponse({
            'id': ebook.id,
            'title': ebook.title,
            'author': ebook.author,
            'contents': content.get('contents', []),
            'documents': [
                {**{key: d[key] for key in ('html', 'root', 'body', 'styles', 'first')}, 'count': len(d['sentences'])}
                for d in content['documents']
            ],
            'styles': content['styles'],
            'fonts': content['fonts'],
            'files': len(ebook.files),
        })
        if 'contents' not in content:  # it couldn't be read again, for now
            response['Cache-Control'] = 'no-store'
            return response
    response['ETag'] = etag
    response['Cache-Control'] = 'private, no-cache'
    return response


@api_view('GET')
def ebook_sync(request, playlist_id):
    """When each track reads which sentences, for the tracks lined up so far.
    `id` is null when the playlist has no book: the player asks this for
    everything it plays."""
    return _ebook_sync(_ebook_or_none(request, playlist_id))


@api_view('GET')
def track_ebook_sync(request, track_id):
    """The same for a track that is played on its own: from the book of a
    playlist it is in."""
    playlists = shared_sessions.readable_playlists(request.user)
    books = Ebook.objects.filter(playlist__in=playlists, playlist__playlistitem__track=track_id).order_by('id')
    return _ebook_sync(next((b for b in books if b.playlist.owner_id == request.user.id), books.first()))


def _ebook_sync(ebook):
    if ebook is None:
        return JsonResponse({'id': None, 'tracks': [], 'waiting': []})
    readalong.refresh(ebook)
    cues = dict(ebook.syncs.values_list('track_id', 'cues'))
    statuses = readalong.track_statuses(ebook)
    return JsonResponse({
        'id': ebook.id,
        'tracks': [{'track_id': track_id, 'cues': cues[track_id]} for track_id, status in statuses if status == 'ready'],
        # Not lined up yet, but going to be.
        'waiting': [track_id for track_id, status in statuses if status in ('waiting', 'aligning')],
    })


@api_view('GET')
def ebook_file(request, ebook_id, number):
    """A picture or font in a book. Only the types in epub.FILE_TYPES, whatever
    the file really holds, and without scripts (an SVG can have them) should
    someone open it as a page of this site."""
    ebook = _ebook_by_id(request, ebook_id)
    with ebook.file.open('rb') as f:
        found = epub.read_file(f, ebook.files, number)
    if found is None:
        raise Http404
    data, content_type = found
    return HttpResponse(data, content_type=content_type, headers={
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        'Cache-Control': 'private, max-age=604800',
    })


# --- Notes in a book: each reader's own ---

def _count(value, maximum=MAX_ORDER):
    """A whole number from 0 to `maximum`, else None."""
    value = _int(value)
    return value if value is not None and 0 <= value <= maximum else None


def _time_ms(value):
    """A device's epoch ms, at most a moment from now; None when invalid."""
    value = _count(value, 2 ** 53 - 1)  # what JavaScript counts to
    return None if value is None else min(value, _now_ms() + MAX_CLOCK_AHEAD_MS)


def _point(value):
    """[sentence, offset], or None when it isn't one."""
    point = [_count(v) for v in value] if isinstance(value, list) and len(value) == 2 else [None]
    return None if None in point else point


def _annotation_fields(data):
    """The fields of an EbookAnnotation in a request, or a 400."""
    errors, fields = {}, {}
    start, end = _point(data.get('start')), _point(data.get('end'))
    for name, point in (('start', start), ('end', end)):
        if point is None:
            errors[name] = ['Expected [sentence, offset].']
    for name, choices in (('kind', EbookAnnotation.KIND_CHOICES), ('color', EbookAnnotation.COLOR_CHOICES)):
        fields[name] = data.get(name)
        if fields[name] not in [value for value, _ in choices]:
            errors[name] = ['Unknown value.']
    for name in ('note', 'text'):
        value = data.get(name, '')
        if not isinstance(value, str):
            errors[name] = ['Expected text.']
        elif len(value) > MAX_NOTE_LENGTH:
            errors[name] = [f'At most {MAX_NOTE_LENGTH} characters.']
        else:
            fields[name] = storable(value.replace('\0', ''))
    for name in ('created_at_ms', 'updated_at_ms'):
        fields[name] = _time_ms(data.get(name))
        if fields[name] is None:
            errors[name] = ['Expected a time.']
    if start and end:
        if start > end or (fields['kind'] == 'bookmark' and start != end):
            errors['end'] = ['It ends before it starts.' if start > end else 'A bookmark has no length.']
        fields.update(start_sentence=start[0], start_offset=start[1], end_sentence=end[0], end_offset=end[1])
    if errors:
        raise validation_error(errors)
    return fields


def _save_newest(rows, fields, time_field, created_with):
    """Store `fields` in the only row of `rows`, or a new one, unless what is
    there is newer. Returns the row. Lock its Ebook first."""
    row = rows.first()
    if row is None:
        return rows.model.objects.create(**created_with, **fields)
    if fields[time_field] >= getattr(row, time_field):
        for name, value in fields.items():
            setattr(row, name, value)
        row.save()
    return row


def _locked_ebook(request, ebook_id):
    """The book, until the end of the transaction: notes are saved one at a
    time, and not in a book that is being replaced (_set_book)."""
    if not connection.features.has_select_for_update:
        # SQLite: two that read first and then both want to write fail. A write
        # that changes nothing makes the second wait instead.
        Ebook.objects.filter(pk=ebook_id).update(file_size=models.F('file_size'))
    return _ebook_by_id(request, ebook_id, Ebook.objects.select_for_update())


@api_view('GET')
def ebook_notes(request, ebook_id):
    """What the user marked in a book, in its order, and where they are in it."""
    ebook = _ebook_by_id(request, ebook_id)
    annotations = EbookAnnotation.objects.filter(user=request.user, ebook=ebook).order_by(
        'start_sentence', 'start_offset', 'end_sentence', 'end_offset', 'created_at_ms', 'id',
    )
    return JsonResponse({
        'annotations': [annotation_dto(a) for a in annotations],
        'reading': reading_dto(EbookReading.objects.filter(user=request.user, ebook=ebook).first()),
    })


@api_view('PUT', 'DELETE')
def ebook_annotation(request, ebook_id, annotation_id):
    """Add, change or remove one. The answer to a change is what is stored,
    which is another device's when that is newer."""
    if request.method == 'DELETE':
        with transaction.atomic():
            ebook = _locked_ebook(request, ebook_id)
            EbookAnnotation.objects.filter(user=request.user, ebook=ebook, uuid=annotation_id).delete()
        return JsonResponse({'status': 'success'})

    fields = _annotation_fields(request.data)
    with transaction.atomic():
        ebook = _locked_ebook(request, ebook_id)
        mine = EbookAnnotation.objects.filter(user=request.user, ebook=ebook)
        same = mine.filter(uuid=annotation_id)
        if not same.exists() and mine.count() >= MAX_ANNOTATIONS:
            raise ApiError(400, f'A book can have at most {MAX_ANNOTATIONS} highlights, notes and bookmarks.')
        annotation = _save_newest(same, fields, 'updated_at_ms', {'user': request.user, 'ebook': ebook, 'uuid': annotation_id})
    return JsonResponse({'annotation': annotation_dto(annotation)})


@api_view('PUT')
def ebook_reading(request, ebook_id):
    """Where the user is in the book now. The answer is what is stored."""
    data = request.data
    fields = {
        'document': _count(data.get('document')),
        'sentence': _count(data.get('sentence')),
        'following': data.get('following'),
        'recorded_at_ms': _time_ms(data.get('recorded_at_ms')),
    }
    errors = {name: ['Enter a whole number.'] for name, value in fields.items() if value is None}
    if not isinstance(fields['following'], bool):
        errors['following'] = ['Expected true or false.']
    if errors:
        raise validation_error(errors)
    with transaction.atomic():
        ebook = _locked_ebook(request, ebook_id)
        mine = EbookReading.objects.filter(user=request.user, ebook=ebook)
        reading = _save_newest(mine, fields, 'recorded_at_ms', {'user': request.user, 'ebook': ebook})
    return JsonResponse({'reading': reading_dto(reading)})


# --- Playback and cross-device sync ---

def _current_state(user):
    return (
        UserPlaybackState.objects.select_related('track__transcript', 'playlist').defer('track__transcript__content')
        .filter(user=user).first()
    )


def _playback_response(user, **extra):
    return JsonResponse({
        **extra,
        'state': playback_state_dto(_current_state(user), user),
        'server_time_ms': _now_ms(),
    })


def _recorded_at(raw, now):
    """Client capture time (epoch ms) as a datetime; now when missing or
    invalid. A device with a fast clock must not lock out future updates, so
    times in the future are clamped to now."""
    if raw is None:
        return now
    try:
        ms = float(raw)
        if not math.isfinite(ms):
            return now
        recorded = datetime.fromtimestamp(ms / 1000.0, tz=dt_timezone.utc)
    except (TypeError, ValueError, OverflowError, OSError):
        return now
    return min(recorded, now)


def _another_device_is_playing(state, device_id, now):
    """True when the stored state belongs to a different device that said it
    was playing within ACTIVE_DEVICE_WINDOW. Rows or requests without a device
    id (legacy clients) never count."""
    return bool(
        state.is_playing
        and state.device_id
        and device_id
        and state.device_id != device_id
        and now - state.recorded_at < ACTIVE_DEVICE_WINDOW
    )


def _update_playback(request, legacy=False):
    """Record a playback report. `legacy` (the CSRF-exempt pre-React URL)
    ignores is_playing and the device fields: the old player never sent
    them, so a request carrying them there can only be forged, and without
    them it can never make another device hand off."""
    user = request.user
    data = request.data
    track_id = _int(data.get('track_id'))
    position = _position(data.get('position'))
    if track_id is None or position is None:
        raise ApiError(400, 'Missing or invalid track_id or position.')
    playlist_id = _optional_id(data, 'playlist_id')
    shuffle = _bool(data.get('shuffle', False))
    if legacy:
        is_playing, device_id, device_name = False, '', ''
    else:
        is_playing = _bool(data.get('is_playing', False))
        device_id = str(data.get('device_id') or '')[:64]
        device_name = str(data.get('device_name') or '')[:100]
    # Heartbeats send the recorded_at (epoch ms) of the stored state they
    # last read, so a takeover by another device after that read is not
    # overwritten (see the rule below). User-initiated reports omit it.
    seen_ms = None if legacy else _int(data.get('seen_recorded_at_ms'))
    # When replaying queued per-podcast progress, only touch PodcastProgress
    # (and last-played), not the user's single "current track" state.
    podcast_only = _bool(data.get('podcast_only'))
    # "Mark as played/unplayed": changes the saved position without counting
    # as listening, so last-played (and what "Resume" picks) is left alone.
    mark_only = podcast_only and _bool(data.get('mark_only'))
    now = timezone.now()
    # Optional client-side capture time. Sent by devices syncing progress
    # recorded while offline; conflicts resolve newest-wins so a stale replay
    # never overwrites fresher state written by another device.
    recorded_dt = _recorded_at(data.get('recorded_at'), now)

    # Owners, and accessors of a playlist containing the track, may report.
    track = get_object_or_404(Track.objects.accessible_by(user), pk=track_id)
    playlist = None
    if playlist_id is not None:
        # Deleted or no longer shared while it was playing: the track still
        # plays, so its progress is saved without the playlist.
        playlist = Playlist.objects.accessible_by(user).filter(pk=playlist_id).first()

    with transaction.atomic():
        applied_state = False
        if not podcast_only:
            # Row lock so two devices reporting at once resolve in order.
            existing = UserPlaybackState.objects.select_for_update().filter(user=user).first()
            newer = existing is None or recorded_dt >= existing.recorded_at
            # A paused or idle device can't clobber the device that is
            # playing; a device that starts playing always takes over.
            blocked = existing is not None and (
                (not is_playing and _another_device_is_playing(existing, device_id, now))
                # A heartbeat that hasn't seen another device's newer report
                # loses to it: that device took over after the heartbeat's
                # read, and the heartbeat's device will hand over on reply.
                or (
                    seen_ms is not None
                    and existing.device_id
                    and existing.device_id != device_id
                    and existing.recorded_at_ms > seen_ms
                )
            )
            if newer and not blocked:
                UserPlaybackState.objects.update_or_create(
                    user=user,
                    defaults={
                        'track': track,
                        'last_played_position': position,
                        'playlist': playlist,
                        'shuffle': shuffle,
                        'recorded_at': recorded_dt,
                        'is_playing': is_playing,
                        'device_id': device_id,
                        'device_name': device_name,
                    },
                )
                applied_state = True

        # Last-played timestamp only ever moves forward.
        if not mark_only:
            last_played, created = UserTrackLastPlayed.objects.get_or_create(
                user=user, track=track, defaults={'last_played': recorded_dt},
            )
            if not created and recorded_dt > last_played.last_played:
                last_played.last_played = recorded_dt
                last_played.save(update_fields=['last_played'])

        applied_podcast = False
        if track.is_resumable:
            progress = PodcastProgress.objects.select_for_update().filter(user=user, track=track).first()
            if progress is None or recorded_dt >= progress.recorded_at:
                PodcastProgress.objects.update_or_create(
                    user=user, track=track, defaults={'position': position, 'recorded_at': recorded_dt},
                )
                applied_podcast = True

    return _playback_response(user, status='success', applied_state=applied_state, applied_podcast=applied_podcast)


@api_view('GET')
def device_commands(request):
    """A player says that it is there and asks what it was told to do."""
    query = request.GET
    device_id = query.get('device_id', '')[:64]
    client = query.get('client', '')[:64]
    if not device_id or not client:
        raise ApiError(400, 'Missing device_id or client.')
    commands, waited = devices.await_commands(
        request.user, device_id, client, query.get('name', '')[:100], _bool(query.get('playing')),
        max(0, _int(query.get('after')) or 0), query.get('hold') != '0',
        query['known'].split(',') if 'known' in query else None,
    )
    return JsonResponse({
        'commands': [devices.command_dto(c, request.user) for c in commands],
        'devices': devices.online(request.user),
        'waited_ms': waited,
    })


@api_view('POST')
def device_leave(request, device_id):
    """A player is closing."""
    devices.leave(request.user, device_id, str(request.data.get('client') or '')[:64])
    return JsonResponse({'status': 'success'})


@api_view('POST')
def device_command(request, device_id):
    """One of the user's players tells another what to do."""
    data = request.data
    action, value, extra = data.get('action'), None, {}
    if not isinstance(action, str) or action not in devices.COMMANDS:
        raise validation_error({'action': ['Unknown action.']})
    limits = devices.COMMANDS[action]
    if limits:
        value = _float(data.get('value'))
        if value is None:
            raise validation_error({'value': ['Expected a number.']})
        value = min(max(value, limits[0]), limits[1])
    if action in ('load', 'enqueue'):
        track_id = _optional_id(data, 'track_id')
        if track_id is None:
            raise validation_error({'track_id': ['Expected a track.']})
        get_object_or_404(Track.objects.accessible_by(request.user), pk=track_id)
        up_next = data.get('up_next_ids')
        up_next = [_int(i) for i in up_next[:devices.UP_NEXT_KEPT]] if isinstance(up_next, list) else []
        extra = {
            'track_id': track_id,
            'playlist_id': _optional_id(data, 'playlist_id'),
            'shuffle': _bool(data.get('shuffle')),
            'play': _bool(data.get('play')),
            'up_next_ids': [i for i in up_next if i is not None],
        }
    if not devices.send(request.user, device_id, action, value, extra):
        raise ApiError(404, "That device isn't there any more.")
    return JsonResponse({'status': 'success'})


@api_view('GET', 'POST')
def playback(request):
    if request.method == 'POST':
        devices.heard(request.user, str(request.data.get('device_id') or '')[:64])
        return _update_playback(request)
    return _playback_response(request.user)


# Legacy URL used by the pre-React player. It was csrf_exempt, and pages and
# scripts cached by the old service worker keep calling it until the new
# worker takes over, possibly without a valid token (for instance after the
# CSRF cookie rotated on re-login), so it stays exempt during the rollout.
# It only records playback progress for tracks the session user can reach.
# The new frontend uses /api/playback/, which requires the CSRF token.
#
# What stands in for the CSRF check: the body must be application/json (the
# old player always sent that). A cross-origin page can only send JSON after
# a CORS preflight, which this server never grants, whereas a plain HTML form
# or a no-cors fetch (form-encoded or text/plain) needs none. Device fields
# and is_playing are ignored here (see _update_playback). Remove this alias
# once the old service worker is no longer in use.
@csrf_exempt
@api_view('POST')
def legacy_update_playback_state(request):
    if request.content_type != 'application/json':
        return error_response(415, 'Expected an application/json body.')
    return _update_playback(request, legacy=True)


# --- Bookmarks ---

@api_view('GET', 'POST')
def bookmarks(request):
    user = request.user
    if request.method == 'GET':
        queryset = list(
            Bookmark.objects.filter(user=user).select_related('track', 'playlist').order_by('name', 'id')
        )
        # One query each for which tracks/playlists the user can still reach.
        track_ids = accessible_track_ids(user, [b.track_id for b in queryset])
        playlist_ids = accessible_playlist_ids(user, [b.playlist_id for b in queryset])
        return JsonResponse([bookmark_dto(b, user, track_ids, playlist_ids) for b in queryset], safe=False)

    data = request.data
    form = BookmarkForm(data={'name': data.get('name', '')})
    if not form.is_valid():
        raise validation_error(form_errors(form))
    bookmark = form.save(commit=False)
    bookmark.user = user

    track_id = _optional_id(data, 'track_id')
    if track_id is not None:
        # Explicit state from the client (what this device is playing now).
        position = _position(data.get('position', 0))
        if position is None:
            raise validation_error({'position': ['Enter a number.']})
        playlist_id = _optional_id(data, 'playlist_id')
        bookmark.track = get_object_or_404(Track.objects.accessible_by(user), pk=track_id)
        bookmark.position = position
        # None too once it is deleted or no longer shared (as in _update_playback).
        bookmark.playlist = Playlist.objects.accessible_by(user).filter(pk=playlist_id).first()
        bookmark.shuffle = _bool(data.get('shuffle', False))
    else:
        state = UserPlaybackState.objects.select_related('track', 'playlist').filter(user=user).first()
        # The stored state may name a track or playlist the user has since
        # lost access to (removed as an accessor).
        if state is None or state.track_id not in accessible_track_ids(user, [state.track_id]):
            raise ApiError(400, 'No current playback state to bookmark.')
        bookmark.track = state.track
        bookmark.position = state.last_played_position
        bookmark.playlist = (
            state.playlist if state.playlist_id in accessible_playlist_ids(user, [state.playlist_id]) else None
        )
        bookmark.shuffle = state.shuffle

    bookmark.save()
    return JsonResponse({'bookmark': bookmark_dto(bookmark, user)}, status=201)


@api_view('GET')
def grouped_bookmarks(request):
    """Those of the audio and those made in books, together (player/bookmarks.py)."""
    return JsonResponse(all_bookmarks.grouped(request.user))


@api_view('DELETE')
def bookmark_detail(request, bookmark_id):
    bookmark = get_object_or_404(Bookmark, pk=bookmark_id, user=request.user)
    bookmark.delete()
    return JsonResponse({'status': 'success', 'message': 'Bookmark deleted.'})


@api_view('POST')
def play_bookmark(request, bookmark_id):
    """Make the bookmark the current playback state, on the caller's device.

    It is recorded as not playing (yet). The caller autoplays it, and its
    player reports is_playing itself once audio actually starts. Recording
    is_playing here, before the client has played anything, would make the
    device that is really playing hand off even when the caller's play()
    is then refused (autoplay policy), leaving nothing playing anywhere."""
    user = request.user
    bookmark = get_object_or_404(Bookmark.objects.select_related('track', 'playlist'), pk=bookmark_id, user=user)
    # The bookmark may name a track the user can no longer reach (removed as
    # an accessor of its playlist): treat it like a deleted track.
    if not bookmark.track or bookmark.track_id not in accessible_track_ids(user, [bookmark.track_id]):
        raise ApiError(404, 'Bookmark has no associated track.')
    playlist = (
        bookmark.playlist if bookmark.playlist_id in accessible_playlist_ids(user, [bookmark.playlist_id]) else None
    )

    UserPlaybackState.objects.update_or_create(
        user=user,
        defaults={
            'track': bookmark.track,
            'last_played_position': bookmark.position,
            'playlist': playlist,
            'shuffle': bookmark.shuffle,
            'recorded_at': timezone.now(),
            'is_playing': False,
            'device_id': str(request.data.get('device_id') or '')[:64],
            'device_name': str(request.data.get('device_name') or '')[:100],
        },
    )
    return JsonResponse({'state': playback_state_dto(_current_state(user), user)})
