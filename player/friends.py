"""Friends: who asked whom, what friends are listening to, and what ends with a
friendship. Users share playlists only with friends; the admin can give anyone
access to one (Playlist.accessors).
"""
from datetime import timedelta

from django.contrib.auth.models import User
from django.db import IntegrityError, transaction
from django.db.models import Count, Q, Value
from django.db.models.functions import Coalesce
from django.utils import timezone

from .models import (
    Friendship, Playlist, PlaylistItem, PodcastProgress, UserPlaybackState, UserTrackLastPlayed,
)
from .progress import place_in_book
from .serializers import accessible_playlist_ids, file_url, finite, iso, person_dto

# A player reports every 5 seconds while it plays. One that hasn't for this
# long was closed, or lost its connection.
LISTENING_WINDOW = timedelta(seconds=60)
# Requests a user can have waiting for an answer.
MAX_REQUESTS = 50


class CannotAsk(Exception):
    """Why a friend request can't be sent, for the user."""


def friends_of(user):
    rows = Friendship.objects.of(user).filter(accepted_at__isnull=False)
    ids = {friend_id for pair in rows.values_list('from_user_id', 'to_user_id') for friend_id in pair} - {user.id}
    return list(User.objects.filter(pk__in=ids).select_related('userprofile').order_by('username'))


def overview(user):
    """(friends, requests to the user, requests by the user), as DTOs."""
    friends = friends_of(user)
    waiting = Friendship.objects.of(user).filter(accepted_at__isnull=True).select_related(
        'from_user__userprofile', 'to_user__userprofile',
    ).order_by('-created_at', '-id')

    def request_dto(row, person):
        return {'id': row.id, 'user': person_dto(person), 'created_at': iso(row.created_at)}

    def asked_dto(row):
        # Whoever was asked hasn't agreed to being seen by the user.
        dto = request_dto(row, row.to_user)
        dto['user']['avatar_url'] = None
        return dto

    activity = _activity(user, friends)
    return (
        [{**person_dto(friend), **activity[friend.id]} for friend in friends],
        [request_dto(row, row.from_user) for row in waiting if row.to_user_id == user.id],
        [asked_dto(row) for row in waiting if row.from_user_id == user.id],
    )


def _shares(friend, setting):
    # A profile the admin deleted says nothing: don't show what it may have hidden.
    return getattr(getattr(friend, 'userprofile', None), setting, False)


def _activity(user, friends):
    """{friend id: {status, listening}} as `user` may see it."""
    visible = [f.id for f in friends if _shares(f, 'share_listening')]
    playing = list(UserPlaybackState.objects.filter(
        user__in=visible, is_playing=True, track__isnull=False, recorded_at__gt=timezone.now() - LISTENING_WINDOW,
    ).select_related('track', 'playlist'))
    # A link only to what the user can open themselves.
    playlist_ids = {state.playlist_id for state in playing if state.playlist_id}
    openable = accessible_playlist_ids(user, playlist_ids)
    stats = PlaylistItem.objects.filter(playlist__in=playlist_ids).values('playlist_id').annotate(
        chapters=Count('id'), others=Count('id', filter=~Q(track__type='audiobook')),
        artists=Count(Coalesce('track__artist', Value('')), distinct=True),
    )
    # One author's chapters are a book, rather than someone's collection of them.
    books = {
        row['playlist_id'] for row in stats
        if not row['others'] and (row['playlist_id'] in openable or (row['chapters'] > 1 and row['artists'] == 1))
    }

    def listening_dto(state):
        track = state.track
        # "Chapter 5" says little without the book, whose name the playlist
        # has. The names of other playlists aren't told.
        book = state.playlist if track.type == 'audiobook' and state.playlist_id in books else None
        return {
            'name': track.name,
            'artist': track.artist,
            'type': track.type,
            'book': book.name if book else None,
            'image_url': file_url(book.image if book else None) or file_url(track.icon),
            'playlist_id': state.playlist_id if state.playlist_id in openable else None,
        }

    listening = {state.user_id: listening_dto(state) for state in playing}
    return {
        f.id: {
            'status': 'private' if f.id not in visible else 'listening' if f.id in listening else 'idle',
            'listening': listening.get(f.id),
        }
        for f in friends
    }


