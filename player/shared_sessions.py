"""Shared sessions: friends who hear what the host hears, while the host has
the session open.

The host's player reports what it plays (one browser tab, `client`); whoever
joined asks for that, with a request that waits for the next report, and plays
the same file at the same place. While they do, they can stream the host's track, read along in its
transcript and book, and see what plays next, whatever is shared with them
otherwise.

The host can let a guest control the player, too. What they press is kept until
the host's player asks for it, with a request that waits as well; that player
does it, and its next report tells everyone.

A session is a row for as long as it is open. Nothing runs when one ends
without saying so: its time is up when the host's player hasn't reported for
timeout(), and such rows are deleted when the next session starts.
"""
import threading
import time
from datetime import timedelta
from hashlib import sha256

from django.contrib.auth.models import User
from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from .models import Friendship, Playlist, SharedSession, SharedSessionCommand, SharedSessionMember, Track
from .serializers import accessible_playlist_ids, accessible_track_ids, file_url, finite, named_books, person_dto, playlist_ref, track_dto

# A player reports every 5 seconds, but browsers run the timers of a hidden tab
# without sound only once a minute.
SESSION_TIMEOUT = timedelta(minutes=2)
# While it plays they run on time, so silence means that it was closed or lost.
PLAYING_TIMEOUT = timedelta(minutes=1)
# After the host's page said goodbye. A page that is only reloaded is back sooner.
RELOAD_GRACE = timedelta(seconds=15)
# Whoever joined asks every few seconds, or once a minute when hidden and silent.
LISTENER_TIMEOUT = timedelta(seconds=90)
# How exact `seen_at` is, so that not every question is a write.
SEEN_STEP = timedelta(seconds=10)
# How many of the tracks to come guests see, of each kind.
QUEUE_KEPT = 100
# How long a guest's request waits for something new, and how often it looks (seconds).
NEWS_TIMEOUT = 8
NEWS_STEP = 0.1
# Each that waits takes one of the server process's threads (8, see the
# Dockerfile), and everything else needs some, too. The others are answered at
# once, and ask again a little later (sessions/follower.ts).
_waiting = threading.BoundedSemaphore(4)
# What guests who can control may do, and the values some of it takes.
COMMANDS = {
    'play': None, 'pause': None, 'next': None, 'prev': None,
    'seek': (0, 10**7), 'skip': (-3600, 3600), 'rate': (0.5, 3),
}
# Later than this, what was pressed would come as a surprise: the host's player
# couldn't be reached.
COMMAND_TIMEOUT = timedelta(seconds=10)


class CannotJoin(Exception):
    """Why, for the user."""


def live_sessions():
    return SharedSession.objects.filter(expires_at__gt=timezone.now())


def _heard_by(user):
    """The open sessions the user is in as a guest."""
    return live_sessions().filter(members__user=user, members__is_in=True)


def hearable_tracks(user):
    """Tracks a user may stream: the ones they can open, and what plays (or is
    about to) in a session they are in."""
    sessions = _heard_by(user)
    return Track.objects.accessible_by(user) | Track.objects.filter(
        Q(pk__in=sessions.values('track_id')) | Q(pk__in=sessions.values('next_track_id')),
    )


def readable_playlists(user):
    """Playlists whose book a user may read, as above."""
    return Playlist.objects.accessible_by(user) | Playlist.objects.filter(pk__in=_heard_by(user).values('playlist_id'))


# --- The host ---

def hosted_by(user):
    return live_sessions().filter(host=user).first()


def start(host, client, state):
    """Open a session, in place of one the host still has open, and leave the
    one they are in."""
    now = timezone.now()
    for attempt in range(2):
        try:
            with transaction.atomic():
                _delete(SharedSession.objects.filter(Q(host=host) | Q(expires_at__lte=now)))
                session = SharedSession.objects.create(
                    host=host, client=client, expires_at=now + timeout(state), **state,
                )
            break
        except IntegrityError:
            # The host opened another at the same moment: the last one stays.
            if attempt:
                raise
    with transaction.atomic():
        _lock(host)
        _leave_all(host)
    return session


