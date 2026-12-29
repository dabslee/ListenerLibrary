import logging
import random

from django.db import models, transaction
from django.contrib.auth.models import User
from django.utils import timezone
from django.db.models.functions import Greatest, Least
from django.db.models.signals import post_delete, post_save
from django.dispatch import receiver
from django.conf import settings
from django.core.validators import MinValueValidator

from .storage import background_storage, deduped_storage


def default_storage_limit_gb():
    """The storage allowance of a new account, read from this server's
    settings when the profile is created. A callable, so the migration names
    this function instead of baking in one machine's value."""
    return settings.DEFAULT_USER_STORAGE_LIMIT_GB


# Behind the first letter of a user's name while they have no picture. White
# text can be read on all of them.
AVATAR_COLORS = {
    'red': '#c0392b',
    'orange': '#b4530a',
    'brown': '#7a5230',
    'olive': '#65700f',
    'green': '#2e7d32',
    'teal': '#0b7a6e',
    'blue': '#1a6fb0',
    'indigo': '#4153b8',
    'purple': '#7a3fb5',
    'pink': '#b83280',
    'plum': '#8e3a59',
    'slate': '#51677a',
}


def random_avatar_color():
    return random.choice(list(AVATAR_COLORS))


class UserProfile(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE)
    storage_limit_gb = models.FloatField(default=default_storage_limit_gb, validators=[MinValueValidator(0.0)])
    avatar = models.ImageField(upload_to='avatars/', storage=deduped_storage, null=True, blank=True)
    # How the app looks for this user; the keys are the frontend's
    # (src/lib/look.ts). Null until they first change something.
    appearance = models.JSONField(null=True, blank=True)
    background = models.ImageField(upload_to='backgrounds/', storage=background_storage, null=True, blank=True)
    # Whether friends see what this user is listening to, and where they are in
    # the audiobooks both can open. With a database default, so that code from
    # before these can still create profiles.
    share_listening = models.BooleanField(default=True, db_default=True)
    share_progress = models.BooleanField(default=True, db_default=True)
    # Which shelves the home page shows, in which order:
    # {"order": [...], "hidden": [...]} (frontend/src/lib/homeSections.ts).
    home_sections = models.JSONField(null=True, blank=True)
    avatar_color = models.CharField(
        max_length=10, choices=[(name, name.capitalize()) for name in AVATAR_COLORS],
        default=random_avatar_color, db_default='slate',
    )

    def __str__(self):
        return self.user.username

@receiver(post_save, sender=User)
def create_user_profile(sender, instance, created, **kwargs):
    if created:
        UserProfile.objects.create(user=instance)


class FriendshipQuerySet(models.QuerySet):
    def of(self, user):
        return self.filter(models.Q(from_user=user) | models.Q(to_user=user))

    def between(self, user, other):
        return self.filter(from_user__in=(user, other), to_user__in=(user, other))


class Friendship(models.Model):
    """Two users who are friends or, until the one who was asked accepts, a
    friend request (player/friends.py)."""
    from_user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='friendships_asked')
    to_user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='friendships_received')
    created_at = models.DateTimeField(default=timezone.now)
    accepted_at = models.DateTimeField(null=True, blank=True)

    objects = FriendshipQuerySet.as_manager()

    class Meta:
        constraints = [
            # One row for a pair, whoever asked.
            models.UniqueConstraint(Least('from_user', 'to_user'), Greatest('from_user', 'to_user'), name='friendship_pair'),
            models.CheckConstraint(condition=~models.Q(from_user=models.F('to_user')), name='friendship_not_self'),
        ]

    def __str__(self):
        return f"{self.from_user.username} {'and' if self.accepted_at else 'asked'} {self.to_user.username}"


