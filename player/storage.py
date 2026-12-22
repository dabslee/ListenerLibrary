"""Content-addressed storage for images (track icons, playlist covers).

A playlist upload gives every track the same default icon, and people reuse
the same cover art across tracks, so the same image used to be stored once
per track. Here a file is named after the SHA-256 of its bytes: saving bytes
that are already stored writes nothing and returns the existing name, so every
row with that image shares one file. delete_file_if_unused (player/models.py)
only deletes a file once no row points at it, so sharing is safe.
"""
import hashlib
import os
import posixpath

from django.core.files.base import File
from django.core.files.storage import FileSystemStorage


def content_name(directory, original_name, content):
    """The name `content` is stored under: <directory>/<sha256><ext>."""
    digest = hashlib.sha256()
    for chunk in content.chunks():
        digest.update(chunk)
    content.seek(0)
    ext = os.path.splitext(original_name or '')[1].lower()
    return posixpath.join(directory, digest.hexdigest() + ext)


class DedupedFileSystemStorage(FileSystemStorage):
    def save(self, name, content, max_length=None):
        if name is None:
            name = content.name
        if not hasattr(content, 'chunks'):
            content = File(content, name)
        target = content_name(posixpath.dirname(name.replace('\\', '/')), name, content)
        if self.exists(target):
            return target
        return super().save(target, content, max_length=max_length)


def deduped_storage():
    """Callable for FileField(storage=...), so migrations reference this
    function rather than serializing a storage instance."""
    return DedupedFileSystemStorage()
