"""Model -> dict helpers for the JSON API.

Shapes match the DTOs in docs/react-port.md (and frontend/src/api/types.ts).
URLs are root-relative. Functions that serialize many tracks take
pre-fetched lookup maps so a page of tracks costs a fixed number of queries.
"""
import math
from functools import reduce
from operator import or_

from django.core.exceptions import ObjectDoesNotExist
from django.db.models import Count, FloatField, Max, Min, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.urls import reverse

from .models import AVATAR_COLORS, Ebook, Playlist, PlaylistItem, PodcastProgress, Track, UserTrackLastPlayed

GB = 1024 * 1024 * 1024

# A podcast or audiobook track this close to its end counts as finished (the
# player also restarts it from the beginning). Matches NEAR_END_SECONDS in
# frontend/src/player/logic.ts.
FINISHED_MARGIN_SECONDS = 10


def is_finished(position, duration):
    return bool(duration and duration > 0 and position and duration - position <= FINISHED_MARGIN_SECONDS)


def iso(dt):
    return dt.isoformat() if dt else None


def finite(value, default=0):
    """A stored float as a JSON-safe number: NaN/Infinity (rows written before
    the API validated positions) become `default`. json.dumps would write
    them as bare NaN/Infinity, which the browser's JSON.parse rejects."""
    if value is None:
        return default
    return value if math.isfinite(value) else default


def accessible_track_ids(user, track_ids):
    """The subset of track_ids the user may still play (own, or in a playlist
    shared with them). Bookmarks and the playback state keep a track that
    was reachable when they were written; access can be revoked since."""
    ids = {i for i in track_ids if i is not None}
    if not ids:
        return set()
    return set(Track.objects.accessible_by(user).filter(pk__in=ids).values_list('pk', flat=True))


def accessible_playlist_ids(user, playlist_ids):
    """The subset of playlist_ids the user owns or is an accessor of."""
    ids = {i for i in playlist_ids if i is not None}
    if not ids:
        return set()
    return set(Playlist.objects.accessible_by(user).filter(pk__in=ids).values_list('pk', flat=True))


def file_url(field):
    return field.url if field else None


def avatar_url(user):
    try:
        return file_url(user.userprofile.avatar)
    except ObjectDoesNotExist:
        return None


def avatar_color(user):
    colors = list(AVATAR_COLORS.values())
    try:
        return AVATAR_COLORS.get(user.userprofile.avatar_color, colors[-1])
    except ObjectDoesNotExist:
        return colors[user.id % len(colors)]


def user_dto(user):
    """The signed-in user, for themselves: other people only get their picture
    and color."""
    try:
        profile = user.userprofile
    except ObjectDoesNotExist:
        profile = None
    return {
        'id': user.id,
        'username': user.username,
        'avatar_url': avatar_url(user),
        'avatar_color': avatar_color(user),
        'appearance': profile.appearance if profile else None,
        'background_url': file_url(profile.background) if profile else None,
        'share_listening': profile.share_listening if profile else True,
        'share_progress': profile.share_progress if profile else True,
        'home_sections': profile.home_sections if profile else None,
    }


def named_books(playlist_ids, openable=()):
    """Which of these playlists are audiobooks whose name may be told to
    someone who can only open the `openable` ones: one author's chapters are a
    book, rather than a person's own collection of them."""
    stats = PlaylistItem.objects.filter(playlist__in=playlist_ids).values('playlist_id').annotate(
        chapters=Count('id'), others=Count('id', filter=~Q(track__type='audiobook')),
        artists=Count(Coalesce('track__artist', Value('')), distinct=True),
    )
    return {
        row['playlist_id'] for row in stats
        if not row['others'] and (row['playlist_id'] in openable or (row['chapters'] > 1 and row['artists'] == 1))
    }


def person_dto(user):
    """What other people see of a user."""
    return {'id': user.id, 'username': user.username, 'avatar_url': avatar_url(user), 'avatar_color': avatar_color(user)}


def playlist_ref(playlist):
    return {'id': playlist.id, 'name': playlist.name} if playlist else None


def storage_usage(user, exclude_track_id=None):
    """Bytes used by a user's uploaded tracks and books."""
    tracks = Track.objects.filter(owner=user)
    if exclude_track_id is not None:
        tracks = tracks.exclude(pk=exclude_track_id)
    books = Ebook.objects.filter(playlist__owner=user)
    return sum(files.aggregate(total=Sum('file_size'))['total'] or 0 for files in (tracks, books))


def storage_limit(user):
    """A user's storage limit in bytes."""
    return int(user.userprofile.storage_limit_gb * GB)


def storage_info(user):
    usage = storage_usage(user)
    limit = storage_limit(user)
    return {
        'usage': usage,
        'limit': limit,
        'percentage': (usage / limit) * 100 if limit > 0 else 0,
    }


# --- Tracks ---

def _transcript_status(track):
    try:
        return track.transcript.status
    except ObjectDoesNotExist:
        return 'none'


