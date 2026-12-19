"""Validation for multipart uploads to the JSON API (player/api.py).

The React frontend renders its own inputs, so these forms only validate and
save; they carry no widgets.
"""
import unicodedata

from django import forms
from django.core.files.uploadedfile import UploadedFile

from .media_types import is_audio_filename, unsupported_audio_message
from .models import Bookmark, Playlist, Track, Transcript


def validate_audio_upload(upload):
    """Reject uploads whose extension isn't a known audio type (see
    player/media_types.py)."""
    if not is_audio_filename(upload.name):
        raise forms.ValidationError(unsupported_audio_message(upload.name))


class TrackForm(forms.ModelForm):
    class Meta:
        model = Track
        fields = ['name', 'artist', 'type', 'file', 'icon']

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        # When editing an existing track the audio file and icon are optional:
        # leaving them out keeps the current ones.
        if self.instance and self.instance.pk:
            self.fields['file'].required = False
            self.fields['icon'].required = False

    def clean_name(self):
        # The name becomes the transcript export's filename (a header), so
        # line breaks and other control characters are not allowed.
        name = self.cleaned_data['name']
        if any(unicodedata.category(ch) == 'Cc' for ch in name):
            raise forms.ValidationError("Names can't contain line breaks or other control characters.")
        return name

    def clean_file(self):
        # Only a new upload is checked; an unchanged file (editing) is kept.
        upload = self.cleaned_data.get('file')
        if isinstance(upload, UploadedFile):
            validate_audio_upload(upload)
        return upload


class TrackUploadForm(TrackForm):
    """TrackForm plus an optional list of the user's own playlists to append
    the new track to, so it doesn't have to be added separately after
    uploading. Ids of playlists the user doesn't own fail validation."""
    playlists = forms.ModelMultipleChoiceField(queryset=Playlist.objects.none(), required=False)

    def __init__(self, *args, user=None, **kwargs):
        super().__init__(*args, **kwargs)
        if user is not None:
            self.fields['playlists'].queryset = Playlist.objects.filter(owner=user).order_by('name')


class PlaylistForm(forms.ModelForm):
    """Name and image. Track membership is ordered, so the API applies the
    submitted `tracks` ids itself (see api._parse_playlist_tracks)."""

    class Meta:
        model = Playlist
        fields = ['name', 'image']


class PlaylistUploadForm(forms.Form):
    name = forms.CharField(max_length=255)
    # Applied to every track; blank keeps each file's own tag (an .m4b's artist).
    artist = forms.CharField(max_length=255, required=False)
    image = forms.ImageField(required=False)
    default_track_type = forms.ChoiceField(choices=Track.TYPE_CHOICES, initial='song')
    default_track_icon = forms.ImageField(required=False)


class BookmarkForm(forms.ModelForm):
    class Meta:
        model = Bookmark
        fields = ['name']


class TranscriptUploadForm(forms.ModelForm):
    class Meta:
        model = Transcript
        fields = ['source_file']

    def __init__(self, *args, **kwargs):
        super().__init__(*args, **kwargs)
        self.fields['source_file'].required = True