class SharedSession(models.Model):
    """An open shared session, with what its host's player reported last
    (player/shared_sessions.py)."""
    # One at a time.
    host = models.OneToOneField(User, on_delete=models.CASCADE, related_name='shared_session')
    # The browser tab it runs in: a random id.
    client = models.CharField(max_length=64)
    started_at = models.DateTimeField(default=timezone.now)
    # Moved on by every report.
    expires_at = models.DateTimeField(db_index=True)
    track = models.ForeignKey('Track', on_delete=models.SET_NULL, null=True, related_name='+')
    # What follows by itself, so that everyone's player can go on by then.
    next_track = models.ForeignKey('Track', on_delete=models.SET_NULL, null=True, related_name='+')
    playlist = models.ForeignKey('Playlist', on_delete=models.SET_NULL, null=True, related_name='+')
    # What the host's player lists as next: the tracks they queued by hand, and
    # then the rest of the playlist in the order it plays.
    up_next_ids = models.JSONField(default=list)
    rest_ids = models.JSONField(default=list)
    position = models.FloatField(default=0)
    is_playing = models.BooleanField(default=False)
    playback_rate = models.FloatField(default=1)
    # When the player was at `position`.
    recorded_at = models.DateTimeField(default=timezone.now)

    def __str__(self):
        return f"{self.host.username}'s shared session"


class SharedSessionMember(models.Model):
    """A friend the host invited. They can join, leave and join again."""
    session = models.ForeignKey(SharedSession, on_delete=models.CASCADE, related_name='members')
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='+')
    invited_at = models.DateTimeField(default=timezone.now)
    # Whether they may use the host's player: pause it, move it and so on.
    can_control = models.BooleanField(default=False, db_default=False)
    is_in = models.BooleanField(default=False)
    # The last time they did; null when they never have.
    joined_at = models.DateTimeField(null=True, blank=True)
    # When their player last asked what plays.
    seen_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints = [models.UniqueConstraint(fields=['session', 'user'], name='shared_session_member')]

    def __str__(self):
        return f"{self.user.username} in {self.session}"


class SharedSessionCommand(models.Model):
    """What a guest who can_control pressed, until the host's player took it."""
    session = models.ForeignKey(SharedSession, on_delete=models.CASCADE, related_name='commands')
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='+')
    action = models.CharField(max_length=10)
    # Where to seek, how far to skip (seconds), or the speed.
    value = models.FloatField(null=True)
    # What played for the guest: a skip isn't meant for the track after it.
    track_id = models.BigIntegerField(null=True)
    created_at = models.DateTimeField(default=timezone.now)

    def __str__(self):
        return f"{self.action} by {self.user.username}"


class TrackQuerySet(models.QuerySet):
    def accessible_by(self, user):
        """Tracks a user may stream: their own, plus tracks in any playlist
        they have been granted access to. A subquery (rather than a join on
        playlists__accessors) keeps rows unique without .distinct()."""
        shared = PlaylistItem.objects.filter(playlist__accessors=user).values('track_id')
        return self.filter(models.Q(owner=user) | models.Q(pk__in=shared))


class Track(models.Model):
    TYPE_CHOICES = (
        ('song', 'Song'),
        ('podcast', 'Podcast'),
        ('audiobook', 'Audiobook'),
    )
    # Types that resume where the listener left off (PodcastProgress rows).
    RESUMABLE_TYPES = ('podcast', 'audiobook')
    name = models.CharField(max_length=255)
    artist = models.CharField(max_length=255, blank=True, null=True)
    type = models.CharField(max_length=10, choices=TYPE_CHOICES)
    file = models.FileField(upload_to='tracks/')
    icon = models.ImageField(upload_to='track_icons/', storage=deduped_storage, null=True, blank=True)
    owner = models.ForeignKey(User, on_delete=models.CASCADE)
    duration = models.FloatField(default=0)
    file_size = models.BigIntegerField(default=0)
    # Set when new audio is uploaded; run_transcode_worker converts the file
    # to the library's 48 kbps MP3 format and clears it (player/transcode.py).
    needs_transcode = models.BooleanField(default=False)
    # Bumped whenever the track is saved (upload or edit).
    updated_at = models.DateTimeField(auto_now=True)

    objects = TrackQuerySet.as_manager()

    @property
    def is_resumable(self):
        return self.type in self.RESUMABLE_TYPES

    def __str__(self):
        return self.name

