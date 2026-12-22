"""Bring stored track icons, playlist covers and users' pictures in line with
player/storage.py: resized WebP, one shared file per distinct image.

Each image a row points at is saved again through the image storage, which
resizes, converts and names it by content. Rows are pointed at the new name
with QuerySet.update (so no track or playlist looks modified) and the old file
is deleted once nothing uses it. Images already stored that way keep their
name, so running this again changes nothing.

    python manage.py compact_images --dry-run   # report only
    python manage.py compact_images
"""
import posixpath

from django.core.management.base import BaseCommand
from django.db import transaction

from player.models import Playlist, Track, UserProfile, delete_file_if_unused
from player.storage import content_name, normalize_image

FIELDS = [(Track, 'icon'), (Playlist, 'image'), (UserProfile, 'avatar'), (UserProfile, 'background')]


def human(size):
    if size < 1024:
        return f'{size} B'
    for unit in ('KB', 'MB', 'GB'):
        size /= 1024
        if size < 1024 or unit == 'GB':
            return f'{size:.1f} {unit}'


class Command(BaseCommand):
    help = 'Resize, convert and deduplicate stored track icons, playlist covers and users\' pictures.'

    def add_arguments(self, parser):
        parser.add_argument('--dry-run', action='store_true', help='Report what would change without changing it.')

    def handle(self, *args, dry_run=False, **options):
        total_freed = 0
        for model, field_name in FIELDS:
            total_freed += self.compact(model, field_name, dry_run)
        verb = 'Would free' if dry_run else 'Freed'
        self.stdout.write(self.style.SUCCESS(f'{verb} {human(total_freed)} in total.'))

    def compact(self, model, field_name, dry_run):
        storage = model._meta.get_field(field_name).storage
        names = sorted(set(
            model.objects.exclude(**{f'{field_name}__isnull': True}).exclude(**{field_name: ''})
            .values_list(field_name, flat=True)
        ))
        before = after = 0
        missing = changed = 0
        targets = {}  # new name -> stored size, counted once per distinct image
        for name in names:
            if not storage.exists(name):
                missing += 1
                continue
            before += storage.size(name)
            with storage.open(name, 'rb') as handle:
                if dry_run:
                    new_name, content = normalize_image(name, handle, storage.max_size)
                    target = content_name(posixpath.dirname(name), new_name, content)
                    targets.setdefault(target, content.size)
                else:
                    target = storage.save(name, handle)
                    targets.setdefault(target, storage.size(target))
            if target == name:
                continue
            changed += 1
            if dry_run:
                continue
            with transaction.atomic():
                model.objects.filter(**{field_name: name}).update(**{field_name: target})
                delete_file_if_unused(model, field_name, name)
        after = sum(targets.values())
        freed = max(before - after, 0)
        self.stdout.write(
            f'{model.__name__}.{field_name}: {len(names)} files ({human(before)}), {missing} missing; '
            f'{changed} {"to convert or merge" if dry_run else "converted or merged"} '
            f'into {len(targets)} files ({human(after)}).'
        )
        return freed