def _delete(sessions):
    """Deletes them, and says whether there were any. In a transaction."""
    # Locked before their members are deleted, as invite() does: an invitation
    # in between would keep the session.
    ids = [session.pk for session in sessions.select_for_update().order_by('pk')]
    SharedSession.objects.filter(pk__in=ids).delete()
    return bool(ids)


def timeout(state):
    return PLAYING_TIMEOUT if state['is_playing'] else SESSION_TIMEOUT


def report(session_id, host, client, state):
    """Record what the host plays. None when the session is over, or runs in
    another tab. `state` None: the page is closing."""
    now = timezone.now()
    with transaction.atomic():
        session = live_sessions().select_for_update().filter(pk=session_id, host=host, client=client).first()
        if session is None:
            return None
        if state is None:
            session.expires_at = min(session.expires_at, now + RELOAD_GRACE)
            session.is_playing = False
        else:
            session.expires_at = now + timeout(state)
            # Reports can overtake each other.
            if state['recorded_at'] >= session.recorded_at:
                for name, value in state.items():
                    setattr(session, name, value)
        session.save()
    return session


def end(session_id, host):
    with transaction.atomic():
        return _delete(SharedSession.objects.filter(pk=session_id, host=host))


def invite(session, friend_id, can_control=False):
    """Also asks someone again who has left. False when they aren't a friend."""
    with transaction.atomic():
        # The locks keep end_between() from missing this one, and the session
        # from ending meanwhile.
        friends = Friendship.objects.select_for_update().between(session.host_id, friend_id).filter(accepted_at__isnull=False)
        if friends.first() is None or SharedSession.objects.select_for_update().filter(pk=session.pk).first() is None:
            return False
        SharedSessionMember.objects.update_or_create(
            session=session, user_id=friend_id, defaults={'invited_at': timezone.now(), 'can_control': can_control},
        )
    return True


def allow_control(session, user_id, can_control):
    """False when they aren't invited."""
    with transaction.atomic():
        # Not between a guest's check and their command.
        SharedSession.objects.select_for_update().filter(pk=session.pk).first()
        if not can_control:
            SharedSessionCommand.objects.filter(session=session, user=user_id).delete()
        return bool(SharedSessionMember.objects.filter(session=session, user=user_id).update(can_control=can_control))


def await_commands(host, session_id, client, after):
    """What guests pressed since the command `after`, as soon as there is
    something, and how long that took (ms). None when the session is over, or
    runs in another tab."""
    started = time.monotonic()
    holds = _waiting.acquire(blocking=False)
    try:
        while True:
            if not live_sessions().filter(pk=session_id, host=host, client=client).exists():
                return None
            commands = list(
                SharedSessionCommand.objects.filter(
                    session=session_id, pk__gt=after, created_at__gte=timezone.now() - COMMAND_TIMEOUT,
                ).select_related('user').order_by('pk')
            )
            if commands or not holds or time.monotonic() - started >= NEWS_TIMEOUT:
                break
            time.sleep(NEWS_STEP)
    finally:
        if holds:
            _waiting.release()
    # The player has done those.
    if after:
        SharedSessionCommand.objects.filter(session=session_id, pk__lte=after).delete()
    return commands, round((time.monotonic() - started) * 1000)


def remove(session, user_id):
    SharedSessionCommand.objects.filter(session=session, user=user_id).delete()
    return bool(SharedSessionMember.objects.filter(session=session, user=user_id).delete()[0])


def end_between(user, friend_id):
    """Two who are no longer friends don't hear each other's sessions."""
    SharedSessionMember.objects.filter(
        Q(session__host=user, user=friend_id) | Q(session__host=friend_id, user=user),
    ).delete()


# --- The guests ---

def _member(user, session_id):
    return SharedSessionMember.objects.select_related(
        'user', 'session__host__userprofile', 'session__track__transcript', 'session__next_track__transcript', 'session__playlist',
    ).defer(
        # Only their status is told, and they can be long.
        'session__track__transcript__content', 'session__next_track__transcript__content',
    ).filter(user=user, session=session_id, session__in=live_sessions()).first()


