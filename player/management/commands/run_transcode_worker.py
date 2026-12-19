"""Background worker: converts newly uploaded tracks to 48 kbps MP3.

Uploads flag their tracks with needs_transcode (see player/transcode.py).
This loop takes the oldest flagged track, encodes a converted copy next to the
original, swaps it in, and deletes the original. Tracks go oldest first, so a
book uploaded as a playlist converts in chapter order.
"""
import os
import tempfile
import time

from django.core.files import File
from django.core.management.base import BaseCommand
from django.db import transaction

from player import transcode
from player.models import Track, delete_file_if_unused


class Command(BaseCommand):
    help = 'Converts uploaded tracks to the library audio format (48 kbps mono MP3)'

    def add_arguments(self, parser):
        parser.add_argument('--once', action='store_true',
                            help='Convert every flagged track, then exit (instead of polling).')

    def handle(self, *args, **options):
        self.stdout.write('Starting transcode worker...')
        while True:
            track = Track.objects.filter(needs_transcode=True).order_by('pk').first()
            if track is None:
                if options['once']:
                    return
                time.sleep(5)
                continue
            self.process(track)
            self.stdout.flush()

    def process(self, track):
        source_name = track.file.name
        try:
            source_path = track.file.path
            info = transcode.probe(source_path)
        except (transcode.TranscodeError, ValueError, OSError) as e:
            return self.give_up(track, source_name, e)

        if transcode.already_converted(info):
            self.finish_flag(track, source_name)
            self.stdout.write(f'Track {track.pk} is already {info["bit_rate"] / 1000:.0f} kbps MP3; kept as is.')
            return

        self.stdout.write(f'Converting track {track.pk} ({track.name})...')
        started = time.monotonic()
        # Encode next to the original so the final save is a cheap copy on
        # the same disk.
        fd, out_path = tempfile.mkstemp(suffix=transcode.TARGET_EXTENSION, dir=os.path.dirname(source_path))
        os.close(fd)
        try:
            transcode.convert(source_path, out_path)
            converted = transcode.probe(out_path)
            if converted['duration'] <= 0:
                raise transcode.TranscodeError('the converted file has no audio')
            self.swap_in(track, source_name, out_path, converted['duration'])
        except transcode.TranscodeError as e:
            return self.give_up(track, source_name, e)
        finally:
            if os.path.exists(out_path):
                os.remove(out_path)
        self.stdout.write(self.style.SUCCESS(
            f'Converted track {track.pk} in {time.monotonic() - started:.0f}s.'))

    def swap_in(self, track, source_name, out_path, duration):
        stem = os.path.splitext(os.path.basename(source_name))[0]
        with transaction.atomic():
            current = Track.objects.select_for_update().filter(pk=track.pk).first()
            # Deleted, or given new audio, while this was converting: that
            # upload set the flag again and gets its own pass.
            if current is None or current.file.name != source_name:
                self.stdout.write(f'Track {track.pk} changed while converting; skipped.')
                return
            with open(out_path, 'rb') as f:
                current.file.save(stem + transcode.TARGET_EXTENSION, File(f), save=False)
            current.file_size = current.file.size
            current.duration = duration
            current.needs_transcode = False
            # updated_at moves too, so saved offline copies refresh.
            current.save(update_fields=['file', 'file_size', 'duration', 'needs_transcode', 'updated_at'])
        delete_file_if_unused(Track, 'file', source_name)

    def finish_flag(self, track, source_name):
        # Only if the audio is still the file that was checked.
        Track.objects.filter(pk=track.pk, file=source_name).update(needs_transcode=False)

    def give_up(self, track, source_name, error):
        # The original stays in place and keeps playing; don't retry forever.
        self.finish_flag(track, source_name)
        self.stdout.write(self.style.ERROR(f'Could not convert track {track.pk}: {error}'))