def track_maps(user, track_ids):
    """Bulk-fetch this user's podcast progress and last-played times for the
    given tracks, as {track_id: value} maps for track_dto. Progress values
    are (position, recorded_at) pairs."""
    progress_map = {
        track_id: (position, recorded_at)
        for track_id, position, recorded_at in PodcastProgress.objects.filter(
            user=user, track_id__in=track_ids,
        ).values_list('track_id', 'position', 'recorded_at')
    }
    last_played_map = dict(
        UserTrackLastPlayed.objects.filter(user=user, track_id__in=track_ids).values_list('track_id', 'last_played')
    )
    return progress_map, last_played_map


def playlist_ids_map(user, track_ids):
    """{track_id: [ids of the user's own playlists containing it]}."""
    result = {}
    items = PlaylistItem.objects.filter(track_id__in=track_ids, playlist__owner=user).order_by('playlist_id')
    for track_id, playlist_id in items.values_list('track_id', 'playlist_id'):
        result.setdefault(track_id, []).append(playlist_id)
    return result


def track_dto(track, user, progress_map=None, last_played_map=None, playlist_ids_map=None):
    """Serialize one track for `user`. Without the maps, progress and
    last-played are looked up individually (fine for single-track responses;
    use serialize_tracks for lists). For the transcript status, fetch tracks
    with select_related('transcript')."""
    if progress_map is None or last_played_map is None:
        progress_map, last_played_map = track_maps(user, [track.id])
    is_owner = track.owner_id == user.id
    resumable = track.is_resumable
    position, position_recorded_at = progress_map.get(track.id, (0, None))
    data = {
        'id': track.id,
        'name': track.name,
        'artist': track.artist,
        'type': track.type,
        'duration': finite(track.duration),
        'file_size': track.file_size or 0,
        'icon_url': file_url(track.icon),
        'stream_url': reverse('stream_track', args=[track.id]),
        'download_url': reverse('download_track', args=[track.id]) if is_owner else None,
        # Resume positions are only kept for podcasts and audiobooks.
        'position': finite(position) if resumable else 0,
        # When that position was recorded (epoch ms on the server clock; 0
        # when there is none), so a client holding its own newer local
        # progress can resolve newest-wins against page data.
        'position_recorded_at_ms': (
            int(position_recorded_at.timestamp() * 1000) if resumable and position_recorded_at else 0
        ),
        'last_played': iso(last_played_map.get(track.id)),
        # Last upload or edit (the tracks list's "Last Modified" sort).
        'updated_at': iso(track.updated_at),
        'transcript_status': _transcript_status(track),
        'is_owner': is_owner,
    }
    if playlist_ids_map is not None:
        data['playlist_ids'] = playlist_ids_map.get(track.id, [])
    return data


def serialize_tracks(tracks, user, with_playlist_ids=False):
    """Serialize many tracks with a fixed number of queries."""
    tracks = list(tracks)
    ids = [t.id for t in tracks]
    progress_map, last_played_map = track_maps(user, ids)
    memberships = playlist_ids_map(user, ids) if with_playlist_ids else None
    return [track_dto(t, user, progress_map, last_played_map, memberships) for t in tracks]


def with_transcript_status(queryset):
    """Tracks with what track_dto needs of their transcripts, without the
    text (often 100 KB each)."""
    return queryset.select_related('transcript').defer('transcript__content')


def matches(search, *fields):
    """Every word of `search`, in any order, in one of `fields`."""
    query = Q()
    for word in search.split():
        query &= reduce(or_, (Q(**{f'{field}__icontains': word}) for field in fields))
    return query


def track_option_dto(track):
    return {'id': track.id, 'name': track.name, 'artist': track.artist}


# --- Transcripts ---

def transcript_dto(transcript):
    return {
        'track_id': transcript.track_id,
        'status': transcript.status,
        'error_message': transcript.error_message or None,
        'created_at': iso(transcript.created_at),
        'updated_at': iso(transcript.updated_at),
        'processing_started_at': iso(transcript.processing_started_at),
        'export_url': (
            reverse('export_transcript', args=[transcript.track_id])
            if transcript.status == 'completed' else None
        ),
    }


# --- Playlists ---

def _playlist_stats(prefix=''):
    """The aggregates over a playlist's items behind playlist_summary_dto.
    `prefix` is the lookup path to PlaylistItem ('' when aggregating items)."""
    # Tracks without an artist count too: one that has one doesn't name them all.
    artist = Coalesce(f'{prefix}track__artist', Value(''))
    return {
        'track_count': Count(f'{prefix}id'),
        'total_duration': Coalesce(Sum(f'{prefix}track__duration'), Value(0.0), output_field=FloatField()),
        'first_type': Min(f'{prefix}track__type'),
        'last_type': Max(f'{prefix}track__type'),
        'first_artist': Min(artist),
        'last_artist': Max(artist),
    }