def invited(user):
    """The sessions the user may join or is in, newest first."""
    return list(
        SharedSessionMember.objects.filter(user=user, session__in=live_sessions())
        .select_related('session__host__userprofile').order_by('-invited_at', '-id')
    )


def join(user, session_id):
    """None when the session is over, or the user isn't invited."""
    member = _member(user, session_id)
    if member is None:
        return None
    now = timezone.now()
    with transaction.atomic():
        _lock(user)
        if hosted_by(user):
            raise CannotJoin('End your own shared session first.')
        _leave_all(user, but=member)
        # Not save(): it would bring back one that was removed meanwhile.
        if not SharedSessionMember.objects.filter(pk=member.pk).update(is_in=True, joined_at=now, seen_at=now):
            return None
    member.is_in, member.joined_at, member.seen_at = True, now, now
    return member


def _lock(user):
    """One session at a time: whoever joins or starts two at once waits here."""
    User.objects.select_for_update(no_key=True).filter(pk=user.pk).first()


def _leave_all(user, but=None):
    SharedSessionMember.objects.filter(user=user, is_in=True).exclude(pk=but.pk if but else None).update(is_in=False)


def leave(user, session_id):
    return bool(SharedSessionMember.objects.filter(user=user, session=session_id, is_in=True).update(is_in=False))


def command(user, session_id, action, value, track_id):
    """A guest presses something. None when they aren't in the session, False
    when they may not."""
    with transaction.atomic():
        # One after the other, as the host's player asks for those after the last one it got.
        if live_sessions().select_for_update().filter(pk=session_id).first() is None:
            return None
        member = SharedSessionMember.objects.filter(session=session_id, user=user, is_in=True).first()
        if member is None or not member.can_control:
            return None if member is None else False
        now = timezone.now()
        SharedSessionCommand.objects.filter(session=session_id, created_at__lt=now - COMMAND_TIMEOUT).delete()
        SharedSessionCommand.objects.create(
            session_id=session_id, user=user, action=action, value=value, track_id=track_id, created_at=now,
        )
    return True


def _version(can_control, track_id, next_track_id, playlist_id, position, is_playing, playback_rate, recorded_at):
    """Another one with every report, and when the guest may do more or less."""
    heard = (can_control, track_id, next_track_id, playlist_id, position, is_playing, playback_rate, recorded_at.timestamp())
    return sha256(repr(heard).encode()).hexdigest()[:16]


_VERSION_FIELDS = ('track_id', 'next_track_id', 'playlist_id', 'position', 'is_playing', 'playback_rate', 'recorded_at')


def await_news(user, session_id, known):
    """Return when there is something else than the version the guest knows, when they are no longer in the session, or after a while.
    Returns how long that took, in ms."""
    if not _waiting.acquire(blocking=False):
        return 0
    try:
        started = time.monotonic()
        while time.monotonic() - started < NEWS_TIMEOUT:
            heard = SharedSessionMember.objects.filter(
                user=user, is_in=True, session=session_id, session__in=live_sessions(),
            ).values_list('can_control', *(f'session__{name}' for name in _VERSION_FIELDS)).first()
            if heard is None or _version(*heard) != known:
                break
            time.sleep(NEWS_STEP)
        return round((time.monotonic() - started) * 1000)
    finally:
        _waiting.release()


def listen(user, session_id):
    """What a guest asks every few seconds. None when they are no longer in it."""
    member = _member(user, session_id)
    if member is None or not member.is_in:
        return None
    now = timezone.now()
    if member.seen_at is None or now - member.seen_at >= SEEN_STEP:
        SharedSessionMember.objects.filter(pk=member.pk).update(seen_at=now)
        member.seen_at = now
    return member


# --- DTOs ---

def _status(member, now):
    if member.is_in and member.seen_at and now - member.seen_at < LISTENER_TIMEOUT:
        return 'listening'
    return 'left' if member.joined_at else 'invited'


def _members(session):
    return session.members.select_related('user__userprofile').order_by('user__username', 'id')


def host_dto(session):
    now = timezone.now()
    return {
        'id': session.id,
        'client': session.client,
        'members': [{**person_dto(m.user), 'status': _status(m, now), 'can_control': m.can_control} for m in _members(session)],
    }


