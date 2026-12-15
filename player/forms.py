"""Validation for multipart uploads to the JSON API (player/api.py).

The React frontend renders its own inputs, so these forms only validate and
save; they carry no widgets.
"""
from django import forms

from .models import Bookmark, Playlist, Track, Transcript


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


class PlaylistForm(forms.ModelForm):
    """Name and image. Track membership is ordered, so the API applies the
    submitted `tracks` ids itself (see api._parse_playlist_tracks)."""

    class Meta:
        model = Playlist
        fields = ['name', 'image']


class PlaylistUploadForm(forms.Form):
    name = forms.CharField(max_length=255)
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
