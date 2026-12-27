"""What users set about themselves: the profile picture, where it shows up and
its file, the background picture and the look of the app."""
import io
import os

from django.conf import settings
from django.contrib.auth.models import User
from django.core.files.uploadedfile import SimpleUploadedFile
from django.core.management import call_command
from PIL import Image

from player.forms import MAX_PICTURE_BYTES
from player.models import AVATAR_COLORS, Playlist, UserProfile
from player.serializers import avatar_color

from .utils import ApiTestCase, png_bytes

URL = '/api/profile/avatar/'


class AvatarTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def upload(self, data=None, name='me.png', url=URL):
        with self.captureOnCommitCallbacks(execute=True):
            return self.client.post(url, {'picture': SimpleUploadedFile(name, data or png_bytes(), content_type='image/png')})

    def stored(self):
        return UserProfile.objects.get(user=self.user).avatar.name

    def test_upload_shows_up_in_the_session(self):
        self.assertIsNone(self.client.get('/api/session/').json()['user']['avatar_url'])
        response = self.upload()
        self.assertEqual(response.status_code, 200)
        url = response.json()['user']['avatar_url']
        self.assertRegex(url, r'^/media/avatars/[0-9a-f]{64}\.webp$')
        self.assertEqual(self.client.get('/api/session/').json()['user']['avatar_url'], url)

    def test_replacing_and_removing_delete_the_old_file(self):
        self.upload(png_bytes((255, 0, 0)))
        first = os.path.join(settings.MEDIA_ROOT, self.stored())
        self.upload(png_bytes((0, 255, 0)))
        second = os.path.join(settings.MEDIA_ROOT, self.stored())
        self.assertFalse(os.path.exists(first))
        self.assertTrue(os.path.exists(second))
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.delete(URL)
        self.assertIsNone(response.json()['user']['avatar_url'])
        self.assertFalse(os.path.exists(second))

    def test_a_picture_someone_else_uses_too_is_kept(self):
        other = self.make_user('other')
        self.upload()
        other.userprofile.avatar = self.stored()
        other.userprofile.save()
        path = os.path.join(settings.MEDIA_ROOT, self.stored())
        with self.captureOnCommitCallbacks(execute=True):
            self.client.delete(URL)
        self.assertTrue(os.path.exists(path))

    def test_uploading_the_same_picture_again_keeps_it(self):
        self.upload()
        self.upload()
        self.assertTrue(os.path.exists(os.path.join(settings.MEDIA_ROOT, self.stored())))

    def test_rejects_what_is_not_a_picture_or_too_big(self):
        self.upload()
        kept = self.stored()
        for data in (b'not an image', png_bytes() + b'\0' * MAX_PICTURE_BYTES):
            response = self.upload(data)
            self.assertEqual(response.status_code, 400)
            self.assertIn('picture', response.json()['errors'])
        self.assertEqual(self.client.post(URL).status_code, 400)
        self.assertEqual(self.stored(), kept)

    def test_everyone_gets_a_color(self):
        users = [self.make_user(f'user{i}') for i in range(30)]
        picked = {user.userprofile.avatar_color for user in users}
        self.assertLessEqual(picked, set(AVATAR_COLORS))
        self.assertGreater(len(picked), 1)
        # It stays theirs.
        color = self.client.get('/api/session/').json()['user']['avatar_color']
        self.assertEqual(color, AVATAR_COLORS[UserProfile.objects.get(user=self.user).avatar_color])
        self.upload()
        self.assertEqual(self.client.get('/api/session/').json()['user']['avatar_color'], color)
        # Also of someone whose profile the admin deleted.
        UserProfile.objects.filter(user=self.user).delete()
        self.assertIn(avatar_color(User.objects.get(pk=self.user.pk)), AVATAR_COLORS.values())

    def test_needs_a_login(self):
        self.client.logout()
        self.assertEqual(self.upload().status_code, 401)
        self.assertEqual(self.client.delete(URL).status_code, 401)

    def test_people_a_playlist_is_shared_with_see_the_owner(self):
        owner = self.make_user('owner')
        owner.userprofile.avatar = SimpleUploadedFile('o.png', png_bytes())
        owner.userprofile.save()
        playlist = Playlist.objects.create(name='Shared', owner=owner)
        playlist.accessors.add(self.user)
        summary = self.client.get('/api/playlists/').json()[0]
        self.assertEqual(summary['owner_avatar_url'], owner.userprofile.avatar.url)
        self.assertEqual(summary['owner_avatar_color'], avatar_color(owner))
        self.assertNotIn('appearance', summary)

    def test_metadata_is_not_kept(self):
        exif = Image.Exif()
        exif[0x010F] = 'Some Camera'
        for image_format in ('JPEG', 'WEBP'):
            data = io.BytesIO()
            Image.new('RGB', (64, 64), (9, 9, 9)).save(data, image_format, exif=exif)
            self.assertIn(b'Some Camera', data.getvalue())
            self.assertEqual(self.upload(data.getvalue()).status_code, 200)
            with open(os.path.join(settings.MEDIA_ROOT, self.stored()), 'rb') as stored:
                self.assertNotIn(b'Some Camera', stored.read())

    def test_rejects_a_picture_that_is_cut_off(self):
        data = io.BytesIO()
        Image.effect_noise((400, 400), 90).save(data, 'JPEG')
        response = self.upload(data.getvalue()[:-4000])
        self.assertEqual(response.status_code, 400)
        self.assertIn('damaged', response.json()['error'])