def invitation_dto(member):
    return {
        'id': member.session_id,
        'host': person_dto(member.session.host),
        'is_in': member.is_in,
        # Set once they have been in it.
        'has_joined': member.joined_at is not None,
        # A new time when they are asked again.
        'invited_at_ms': _ms(member.invited_at),
    }


def command_dto(command):
    return {
        'id': command.pk, 'username': command.user.username,
        'action': command.action, 'value': command.value, 'track_id': command.track_id,
    }


def _ms(moment):
    return int(moment.timestamp() * 1000)


def _can_open_playlist(member):
    playlist_id = member.session.playlist_id
    return playlist_id is not None and playlist_id in accessible_playlist_ids(member.user, [playlist_id])


def _is_book_told(member, can_open):
    """Whether a guest may know the playlist as the book of the chapter that
    plays. Other playlists' names aren't told."""
    session = member.session
    if session.playlist_id is None or session.track is None or session.track.type != 'audiobook':
        return False
    return can_open or bool(named_books([session.playlist_id]))


def _queue_key(session, is_book_told):
    """Another one when the host's queue changes, or may be told differently.
    (Not when a track in it only gets another name.)"""
    queue = (session.track_id, session.playlist_id, session.up_next_ids, session.rest_ids, is_book_told)
    return sha256(repr(queue).encode()).hexdigest()[:16]


def queue_dto(member):
    """What the host's player lists as next, for a guest to look at."""
    session = member.session
    # What the host can't open any more doesn't play either.
    tracks = Track.objects.accessible_by(session.host).in_bulk({*session.up_next_ids, *session.rest_ids})
    chapters = None
    if _is_book_told(member, _can_open_playlist(member)):
        items = session.playlist.playlistitem_set.select_related('track').order_by('order', 'id')
        chapters = [item.track for item in items]
        # Songs among them make it no book: its order may be shuffled. Nor is
        # it the book of a chapter from elsewhere, queued by hand.
        if session.track_id not in {t.id for t in chapters} or any(t.type != 'audiobook' for t in chapters):
            chapters = None

    def listed(track):
        return {
            'id': track.id, 'name': track.name, 'artist': track.artist, 'type': track.type,
            'duration': finite(track.duration), 'icon_url': file_url(track.icon),
        }

    return {
        'track_id': session.track_id,
        'up_next': [listed(tracks[i]) for i in session.up_next_ids if i in tracks],
        'rest': [listed(tracks[i]) for i in session.rest_ids if i in tracks],
        # The whole book that plays, in order.
        'chapters': None if chapters is None else [listed(track) for track in chapters],
    }


def session_dto(member):
    """What plays, for a guest."""
    session, user = member.session, member.user
    now = timezone.now()
    tracks = {track.id: track for track in (session.track, session.next_track) if track}
    openable = accessible_track_ids(user, tracks)

    def heard(track):
        # Their own progress in it is of no use here.
        return {**track_dto(track, user, {}, {}), 'can_open': track.id in openable} if track else None

    playlist = session.playlist
    can_open = _can_open_playlist(member)
    is_book_told = _is_book_told(member, can_open)
    return {
        'id': session.id,
        'host': person_dto(session.host),
        'can_control': member.can_control,
        # Only who is there: whom else the host invited is theirs to tell.
        'listeners': [person_dto(m.user) for m in _members(session) if m.user_id != user.id and _status(m, now) == 'listening'],
        'track': heard(session.track),
        'next_track': heard(session.next_track),
        'playlist': playlist_ref(playlist) if can_open else None,
        # A chapter says little without its book.
        'book': playlist.name if is_book_told else None,
        # Tells when to ask for queue_dto() again.
        'queue_key': _queue_key(session, is_book_told),
        # What the guest's next request waits for another one of.
        'version': _version(member.can_control, *(getattr(session, name) for name in _VERSION_FIELDS)),
        'position': finite(session.position),
        'is_playing': session.is_playing,
        'playback_rate': finite(session.playback_rate, 1),
        'recorded_at_ms': _ms(session.recorded_at),
        'server_time_ms': _ms(now),
    }
