import os
import sys
import time
import subprocess
import warnings
import tempfile
from django.core.management.base import BaseCommand
from django.db import transaction
from django.utils import timezone
from player import readalong
from player.models import Ebook, Transcript

# Suppress warnings
warnings.filterwarnings("ignore")

class Command(BaseCommand):
    help = 'Runs the transcription worker to process pending transcripts'

    def handle(self, *args, **options):
        self.stdout.write("Starting transcription worker with slim subprocess support...")

        self.requeue_interrupted()

        while True:
            # Re-fetch to avoid stale objects
            # Wait for new audio to be converted (run_transcode_worker) so the
            # transcript is made from the file that stays.
            pending = Transcript.objects.filter(status='pending', track__needs_transcode=False).first()
            if not pending:
                time.sleep(5)
                continue

            self.process_transcript(pending)
            self.stdout.flush()

    def requeue_interrupted(self):
        # There is one worker, so whatever is "processing" when it starts was
        # cut off by a restart.
        count = Transcript.objects.filter(status='processing').update(status='pending', updated_at=timezone.now())
        if count:
            self.stdout.write(f'Requeued {count} interrupted transcription(s).')

    def finish(self, transcript, content=None, error=None):
        """Save the outcome, unless the job was canceled, replaced by an
        uploaded transcript or deleted with its track meanwhile."""
        with transaction.atomic():
            current = Transcript.objects.select_for_update().filter(pk=transcript.pk, status='processing').first()
            if current is None:
                return False
            if error is None:
                current.content = content
                current.status = 'completed'
                current.error_message = None
            else:
                current.give_up(error)
            current.save()
        return True

    def line_up(self, track_id):
        """Do it now, or whoever opens the book next waits for it."""
        for ebook in Ebook.objects.filter(playlist__playlistitem__track=track_id).distinct():
            try:
                readalong.refresh(ebook)
            except Exception as e:  # the transcript is fine, and it is tried again when the book is opened
                self.stdout.write(self.style.ERROR(f'Could not line up track {track_id} with book {ebook.pk}: {e}'))

    def process_transcript(self, transcript):
        name = transcript.track.name
        self.stdout.write(f"Processing transcript for {name}...")
        now = timezone.now()
        if not Transcript.objects.filter(pk=transcript.pk, status='pending').update(
            status='processing', processing_started_at=now, updated_at=now,
        ):
            return

        audio_path = transcript.track.file.path

        # Create a temporary file for the SRT output
        with tempfile.NamedTemporaryFile(suffix='.srt', delete=False) as tmp_srt:
            tmp_srt_path = tmp_srt.name

        try:
            # Use the slim script to avoid Django overhead in the subprocess
            slim_script_path = os.path.join(os.path.dirname(os.path.dirname(__file__)), 'transcribe_slim.py')

            # Start transcription as a separate subprocess
            process = subprocess.Popen(
                [sys.executable, slim_script_path, audio_path, tmp_srt_path]
            )

            cancelled = False
            while process.poll() is None:
                # Canceled, or deleted along with its track?
                if not Transcript.objects.filter(pk=transcript.pk, status='processing').exists():
                    self.stdout.write(self.style.WARNING(f"Transcription for {name} was canceled. Terminating subprocess..."))
                    process.terminate()
                    try:
                        process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        process.kill()
                    cancelled = True
                    break

                time.sleep(5)

            if not cancelled:
                return_code = process.returncode
                if return_code == 0:
                    # Success: read the SRT file and update model
                    if os.path.exists(tmp_srt_path):
                        with open(tmp_srt_path, 'r', encoding='utf-8') as f:
                            srt_content = f.read()

                        if self.finish(transcript, content=srt_content):
                            self.stdout.write(self.style.SUCCESS(f"Successfully transcribed {name}"))
                            self.line_up(transcript.track_id)
                        else:
                            self.stdout.write(self.style.WARNING(f"Transcription for {name} is no longer wanted; discarded."))
                    else:
                        raise FileNotFoundError("SRT output file not found after successful subprocess completion.")
                else:
                    # Subprocess failed
                    self.finish(transcript, error=f"Transcription subprocess failed with return code {return_code}.")
                    self.stdout.write(self.style.ERROR(f"Error processing {name}: return code {return_code}"))

        except Exception as e:
            self.finish(transcript, error=f"Worker error: {str(e)}")
            self.stdout.write(self.style.ERROR(f"Worker exception processing {name}: {e}"))

        finally:
            # Clean up the temporary file
            if os.path.exists(tmp_srt_path):
                os.remove(tmp_srt_path)