def with_playlist_stats(queryset):
    """Annotate playlists with track_count, total_duration and what the
    summary's kind and artist are derived from, in one query.
    The queryset must not join other multi-valued relations (see
    PlaylistQuerySet.accessible_by), or the aggregates would be inflated."""
    return queryset.select_related('owner__userprofile').annotate(**_playlist_stats('playlistitem__'))


def playlist_summary_dto(playlist, user):
    if hasattr(playlist, 'track_count'):
        stats = {name: getattr(playlist, name) for name in _playlist_stats()}
    else:
        stats = playlist.playlistitem_set.aggregate(**_playlist_stats())
    dto = {
        'id': playlist.id,
        'name': playlist.name,
        'image_url': file_url(playlist.image),
        'is_owner': playlist.owner_id == user.id,
        'owner_username': playlist.owner.username,
        'owner_avatar_url': avatar_url(playlist.owner),
        'owner_avatar_color': avatar_color(playlist.owner),
        'track_count': stats['track_count'],
        'total_duration': finite(stats['total_duration']),
        # The type all its tracks share, 'mixed', or null when it is empty.
        'kind': stats['first_type'] if stats['first_type'] == stats['last_type'] else 'mixed',
        # The artist (author, show) its tracks share, or null.
        'artist': (stats['first_artist'] or None) if stats['first_artist'] == stats['last_artist'] else None,
        'updated_at': iso(playlist.updated_at),
    }
    # Only the paged playlist list annotates this (see api._paged_playlists).
    if hasattr(playlist, 'user_last_played'):
        dto['last_played'] = iso(playlist.user_last_played)
    return dto


def playlist_detail(playlist, user, search=None):
    """Summary plus the ordered items (filtered by name/artist when `search`
    is given) and every track id in order (never filtered)."""
    items = playlist.playlistitem_set.select_related('track', 'track__transcript').defer('track__transcript__content').order_by('order', 'id')
    track_ids = list(items.values_list('track_id', flat=True))
    if search:
        items = items.filter(matches(search, 'track__name', 'track__artist'))
    data = playlist_summary_dto(playlist, user)
    data['items'] = serialize_tracks([item.track for item in items], user, with_playlist_ids=True)
    data['track_ids'] = track_ids
    data['ebook_id'] = Ebook.objects.filter(playlist=playlist).values_list('id', flat=True).first()
    return data


# --- Books ---

def ebook_dto(ebook, statuses):
    """`statuses` as readalong.track_statuses returns them."""
    return {
        'id': ebook.id,
        'title': ebook.title,
        'author': ebook.author,
        'file_size': ebook.file_size,
        'tracks': [{'track_id': track_id, 'status': status} for track_id, status in statuses],
    }


def annotation_dto(annotation):
    return {
        'id': str(annotation.uuid),
        'kind': annotation.kind,
        'start': [annotation.start_sentence, annotation.start_offset],
        'end': [annotation.end_sentence, annotation.end_offset],
        'color': annotation.color,
        'note': annotation.note,
        'text': annotation.text,
        'created_at_ms': annotation.created_at_ms,
        'updated_at_ms': annotation.updated_at_ms,
    }


def reading_dto(reading):
    if reading is None:
        return None
    return {
        'document': reading.document,
        'sentence': reading.sentence,
        'following': reading.following,
        'recorded_at_ms': reading.recorded_at_ms,
    }


# --- Playback state and bookmarks ---

def playback_state_dto(state, user):
    """The stored state, minus a track or playlist the user can no longer
    reach (track: null makes clients ignore it)."""
    if state is None:
        return None
    track = state.track
    if track is not None and track.owner_id != user.id and not accessible_track_ids(user, [track.id]):
        track = None
    playlist = state.playlist
    if playlist is not None and playlist.owner_id != user.id and not accessible_playlist_ids(user, [playlist.id]):
        playlist = None
    return {
        'track': track_dto(track, user) if track else None,
        'position': finite(state.last_played_position),
        'playlist': playlist_ref(playlist),
        'shuffle': state.shuffle,
        'is_playing': state.is_playing,
        'device_id': state.device_id,
        'device_name': state.device_name,
        'recorded_at_ms': state.recorded_at_ms,
    }


def bookmark_dto(bookmark, user, track_ids=None, playlist_ids=None):
    """A bookmark for its user. A track or playlist the user can no longer
    reach shows as null, like a deleted one. track_ids / playlist_ids are the
    accessible ids (accessible_*_ids) when serializing many; without them
    this bookmark's are looked up."""
    if track_ids is None:
        track_ids = accessible_track_ids(user, [bookmark.track_id])
    if playlist_ids is None:
        playlist_ids = accessible_playlist_ids(user, [bookmark.playlist_id])
    track = bookmark.track if bookmark.track_id in track_ids else None
    playlist = bookmark.playlist if bookmark.playlist_id in playlist_ids else None
    return {
        'id': bookmark.id,
        'name': bookmark.name,
        'track': {'id': track.id, 'name': track.name} if track else None,
        'position': finite(bookmark.position),
        'playlist': playlist_ref(playlist),
        'shuffle': bookmark.shuffle,
    }
