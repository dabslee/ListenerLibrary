"""The duration and transcription workers (player/management/commands)."""
import io
from unittest import mock

from django.core.files.base import ContentFile

from player.management.commands import fix_track_durations, run_transcription_worker
from player.models import Ebook, EbookContent, Playlist, PlaylistItem, Track, Transcript

from .utils import ApiTestCase, wav_bytes


class DurationWorkerTest(ApiTestCase):
    def test_an_unreadable_file_does_not_hold_up_the_others(self):
        user = self.make_user()
        bad = self.make_track(user, 'Bad', content=b'junk', file_size=4)
        good = self.make_track(user, 'Good', content=wav_bytes(2), file_size=4)
        command = fix_track_durations.Command(stdout=io.StringIO())

        class Stop(Exception):
            pass

        # The loop sleeps once there is nothing left to try.
        with mock.patch.object(fix_track_durations.time, 'sleep', side_effect=Stop), self.assertRaises(Stop):
            command.handle()
        good.refresh_from_db()
        self.assertAlmostEqual(good.duration, 2, places=1)

        # New audio for the one that failed is looked at again.
        tried = {bad.pk: bad.file.name}
        self.assertIsNone(command.next_track(tried))
        bad.file.save('better.wav', ContentFile(wav_bytes(1)))
        self.assertEqual(command.next_track(tried), bad)


class TranscriptionWorkerTest(ApiTestCase):
    def setUp(self):
        self.track = self.make_track(self.make_user(), 'Talk', content=wav_bytes())
        self.transcript = Transcript.objects.create(track=self.track, status='pending', content='')
        self.command = run_transcription_worker.Command(stdout=io.StringIO())

    def run_job(self, during=lambda: None, returncode=0):
        """Process the transcript; `during` runs just before Whisper ends."""
        def popen(args):
            with open(args[-1], 'w') as f:
                f.write('from whisper')
            during()
            return mock.Mock(poll=lambda: returncode, returncode=returncode)

        with mock.patch.object(run_transcription_worker.subprocess, 'Popen', popen):
            self.command.process_transcript(self.transcript)

    def test_success_and_failure(self):
        self.run_job()
        self.transcript.refresh_from_db()
        self.assertEqual((self.transcript.status, self.transcript.content), ('completed', 'from whisper'))
        self.assertIsNotNone(self.transcript.processing_started_at)

        Transcript.objects.update(status='pending', content='')
        self.run_job(returncode=1)
        self.transcript.refresh_from_db()
        self.assertEqual(self.transcript.status, 'failed')
        self.assertIn('return code 1', self.transcript.error_message)

    def test_lines_up_the_book_right_away(self):
        playlist = Playlist.objects.create(name='Talks', owner=self.track.owner)
        PlaylistItem.objects.create(playlist=playlist, track=self.track, order=0)
        ebook = Ebook.objects.create(playlist=playlist, file='ebooks/a.epub', file_size=1, files=[])
        EbookContent.objects.create(ebook=ebook, data={'documents': [], 'chapters': [], 'styles': [], 'fonts': []})
        with mock.patch('player.readalong.align', return_value=[[0, 1.0]]):
            self.run_job()
        self.assertEqual(ebook.syncs.get().cues, [[0, 1.0]])

        # The transcript stays when that goes wrong.
        ebook.syncs.all().delete()
        Transcript.objects.update(status='pending', content='')
        with mock.patch('player.readalong.align', side_effect=ValueError):
            self.run_job()
        self.transcript.refresh_from_db()
        self.assertEqual(self.transcript.status, 'completed')

    def test_a_transcript_uploaded_meanwhile_is_kept(self):
        self.run_job(during=lambda: Transcript.objects.update(status='completed', content='uploaded'))
        self.transcript.refresh_from_db()
        self.assertEqual(self.transcript.content, 'uploaded')

    def test_a_track_deleted_meanwhile_does_not_stop_the_worker(self):
        self.run_job(during=self.track.delete)
        self.assertFalse(Transcript.objects.exists())

    def test_jobs_cut_off_by_a_restart_are_queued_again(self):
        Transcript.objects.update(status='processing')
        self.command.requeue_interrupted()
        self.transcript.refresh_from_db()
        self.assertEqual(self.transcript.status, 'pending')