class Transcript(models.Model):
    track = models.OneToOneField(Track, on_delete=models.CASCADE, related_name='transcript')
    content = models.TextField() # Stores the SRT content
    source_file = models.FileField(upload_to='transcripts/', null=True, blank=True)
    status_choices = (
        ('pending', 'Pending'),
        ('processing', 'Processing'),
        ('completed', 'Completed'),
        ('failed', 'Failed'),
    )
    status = models.CharField(max_length=20, choices=status_choices, default='pending')
    created_at = models.DateTimeField(default=timezone.now)
    updated_at = models.DateTimeField(auto_now=True)
    processing_started_at = models.DateTimeField(null=True, blank=True)
    error_message = models.TextField(blank=True, null=True)

    def give_up(self, message):
        """A transcription that won't finish: back to the transcript there was
        before it, or failed when there was none."""
        self.status = 'completed' if self.content else 'failed'
        self.error_message = None if self.content else message

    def __str__(self):
        return f"Transcript for {self.track.name}"


class UserPlaybackState(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE)
    track = models.ForeignKey(Track, on_delete=models.SET_NULL, null=True, blank=True)
    last_played_position = models.FloatField(default=0)
    shuffle = models.BooleanField(default=False)
    playlist = models.ForeignKey('Playlist', on_delete=models.SET_NULL, null=True, blank=True)
    # When this state was recorded on the listening device (not when the row
    # was written). Used to resolve conflicts when a device syncs progress it
    # captured while offline: the more recent state wins.
    recorded_at = models.DateTimeField(default=timezone.now)
    # The device that reported this state (random id kept in the browser's
    # localStorage, plus a user-editable label) and whether it was playing.
    # Lets other devices show "Playing on <device_name>" and stops a paused
    # device from clobbering the one that is playing (see player/api.py).
    device_id = models.CharField(max_length=64, blank=True, default='')
    device_name = models.CharField(max_length=100, blank=True, default='')
    is_playing = models.BooleanField(default=False)

    @property
    def recorded_at_ms(self):
        return int(self.recorded_at.timestamp() * 1000) if self.recorded_at else 0

    def __str__(self):
        return f"{self.user.username}'s Playback State"


class PlaybackDevice(models.Model):
    """A browser with the player open (see player/devices.py)."""
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='+')
    device_id = models.CharField(max_length=64)
    name = models.CharField(max_length=100, blank=True, default='')
    # The tab of that browser which takes its commands.
    client = models.CharField(max_length=64, blank=True, default='')
    seen_at = models.DateTimeField(default=timezone.now)

    class Meta:
        constraints = [models.UniqueConstraint(fields=['user', 'device_id'], name='unique_playback_device')]


class DeviceCommand(models.Model):
    """What one of a user's devices told another to do."""
    user = models.ForeignKey(User, on_delete=models.CASCADE, related_name='+')
    device_id = models.CharField(max_length=64)
    action = models.CharField(max_length=10)
    value = models.FloatField(null=True, blank=True)
    data = models.JSONField(default=dict, blank=True)
    created_at = models.DateTimeField(default=timezone.now)

    class Meta:
        indexes = [models.Index(fields=['user', 'device_id'])]


class PodcastProgress(models.Model):
    """Where a user is in a podcast episode or audiobook chapter. A finished
    one is stored at (or within seconds of) its full duration."""
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    track = models.ForeignKey(Track, on_delete=models.CASCADE)
    position = models.FloatField()
    # See UserPlaybackState.recorded_at.
    recorded_at = models.DateTimeField(default=timezone.now)

    class Meta:
        unique_together = ('user', 'track')

    def __str__(self):
        return f"Progress for {self.user.username} on {self.track.name}"