def places_in_book(user, playlist):
    """Where the friends of `user` who can open an audiobook are in it, as
    DTOs, furthest first. Empty for a playlist that isn't one."""
    book = [item.track for item in playlist.playlistitem_set.select_related('track').order_by('order', 'id')]
    if not book or any(track.type != 'audiobook' for track in book):
        return []
    having = {playlist.owner_id, *playlist.accessors.values_list('id', flat=True)}
    friends = [f for f in friends_of(user) if f.id in having]
    visible = [f.id for f in friends if _shares(f, 'share_progress')]
    index_of = {track.id: i for i, track in enumerate(book)}
    positions, played, latest = {}, {}, {}
    for user_id, track_id, position in PodcastProgress.objects.filter(
        user__in=visible, track__in=book,
    ).values_list('user_id', 'track_id', 'position'):
        positions.setdefault(user_id, {})[track_id] = finite(position)
    for user_id, track_id in UserTrackLastPlayed.objects.filter(
        user__in=visible, track__in=book,
    ).order_by('last_played', 'track_id').values_list('user_id', 'track_id'):
        played.setdefault(user_id, set()).add(track_id)
        latest[user_id] = index_of[track_id]
    duration = finite(sum(track.duration for track in book))

    def place_dto(friend):
        dto = {**person_dto(friend), 'status': 'private', 'chapter': None, 'chapter_count': len(book),
               'elapsed': 0, 'duration': duration}
        if friend.id not in visible:
            return dto
        if friend.id not in latest:
            return {**dto, 'status': 'not_started'}
        place = place_in_book(book, latest[friend.id], positions.get(friend.id, {}), played[friend.id])
        if place is None:
            return {**dto, 'status': 'finished', 'elapsed': duration}
        index, position = place
        return {**dto, 'status': 'started', 'chapter': index + 1,
                'elapsed': finite(sum(track.duration for track in book[:index]) + position)}

    order = ('finished', 'started', 'not_started', 'private')
    return sorted(map(place_dto, friends), key=lambda dto: (order.index(dto['status']), -dto['elapsed']))


def _find(username):
    """The user meant by a typed name: that one, or the only one who has it in
    other capitals."""
    username = User.normalize_username(username)
    try:
        username.encode()
    except UnicodeEncodeError:
        return None
    if '\0' in username:
        return None  # PostgreSQL refuses to look for it.
    active = User.objects.filter(is_active=True)
    exact = active.filter(username=username).first()
    if exact:
        return exact
    similar = list(active.filter(username__iexact=username)[:2])
    return similar[0] if len(similar) == 1 else None


def ask(user, username):
    """Ask the user with that name to be friends. Returns (them, whether they
    are friends now): they are when that user had asked, too."""
    other = _find(username)
    if other is None:
        raise CannotAsk(f'There is no user named "{username}".')
    if other == user:
        raise CannotAsk("That's you.")

    with transaction.atomic():
        row = _locked(user, other)
        if row is None:
            if Friendship.objects.filter(from_user=user, accepted_at__isnull=True).count() >= MAX_REQUESTS:
                raise CannotAsk(f'You can have at most {MAX_REQUESTS} requests waiting for an answer.')
            try:
                with transaction.atomic():
                    Friendship.objects.create(from_user=user, to_user=other)
                return other, False
            except IntegrityError:
                # They asked each other at the same moment.
                row = _locked(user, other)
        if row is None or (row.accepted_at is None and row.from_user_id == user.id):
            raise CannotAsk(f'You have already asked {other.username}.')
        if row.accepted_at is not None:
            raise CannotAsk(f'You and {other.username} are already friends.')
        _accept(row)
    return other, True


def _locked(user, other):
    return Friendship.objects.select_for_update().between(user, other).first()


def _accept(row):
    row.accepted_at = timezone.now()
    row.save(update_fields=['accepted_at'])


def accept(user, request_id):
    """False when there is no such request to the user."""
    with transaction.atomic():
        row = Friendship.objects.select_for_update().filter(
            pk=request_id, to_user=user, accepted_at__isnull=True,
        ).first()
        if row is None:
            return False
        _accept(row)
    return True


def drop_request(user, request_id):
    """Decline a request, or withdraw one's own. False when it isn't there."""
    # In one statement, so that one accepted meanwhile stays.
    return bool(Friendship.objects.of(user).filter(pk=request_id, accepted_at__isnull=True).delete()[0])


def end(user, friend_id):
    """End a friendship, and unshare the playlists the two shared with each
    other. False when they aren't friends."""
    with transaction.atomic():
        # The lock keeps share() from adding something after the others are gone.
        row = Friendship.objects.select_for_update().between(user, friend_id).filter(accepted_at__isnull=False).first()
        if row is None:
            return False
        row.delete()
        Playlist.accessors.through.objects.filter(
            Q(user=user, playlist__owner=friend_id) | Q(user=friend_id, playlist__owner=user),
        ).delete()
    return True


def share(user, friend_id, playlist):
    """Give a friend access to a playlist. False when they aren't one."""
    with transaction.atomic():
        row = Friendship.objects.select_for_update().between(user, friend_id).filter(accepted_at__isnull=False).first()
        if row is None:
            return False
        playlist.accessors.add(friend_id)
    return True
