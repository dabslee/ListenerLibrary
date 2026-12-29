"""The players a user has open, and what one of them tells another to do.

Each asks for its commands again and again, which is also how the others know
that it is there. The server holds the question back until there is something."""
import threading
import time
from datetime import timedelta

from django.db import IntegrityError, transaction
from django.db.models import Q
from django.utils import timezone

from .models import DeviceCommand, Playlist, PlaybackDevice, Track
from .serializers import playlist_ref, track_dto, track_maps

# A device not heard from for this long is gone. One that closes says so; this is
# for one that can't (it lost its network or power). An open one asks again as
# soon as it is answered, so every NEWS_TIMEOUT seconds at most.
ONLINE_WINDOW = timedelta(seconds=8)
# Later than this, what was pressed would come as a surprise.
COMMAND_TIMEOUT = timedelta(seconds=10)
# What a command does, and the range of its value.
COMMANDS = {
    'play': None, 'pause': None, 'next': None, 'prev': None,
    'seek': (0, 10**7), 'skip': (-3600, 3600), 'rate': (0.5, 3),
    'shuffle': (0, 1), 'repeat': (0, 2),
    # Play this (value: the position).
    'load': (0, 10**7),
    # Put a track in the queue (value: 1 next, 0 last).
    'enqueue': (0, 1),
}
UP_NEXT_KEPT = 100
NEWS_TIMEOUT = 3
NEWS_STEP = 0.2
# A held question takes one of the server's threads, so only so many are.
_waiting = threading.BoundedSemaphore(6)


def _seen(user, device_id, client, name, playing):
    """Notes that the device is there. False for a tab that leaves the commands
    to another one of the same browser (which is the same device)."""
    now = timezone.now()
    mine = PlaybackDevice.objects.filter(user=user, device_id=device_id)
    fields = {'client': client, 'name': name, 'seen_at': now}
    free = Q(client=client) | Q(seen_at__lt=now - ONLINE_WINDOW)
    # The tab that plays is the one to talk to.
    if (mine if playing else mine.filter(free)).update(**fields):
        return True
    if mine.exists():
        return False
    try:
        with transaction.atomic():
            PlaybackDevice.objects.create(user=user, device_id=device_id, **fields)
    except IntegrityError:
        return False
    PlaybackDevice.objects.filter(user=user, seen_at__lt=now - timedelta(days=1)).delete()
    return True


def online(user):
    devices = PlaybackDevice.objects.filter(user=user, seen_at__gte=timezone.now() - ONLINE_WINDOW)
    return [{'device_id': d.device_id, 'name': d.name} for d in devices.order_by('name', 'device_id')]


def heard(user, device_id):
    """A playback report also shows that the device is there."""
    PlaybackDevice.objects.filter(user=user, device_id=device_id).update(seen_at=timezone.now())


def leave(user, device_id, client):
    """The tab that took the commands is closing."""
    PlaybackDevice.objects.filter(user=user, device_id=device_id, client=client).delete()


def await_commands(user, device_id, client, name, playing, after, hold, known=None):
    """What the device was told since the command `after`, as soon as there is
    something, and how long that took (ms). It doesn't wait either when the
    devices there are no longer the ones it knows of (their ids)."""
    started = time.monotonic()
    owns = _seen(user, device_id, client, name, playing)
    holds = hold and _waiting.acquire(blocking=False)
    waiting = DeviceCommand.objects.filter(user=user, device_id=device_id)
    # The device has done those.
    if owns and after:
        waiting.filter(pk__lte=after).delete()
    try:
        while True:
            commands = list(
                waiting.filter(pk__gt=after, created_at__gte=timezone.now() - COMMAND_TIMEOUT).order_by('pk')
            ) if owns else []
            changed = known is not None and {d['device_id'] for d in online(user)} != set(known)
            if commands or changed or not holds or time.monotonic() - started >= NEWS_TIMEOUT:
                break
            time.sleep(NEWS_STEP)
    finally:
        if holds:
            _waiting.release()
    return commands, round((time.monotonic() - started) * 1000)


def send(user, device_id, action, value, data):
    """False when the device isn't there."""
    now = timezone.now()
    if not PlaybackDevice.objects.filter(user=user, device_id=device_id, seen_at__gte=now - ONLINE_WINDOW).exists():
        return False
    DeviceCommand.objects.filter(user=user, created_at__lt=now - COMMAND_TIMEOUT).delete()
    DeviceCommand.objects.create(user=user, device_id=device_id, action=action, value=value, data=data, created_at=now)
    return True


def command_dto(command, user):
    """With the tracks it names, as far as the user can still reach them."""
    data = command.data
    dto = {'id': command.pk, 'action': command.action, 'value': command.value}
    if command.action not in ('load', 'enqueue'):
        return dto
    ids = [data['track_id'], *data.get('up_next_ids', [])]
    tracks = {t.pk: t for t in Track.objects.accessible_by(user).filter(pk__in=ids).select_related('transcript')}
    maps = track_maps(user, list(tracks))
    found = {pk: track_dto(track, user, *maps) for pk, track in tracks.items()}
    playlist = data.get('playlist_id')
    return {
        **dto,
        'track': found.get(data['track_id']),
        'playlist': playlist_ref(Playlist.objects.accessible_by(user).filter(pk=playlist).first() if playlist else None),
        'shuffle': data.get('shuffle', False),
        'play': data.get('play', False),
        'up_next': [found[i] for i in data.get('up_next_ids', []) if i in found],
    }
