"""Model -> dict helpers for the JSON API.

Shapes match the DTOs in docs/react-port.md (and frontend/src/api/types.ts).
URLs are root-relative. Functions that serialize many tracks take
pre-fetched lookup maps so a page of tracks costs a fixed number of queries.
"""
from django.core.exceptions import ObjectDoesNotExist
from django.db.models import Count, FloatField, Q, Sum, Value
from django.db.models.functions import Coalesce
from django.urls import reverse

from .models import PlaylistItem, PodcastProgress, Track, UserTrackLastPlayed

GB = 1024 * 1024 * 1024


def iso(dt):
    return dt.isoformat() if dt else None


def file_url(field):
    return field.url if field else None


def user_dto(user):
    return {'id': user.id, 'username': user.username}


def playlist_ref(playlist):
    return {'id': playlist.id, 'name': playlist.name} if playlist else None


def storage_usage(user, exclude_track_id=None):
    """Bytes used by a user's uploaded tracks."""
    tracks = Track.objects.filter(owner=user)
    if exclude_track_id is not None:
        tracks = tracks.exclude(pk=exclude_track_id)
    return tracks.aggregate(total=Sum('file_size'))['total'] or 0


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
    given tracks, as {track_id: value} maps for track_dto."""
    progress_map = dict(
        PodcastProgress.objects.filter(user=user, track_id__in=track_ids).values_list('track_id', 'position')
    )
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
    data = {
        'id': track.id,
        'name': track.name,
        'artist': track.artist,
        'type': track.type,
        'duration': track.duration or 0,
        'file_size': track.file_size or 0,
        'icon_url': file_url(track.icon),
        'stream_url': reverse('stream_track', args=[track.id]),
        'download_url': reverse('download_track', args=[track.id]) if is_owner else None,
        # Resume positions are only kept for podcasts.
        'position': progress_map.get(track.id, 0) if track.type == 'podcast' else 0,
        'last_played': iso(last_played_map.get(track.id)),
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

def with_playlist_stats(queryset):
    """Annotate playlists with track_count and total_duration in one query.
    The queryset must not join other multi-valued relations (see
    PlaylistQuerySet.accessible_by), or the aggregates would be inflated."""
    return queryset.select_related('owner').annotate(
        track_count=Count('playlistitem'),
        total_duration=Coalesce(Sum('playlistitem__track__duration'), Value(0.0), output_field=FloatField()),
    )


def playlist_summary_dto(playlist, user):
    track_count = getattr(playlist, 'track_count', None)
    total_duration = getattr(playlist, 'total_duration', None)
    if track_count is None or total_duration is None:
        stats = playlist.playlistitem_set.aggregate(count=Count('id'), total=Sum('track__duration'))
        track_count, total_duration = stats['count'], stats['total'] or 0
    return {
        'id': playlist.id,
        'name': playlist.name,
        'image_url': file_url(playlist.image),
        'is_owner': playlist.owner_id == user.id,
        'owner_username': playlist.owner.username,
        'track_count': track_count,
        'total_duration': total_duration,
        'updated_at': iso(playlist.updated_at),
    }


def playlist_detail(playlist, user, search=None):
    """Summary plus the ordered items (filtered by name/artist when `search`
    is given) and every track id in order (never filtered)."""
    items = playlist.playlistitem_set.select_related('track', 'track__transcript').order_by('order', 'id')
    track_ids = list(items.values_list('track_id', flat=True))
    if search:
        items = items.filter(Q(track__name__icontains=search) | Q(track__artist__icontains=search))
    data = playlist_summary_dto(playlist, user)
    data['items'] = serialize_tracks([item.track for item in items], user)
    data['track_ids'] = track_ids
    return data


# --- Playback state and bookmarks ---

def playback_state_dto(state, user):
    if state is None:
        return None
    return {
        'track': track_dto(state.track, user) if state.track else None,
        'position': state.last_played_position,
        'playlist': playlist_ref(state.playlist),
        'shuffle': state.shuffle,
        'is_playing': state.is_playing,
        'device_id': state.device_id,
        'device_name': state.device_name,
        'recorded_at_ms': state.recorded_at_ms,
    }


def bookmark_dto(bookmark):
    return {
        'id': bookmark.id,
        'name': bookmark.name,
        'track': {'id': bookmark.track.id, 'name': bookmark.track.name} if bookmark.track else None,
        'position': bookmark.position,
        'playlist': playlist_ref(bookmark.playlist),
        'shuffle': bookmark.shuffle,
    }