class AppearanceTests(ApiTestCase):
    URL = '/api/profile/appearance/'

    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)

    def put(self, appearance):
        return self.client.put(self.URL, {'appearance': appearance}, content_type='application/json')

    def saved(self):
        return self.client.get('/api/session/').json()['user']['appearance']

    def test_follows_the_account(self):
        self.assertIsNone(self.saved())
        look = {'mode': 'system', 'accent': None, 'fade': 80, 'tint': True}
        self.assertEqual(self.put(look).status_code, 200)
        self.assertEqual(self.saved(), look)
        self.client.force_login(self.make_user('other'))
        self.assertIsNone(self.saved())

    def test_only_the_options_sent_change(self):
        self.put({'mode': 'dark', 'accent': '#ff0000'})
        self.put({'accent': None, 'font': 'inter'})
        self.assertEqual(self.saved(), {'mode': 'dark', 'accent': None, 'font': 'inter'})

    def test_rejects_other_shapes(self):
        for look in (None, [], 'dark', {'a': {}}, {'a': 'x' * 41}, {'a' * 41: 1}, {f'k{i}': 1 for i in range(41)}, {'a': float('nan')}):
            self.assertEqual(self.put(look).status_code, 400, look)
        self.assertIsNone(self.saved())

    def test_needs_a_login(self):
        self.client.logout()
        self.assertEqual(self.put({}).status_code, 401)

    def test_saving_the_user_does_not_bring_back_old_settings(self):
        stale = User.objects.select_related('userprofile').get(pk=self.user.pk)
        self.put({'mode': 'dark'})
        stale.save()
        self.assertEqual(self.saved(), {'mode': 'dark'})

    def test_background_picture_is_kept_large(self):
        data = io.BytesIO()
        Image.new('RGB', (3000, 1500), (40, 90, 60)).save(data, 'JPEG')
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.post('/api/profile/background/', {'picture': SimpleUploadedFile('b.jpg', data.getvalue())})
        self.assertRegex(response.json()['user']['background_url'], r'^/media/backgrounds/[0-9a-f]{64}\.webp$')
        path = UserProfile.objects.get(user=self.user).background.path
        with Image.open(path) as image:
            self.assertEqual(image.size, (1920, 960))
        call_command('compact_images', stdout=io.StringIO())
        self.assertTrue(os.path.exists(path))
        with self.captureOnCommitCallbacks(execute=True):
            response = self.client.delete('/api/profile/background/')
        self.assertIsNone(response.json()['user']['background_url'])
        self.assertFalse(os.path.exists(path))
