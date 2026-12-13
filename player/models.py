from django.db import models
from django.contrib.auth.models import User
from django.utils import timezone
from django.db.models.signals import post_save
from django.dispatch import receiver
from django.conf import settings
from django.core.validators import MinValueValidator

class UserProfile(models.Model):
    user = models.OneToOneField(User, on_delete=models.CASCADE)
    storage_limit_gb = models.FloatField(default=settings.DEFAULT_USER_STORAGE_LIMIT_GB, validators=[MinValueValidator(0.0)])

    def __str__(self):
        return self.user.username

@receiver(post_save, sender=User)
def create_user_profile(sender, instance, created, **kwargs):
    if created:
        UserProfile.objects.create(user=instance)

@receiver(post_save, sender=User)
def save_user_profile(sender, instance, **kwargs):
    instance.userprofile.save()


class Track(models.Model):
    TYPE_CHOICES = (
        ('song', 'Song'),
        ('podcast', 'Podcast'),
    )
    name = models.CharField(max_length=255)
    artist = models.CharField(max_length=255, blank=True, null=True)
    type = models.CharField(max_length=10, choices=TYPE_CHOICES)
    file = models.FileField(upload_to='tracks/')
    icon = models.ImageField(upload_to='track_icons/', null=True, blank=True)
    owner = models.ForeignKey(User, on_delete=models.CASCADE)
    duration = models.FloatField(default=0)
    file_size = models.BigIntegerField(default=0)
    # Bumped whenever the track is saved (upload or edit).
    updated_at = models.DateTimeField(auto_now=True)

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

    @property
    def recorded_at_ms(self):
        return int(self.recorded_at.timestamp() * 1000) if self.recorded_at else 0

    def __str__(self):
        return f"{self.user.username}'s Playback State"


class PodcastProgress(models.Model):
    user = models.ForeignKey(User, on_delete=models.CASCADE)
    track = models.ForeignKey(Track, on_delete=models.CASCADE)
    position = models.FloatField()
    # See UserPlaybackState.recorded_at.
    recorded_at = models.DateTimeField(default=timezone.now)

    class Meta:
        unique_together = ('user', 'track')

    def __str__(self):
        return f"Progress for {self.user.username} on {self.track.name}"


class Playlist(models.Model):
    name = models.CharField(max_length=255)
    owner = models.ForeignKey(User, on_delete=models.CASCADE)
    accessors = models.ManyToManyField(
        User,
        blank=True,
        related_name='accessible_playlists',
        help_text='Users who can view and play (but not edit) this playlist.',
    )
    image = models.ImageField(upload_to='playlist_images/', null=True, blank=True)
    tracks = models.ManyToManyField(Track, through='PlaylistItem', related_name='playlists')
    # Bumped on save and by touch() when the track list changes.
    updated_at = models.DateTimeField(auto_now=True)

    def __str__(self):
        return self.name

    def touch(self):
        """Mark the playlist modified without re-saving every field."""
        self.updated_at = timezone.now()
        Playlist.objects.filter(pk=self.pk).update(updated_at=self.updated_at)

    def is_accessible_by(self, user):
        """The owner and any accessor may view/play the playlist."""
        return self.owner_id == user.id or self.accessors.filter(pk=user.id).exists()

import sys
class PlaylistItem(models.Model):
    playlist = models.ForeignKey(Playlist, on_delete=models.CASCADE)
    track = models.ForeignKey(Track, on_delete=models.CASCADE)
    order = models.PositiveIntegerField(default=2147483647)

    class Meta:
        ordering = ['order']
        unique_together = ('playlist', 'track')

    def __str__(self):
        return f"{self.track.name} in {self.playlist.name}"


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