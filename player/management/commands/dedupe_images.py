"""Merge byte-identical track icons and playlist covers into one shared file.

Images saved before player/storage.py made them content-addressed were stored
once per track (a playlist upload copied its default icon for every track).
For each set of identical files this stores one copy under its content name,
points every row at it and deletes the other copies. Rows are changed with
QuerySet.update, so no track or playlist looks modified.

    python manage.py dedupe_images --dry-run   # report only
    python manage.py dedupe_images
"""
import hashlib
import posixpath

from django.core.management.base import BaseCommand
from django.db import transaction

from player.models import Playlist, Track, delete_file_if_unused
from player.storage import content_name

FIELDS = [(Track, 'icon'), (Playlist, 'image')]


def sha256_of(storage, name):
    digest = hashlib.sha256()
    with storage.open(name, 'rb') as handle:
        for chunk in handle.chunks():
            digest.update(chunk)
    return digest.hexdigest()


def human(size):
    for unit in ('B', 'KB', 'MB', 'GB'):
        if size < 1024 or unit == 'GB':
            return f'{size:.1f} {unit}' if unit != 'B' else f'{size} B'
        size /= 1024


class Command(BaseCommand):
    help = 'Merge identical track icons and playlist covers into one shared file each.'

    def add_arguments(self, parser):
        parser.add_argument('--dry-run', action='store_true', help='Report what would change without changing it.')

    def handle(self, *args, dry_run=False, **options):
        total_freed = 0
        for model, field_name in FIELDS:
            total_freed += self.dedupe(model, field_name, dry_run)
        verb = 'Would free' if dry_run else 'Freed'
        self.stdout.write(self.style.SUCCESS(f'{verb} {human(total_freed)} in total.'))

    def dedupe(self, model, field_name, dry_run):
        storage = model._meta.get_field(field_name).storage
        label = f'{model.__name__}.{field_name}'
        names = sorted(set(
            model.objects.exclude(**{f'{field_name}__isnull': True}).exclude(**{field_name: ''})
            .values_list(field_name, flat=True)
        ))

        groups = {}  # sha256 -> [names]
        missing = 0
        for name in names:
            if not storage.exists(name):
                missing += 1
                continue
            groups.setdefault(sha256_of(storage, name), []).append(name)

        freed = 0
        moved = 0
        for group in groups.values():
            first = group[0]
            with storage.open(first, 'rb') as handle:
                target = content_name(posixpath.dirname(first), first, handle)
            stale = [name for name in group if name != target]
            if not stale:
                continue
            # Every name but one is a copy; a group already holding the target
            # name loses all of its stale names.
            copies = stale if target in group else stale[1:]
            freed += sum(storage.size(name) for name in copies)
            moved += len(stale)
            if dry_run:
                continue
            with transaction.atomic():
                if not storage.exists(target):
                    with storage.open(first, 'rb') as handle:
                        saved = storage.save(target, handle)
                    assert saved == target, f'{first} was stored as {saved}, not {target}'
                model.objects.filter(**{f'{field_name}__in': stale}).update(**{field_name: target})
                for name in stale:
                    delete_file_if_unused(model, field_name, name)

        self.stdout.write(
            f'{label}: {len(names)} files, {len(groups)} distinct, {missing} missing; '
            f'{moved} renamed or merged, {"would free" if dry_run else "freed"} {human(freed)}.'
        )
        return freed
