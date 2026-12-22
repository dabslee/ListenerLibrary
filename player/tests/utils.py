"""Shared helpers for the API tests."""
import io
import json
import shutil
import struct
import tempfile
import wave

from django.contrib.auth.models import User
from django.core.files.base import ContentFile
from django.test import TestCase, override_settings

from player.models import Track


def ms(dt):
    """A datetime as epoch milliseconds (the API's *_ms / recorded_at unit)."""
    return int(dt.timestamp() * 1000)


def wav_bytes(seconds=1.0, rate=8000):
    """A silent mono WAV file that mutagen can read a duration from."""
    buffer = io.BytesIO()
    with wave.open(buffer, 'wb') as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(rate)
        wav.writeframes(struct.pack('<h', 0) * int(seconds * rate))
    return buffer.getvalue()


def png_bytes(color=(0, 0, 0)):
    """A valid 1x1 PNG (ImageField runs it through Pillow); different colors
    give different bytes."""
    from PIL import Image
    buffer = io.BytesIO()
    Image.new('RGB', (1, 1), color).save(buffer, format='PNG')
    return buffer.getvalue()


class ApiTestCase(TestCase):
    """TestCase whose uploaded files go to a temporary MEDIA_ROOT, with JSON
    request helpers."""

    @classmethod
    def setUpClass(cls):
        cls._media_root = tempfile.mkdtemp(prefix='ll-test-media-')
        cls._media_override = override_settings(MEDIA_ROOT=cls._media_root)
        cls._media_override.enable()
        super().setUpClass()

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        cls._media_override.disable()
        shutil.rmtree(cls._media_root, ignore_errors=True)

    def make_user(self, username='listener', password='pw'):
        return User.objects.create_user(username, password=password)

    def make_track(self, owner, name='Track', type='song', content=b'audio', **fields):
        return Track.objects.create(
            name=name, owner=owner, type=type,
            file=ContentFile(content, name=f'{name}.mp3'), **fields,
        )

    def post_json(self, url, payload=None, client=None, **extra):
        return (client or self.client).post(
            url, data=json.dumps(payload or {}), content_type='application/json', **extra,
        )
