from django.core.files.uploadedfile import SimpleUploadedFile

from player.models import Transcript

from .utils import ApiTestCase

SRT = b"1\n00:00:01,000 --> 00:00:02,000\nHello World\n\n2\n00:00:03,500 --> 00:00:05,000\nSecond line\n"


class TranscriptTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)
        self.track = self.make_track(self.user, 'Test Track', duration=100)
        self.url = f'/api/tracks/{self.track.id}/transcript/'

    def test_transcript_request(self):
        response = self.client.post(self.url, {'action': 'request'})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['transcript']['status'], 'pending')
        self.assertEqual(Transcript.objects.get(track=self.track).status, 'pending')

    def test_srt_upload(self):
        response = self.client.post(self.url, {'action': 'upload', 'source_file': SimpleUploadedFile('test.srt', SRT)})
        self.assertEqual(response.status_code, 200)
        dto = response.json()['transcript']
        self.assertEqual(dto['status'], 'completed')
        self.assertEqual(dto['export_url'], f'/track/{self.track.id}/transcript/export/')
        transcript = Transcript.objects.get(track=self.track)
        self.assertEqual(transcript.status, 'completed')
        self.assertIn("Hello World", transcript.content)

    def test_txt_upload(self):
        response = self.client.post(self.url, {'action': 'upload', 'source_file': SimpleUploadedFile('test.txt', b"Just some text")})
        # Saved as failed (only SRT is allowed) so the error shows in the UI.
        self.assertEqual(response.status_code, 200)
        dto = response.json()['transcript']
        self.assertEqual(dto['status'], 'failed')
        self.assertEqual(dto['error_message'], 'Only .srt files are supported for upload.')
        self.assertIsNone(dto['export_url'])

    def test_upload_without_file(self):
        response = self.client.post(self.url, {'action': 'upload'})
        self.assertEqual(response.status_code, 400)
        self.assertIn('source_file', response.json()['errors'])

    def test_unknown_action(self):
        self.assertEqual(self.client.post(self.url, {'action': 'explode'}).status_code, 400)

    def test_cancel(self):
        url = f'{self.url}cancel/'
        self.assertEqual(self.client.post(url).status_code, 404)
        Transcript.objects.create(track=self.track, status='processing')
        response = self.client.post(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()['transcript']['status'], 'failed')
        self.assertEqual(response.json()['transcript']['error_message'], 'Canceled.')
        # Only pending/processing transcripts can be cancelled.
        self.assertEqual(self.client.post(url).status_code, 400)

    def test_segments(self):
        url = f'{self.url}segments/'
        self.assertEqual(self.client.get(url).json(), {'status': 'unavailable'})
        Transcript.objects.create(track=self.track, status='completed', content=SRT.decode())
        data = self.client.get(url).json()
        self.assertEqual(data['status'], 'success')
        self.assertEqual(data['transcript'], [
            {'start': 1.0, 'end': 2.0, 'text': 'Hello World'},
            {'start': 3.5, 'end': 5.0, 'text': 'Second line'},
        ])

    def test_export(self):
        url = f'/track/{self.track.id}/transcript/export/'
        self.assertEqual(self.client.get(url).status_code, 404)
        Transcript.objects.create(track=self.track, status='completed', content=SRT.decode())
        response = self.client.get(url)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response['Content-Type'], 'application/x-subrip')
        self.assertIn('Test Track.srt', response['Content-Disposition'])
        self.assertEqual(response.content, SRT)

    def test_transcript_list(self):
        Transcript.objects.create(track=self.track, status='completed', content=SRT.decode())
        other = self.make_track(self.user, 'Other')
        Transcript.objects.create(track=other, status='pending')
        self.make_track(self.make_user('stranger'), 'Theirs')
        data = self.client.get('/api/transcripts/').json()
        self.assertEqual(data['count'], 2)
        # Newest first.
        self.assertEqual([r['track']['name'] for r in data['results']], ['Other', 'Test Track'])
        self.assertEqual(data['results'][0]['transcript']['status'], 'pending')
        self.assertEqual(data['results'][0]['track']['transcript_status'], 'pending')

    def test_a_new_transcription_that_ends_early_keeps_the_old_transcript(self):
        Transcript.objects.create(track=self.track, status='completed', content=SRT.decode())
        self.client.post(self.url, {'action': 'request'})
        dto = self.client.post(f'{self.url}cancel/').json()['transcript']
        self.assertEqual((dto['status'], dto['error_message']), ('completed', None))
        self.assertEqual(self.client.get(f'{self.url}segments/').json()['status'], 'success')

    def test_a_bad_file_keeps_the_transcript_there_is(self):
        Transcript.objects.create(track=self.track, status='completed', content=SRT.decode())
        for content in (b'not a transcript', b''):
            response = self.client.post(self.url, {'action': 'upload', 'source_file': SimpleUploadedFile('t.srt', content)})
            self.assertEqual(response.status_code, 400)
        self.assertEqual(Transcript.objects.get(track=self.track).status, 'completed')
