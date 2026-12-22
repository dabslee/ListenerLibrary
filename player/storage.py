"""Storage for images (track icons, playlist covers, users' pictures): resized
and content-addressed.

Every image is shrunk to fit MAX_IMAGE_SIZE and stored as WebP: icons are only
ever shown small (the lock screen asks for at most 512x512), and uploads were
often multi-megabyte photos. Page backgrounds (background_storage) fill the
screen, so they are kept larger. Converting also drops the metadata, such as
where a photo was taken.

A playlist upload gives every track the same default icon, and people reuse
the same cover art across tracks, so the same image used to be stored once
per track. Here a file is named after the SHA-256 of its stored bytes: saving
an image that is already stored writes nothing and returns the existing name,
so every row with that image shares one file. delete_file_if_unused
(player/models.py) only deletes a file once no row points at it, so sharing is
safe.
"""
import hashlib
import io
import logging
import os
import posixpath

from django.core.files.base import ContentFile, File
from django.core.files.storage import FileSystemStorage

MAX_IMAGE_SIZE = 512
MAX_BACKGROUND_SIZE = 1920
WEBP_QUALITY = 85


def normalize_image(name, content, max_size=MAX_IMAGE_SIZE):
    """(name, content) for the stored image: WebP fitting max_size.

    An image that already is a WebP that fits, without metadata, is kept byte
    for byte, so re-saving a stored image changes nothing. Content Pillow can't read is
    kept as it is (ImageField validates uploads before they get here)."""
    from PIL import Image, ImageOps

    try:
        content.seek(0)
        with Image.open(content) as image:
            has_metadata = image.info.get('exif') or image.info.get('xmp')
            if image.format == 'WEBP' and max(image.size) <= max_size and not has_metadata:
                content.seek(0)
                return name, content
            has_alpha = image.mode in ('RGBA', 'LA', 'PA') or 'transparency' in image.info
            if image.mode not in ('RGB', 'RGBA', 'L', 'CMYK') or 'transparency' in image.info:
                # Can't be scaled smoothly as it is.
                image = ImageOps.exif_transpose(image).convert('RGBA' if has_alpha else 'RGB')
            # Shrunk before anything else: a JPEG is then decoded at a reduced
            # size, where a whole 100-megapixel photo would take over 1 GB.
            image.thumbnail((max_size, max_size), Image.LANCZOS)
            image = ImageOps.exif_transpose(image).convert('RGBA' if has_alpha else 'RGB')
            buffer = io.BytesIO()
            image.save(buffer, format='WEBP', quality=WEBP_QUALITY, method=6)
    except Exception:
        logging.warning(f'Could not convert image {name}; storing it unchanged', exc_info=True)
        content.seek(0)
        return name, content
    return os.path.splitext(name)[0] + '.webp', ContentFile(buffer.getvalue())


def content_name(directory, original_name, content):
    """The name `content` is stored under: <directory>/<sha256><ext>."""
    digest = hashlib.sha256()
    content.seek(0)
    for chunk in content.chunks():
        digest.update(chunk)
    content.seek(0)
    ext = os.path.splitext(original_name or '')[1].lower()
    return posixpath.join(directory, digest.hexdigest() + ext)


class ImageStorage(FileSystemStorage):
    max_size = MAX_IMAGE_SIZE

    def save(self, name, content, max_length=None):
        if name is None:
            name = content.name
        if not hasattr(content, 'chunks'):
            content = File(content, name)
        name = name.replace('\\', '/')
        name, content = normalize_image(name, content, self.max_size)
        target = content_name(posixpath.dirname(name), name, content)
        if self.exists(target):
            return target
        return super().save(target, content, max_length=max_length)


def deduped_storage():
    """Callable for FileField(storage=...), so migrations reference this
    function rather than serializing a storage instance."""
    return ImageStorage()


class BackgroundStorage(ImageStorage):
    max_size = MAX_BACKGROUND_SIZE


def background_storage():
    return BackgroundStorage()
