"""Delete stored files that no row points at.

Deleting or replacing a track, transcript or playlist deletes its files (see
delete_file_if_unused in player/models.py), but files left by older versions,
by uploads that failed part way or by images that were converted stay in
MEDIA_ROOT, uncounted by any storage quota. This finds every file in the
media folders that no Track, Transcript or Playlist uses and deletes it.

Files modified within --min-age-hours (default 24) are kept: an upload in
progress has saved its file before its row is committed.

    python manage.py prune_media --dry-run   # report only
    python manage.py prune_media
"""
import os
import time

from django.conf import settings
from django.core.management.base import BaseCommand

from player.models import FILE_FIELDS

from .compact_images import human


def referenced_names():
    names = set()
    for model, field_names in FILE_FIELDS.items():
        for field_name in field_names:
            names.update(n for n in model.objects.values_list(field_name, flat=True) if n)
    return names


def upload_dirs():
    """The media subfolders the file fields upload to."""
    dirs = set()
    for model, field_names in FILE_FIELDS.items():
        for field_name in field_names:
            upload_to = model._meta.get_field(field_name).upload_to
            dirs.add(str(upload_to).strip('/'))
    return sorted(dirs)


class Command(BaseCommand):
    help = 'Delete media files that no track, transcript or playlist uses.'

    def add_arguments(self, parser):
        parser.add_argument('--dry-run', action='store_true', help='List what would be deleted without deleting.')
        parser.add_argument('--min-age-hours', type=float, default=24, help='Keep files modified more recently than this.')

    def handle(self, *args, dry_run=False, min_age_hours=24, **options):
        root = str(settings.MEDIA_ROOT)
        cutoff = time.time() - min_age_hours * 3600
        referenced = referenced_names()
        total_count = total_size = 0
        for directory in upload_dirs():
            count = size = 0
            for dirpath, _, filenames in os.walk(os.path.join(root, directory)):
                for filename in sorted(filenames):
                    path = os.path.join(dirpath, filename)
                    name = os.path.relpath(path, root).replace(os.sep, '/')
                    if name in referenced or os.path.getmtime(path) > cutoff:
                        continue
                    file_size = os.path.getsize(path)
                    self.stdout.write(f'  {"would delete" if dry_run else "deleted"} {name} ({human(file_size)})')
                    if not dry_run:
                        os.remove(path)
                    count += 1
                    size += file_size
            self.stdout.write(f'{directory}: {count} unused files, {human(size)}.')
            total_count += count
            total_size += size
        verb = 'Would free' if dry_run else 'Freed'
        self.stdout.write(self.style.SUCCESS(f'{verb} {human(total_size)} ({total_count} files) in total.'))