class PlaylistQuerySet(models.QuerySet):
    def accessible_by(self, user):
        """Playlists a user may view/play: ones they own or are an accessor of.
        Uses a subquery so annotations (track counts) aren't multiplied by an
        accessors join."""
        shared = Playlist.accessors.through.objects.filter(user=user).values('playlist_id')
        return self.filter(models.Q(owner=user) | models.Q(pk__in=shared))


class Playlist(models.Model):
    name = models.CharField(max_length=255)
    owner = models.ForeignKey(User, on_delete=models.CASCADE)
    accessors = models.ManyToManyField(
        User,
        blank=True,
        related_name='accessible_playlists',
        help_text='Users who can view and play (but not edit) this playlist.',
    )
    image = models.ImageField(upload_to='playlist_images/', storage=deduped_storage, null=True, blank=True)
    tracks = models.ManyToManyField(Track, through='PlaylistItem', related_name='playlists')
    # Who doesn't want to see where their friends are in it.
    friends_hidden_by = models.ManyToManyField(User, blank=True, editable=False, related_name='+')
    # Bumped on save and by touch() when the track list changes.
    updated_at = models.DateTimeField(auto_now=True)

    objects = PlaylistQuerySet.as_manager()

    def __str__(self):
        return self.name

    def touch(self):
        """Mark the playlist modified without re-saving every field."""
        self.updated_at = timezone.now()
        Playlist.objects.filter(pk=self.pk).update(updated_at=self.updated_at)


class PlaylistItem(models.Model):
    playlist = models.ForeignKey(Playlist, on_delete=models.CASCADE)
    track = models.ForeignKey(Track, on_delete=models.CASCADE)
    order = models.PositiveIntegerField(default=2147483647)

    class Meta:
        ordering = ['order']
        unique_together = ('playlist', 'track')

    def __str__(self):
        return f"{self.track.name} in {self.playlist.name}"


class Ebook(models.Model):
    """The book an audiobook playlist is a recording of, to read along in.
    Uploading another one replaces the row. What a row holds only changes when
    the file is read in a new way (readalong.current_content)."""
    playlist = models.OneToOneField(Playlist, on_delete=models.CASCADE, related_name='ebook')
    file = models.FileField(upload_to='ebooks/')
    file_size = models.BigIntegerField(default=0)
    title = models.CharField(max_length=255, blank=True)
    author = models.CharField(max_length=255, blank=True)
    # Its pictures and fonts, as player/epub.py lists them.
    files = models.JSONField(default=list)
    created_at = models.DateTimeField(default=timezone.now)

    def __str__(self):
        return f"{self.title or 'Untitled'} for {self.playlist.name}"


class EbookContent(models.Model):
    """The pages of a book, as player/epub.py reads them. Megabytes, so they
    are kept apart from what is loaded along with a playlist or its tracks."""
    ebook = models.OneToOneField(Ebook, on_delete=models.CASCADE, primary_key=True, related_name='content')
    data = models.JSONField()

    def __str__(self):
        return f"Content of {self.ebook}"


class EbookSync(models.Model):
    """When one track reads which sentences of the book (player/readalong.py)."""
    ebook = models.ForeignKey(Ebook, on_delete=models.CASCADE, related_name='syncs')
    track = models.ForeignKey(Track, on_delete=models.CASCADE)
    # [[sentence number, seconds into the track], ...]; [] when the track
    # isn't from this book.
    cues = models.JSONField()
    # The transcript it was made from: Transcript.updated_at at the time.
    transcript_updated_at = models.DateTimeField()

    class Meta:
        unique_together = ('ebook', 'track')

    def __str__(self):
        return f"{self.track.name} in {self.ebook}"


class EbookAnnotation(models.Model):
    """Something a reader marked in a book: only they see it. Its places are
    sentence numbers (player/epub.py) and characters into the sentence, so a
    book that is replaced takes its notes along (player/booknotes.py)."""
    KIND_CHOICES = (('highlight', 'Highlight'), ('bookmark', 'Bookmark'))
    COLOR_CHOICES = (('yellow', 'Yellow'), ('blue', 'Blue'), ('pink', 'Pink'), ('orange', 'Orange'))
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    ebook = models.ForeignKey(Ebook, on_delete=models.CASCADE, related_name='annotations')
    # Made by the app, so that saving it twice is harmless.
    uuid = models.UUIDField()
    kind = models.CharField(max_length=10, choices=KIND_CHOICES)
    start_sentence = models.PositiveIntegerField()
    start_offset = models.PositiveIntegerField()
    end_sentence = models.PositiveIntegerField()
    end_offset = models.PositiveIntegerField()
    color = models.CharField(max_length=10, choices=COLOR_CHOICES)
    note = models.TextField(blank=True)
    text = models.TextField(blank=True)
    # When the device says it was; the newest change counts.
    created_at_ms = models.BigIntegerField()
    updated_at_ms = models.BigIntegerField()

    class Meta:
        unique_together = ('user', 'ebook', 'uuid')

    def __str__(self):
        return f"{self.user.username}'s {self.kind} in {self.ebook}"


class EbookReading(models.Model):
    """Where a reader is in a book."""
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    ebook = models.ForeignKey(Ebook, on_delete=models.CASCADE, related_name='readings')
    # A document with only a picture has no sentences: `sentence` is the first after it.
    document = models.PositiveIntegerField()
    sentence = models.PositiveIntegerField()
    # The book was following the audio, so the audio says where they are.
    following = models.BooleanField(default=False)
    recorded_at_ms = models.BigIntegerField()

    class Meta:
        unique_together = ('user', 'ebook')

    def __str__(self):
        return f"{self.user.username} in {self.ebook}"


class UserTrackLastPlayed(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    track = models.ForeignKey(Track, on_delete=models.CASCADE)
    last_played = models.DateTimeField(default=timezone.now)

    class Meta:
        unique_together = ('user', 'track')

    def __str__(self):
        return f"{self.user.username} last played {self.track.name} at {self.last_played}"


class Bookmark(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    name = models.CharField(max_length=255)
    track = models.ForeignKey(Track, on_delete=models.SET_NULL, null=True, blank=True)
    position = models.FloatField(default=0)
    shuffle = models.BooleanField(default=False)
    playlist = models.ForeignKey('Playlist', on_delete=models.SET_NULL, null=True, blank=True)

    def __str__(self):
        return f"{self.user.username}'s bookmark: {self.name}"

# --- Stored files follow their rows ---
#
# Django never deletes an uploaded file on its own, so without this a deleted
# track, replaced audio or replaced transcript left its file on disk where
# the storage quota (which sums Track.file_size) no longer counted it.

def delete_file_if_unused(model, field_name, name):
    """Delete the stored file `name` of model.field_name once the current
    transaction commits (so a rollback never loses a file still in use),
    unless some row of that model still points at it."""
    if not name:
        return
    storage = model._meta.get_field(field_name).storage

    def delete():
        if model.objects.filter(**{field_name: name}).exists():
            return
        try:
            storage.delete(name)
        except Exception:
            logging.exception(f"Could not delete stored file {name}")

    transaction.on_commit(delete)


# Model -> its FileField/ImageField names.
FILE_FIELDS = {
    Track: ('file', 'icon'),
    Transcript: ('source_file',),
    Playlist: ('image',),
    Ebook: ('file',),
    UserProfile: ('avatar', 'background'),
}


def _delete_files_of(sender, instance, **kwargs):
    for field_name in FILE_FIELDS[sender]:
        field_file = getattr(instance, field_name)
        delete_file_if_unused(sender, field_name, field_file.name if field_file else '')


for _model in FILE_FIELDS:
    post_delete.connect(_delete_files_of, sender=_model, dispatch_uid=f'delete_files_{_model.__name__}')
