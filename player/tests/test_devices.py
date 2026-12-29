from datetime import timedelta
from unittest.mock import patch

from django.utils import timezone

from player import devices
from player.models import PlaybackDevice

from .utils import ApiTestCase

COMMANDS_URL = '/api/devices/commands/'


@patch.object(devices, 'NEWS_TIMEOUT', 0)
class DeviceTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.song = self.make_track(self.user, 'Song', type='song', duration=180)
        self.client.force_login(self.user)

    def ask(self, device='phone', client='tab1', after=0, playing=False):
        return self.client.get(COMMANDS_URL, {
            'device_id': device, 'client': client, 'name': device.title(), 'after': after, 'playing': int(playing),
        }).json()

    def tell(self, device='phone', **command):
        return self.post_json(f'/api/devices/{device}/commands/', command)

    def test_lists_the_devices_that_are_there(self):
        self.ask('phone')
        names = [d['name'] for d in self.ask('laptop')['devices']]
        self.assertEqual(names, ['Laptop', 'Phone'])
        PlaybackDevice.objects.filter(device_id='phone').update(seen_at=timezone.now() - timedelta(minutes=1))
        self.assertEqual([d['name'] for d in self.ask('laptop')['devices']], ['Laptop'])
        self.assertEqual(self.tell('phone', action='pause').status_code, 404)

    def test_a_closing_device_is_gone_at_once(self):
        self.ask('phone')
        leave = lambda client: self.post_json('/api/devices/phone/leave/', {'client': client})
        leave('another-tab')
        self.assertEqual(len(self.ask('laptop')['devices']), 2)
        leave('tab1')
        self.assertEqual([d['name'] for d in self.ask('laptop')['devices']], ['Laptop'])

    def test_a_playback_report_shows_that_the_device_is_there(self):
        self.ask('phone')
        PlaybackDevice.objects.update(seen_at=timezone.now() - timedelta(minutes=1))
        self.post_json('/api/playback/', {'track_id': self.song.id, 'position': 1, 'device_id': 'phone'})
        self.assertEqual(len(self.ask('laptop')['devices']), 2)

    def test_answers_at_once_when_the_devices_are_others_than_it_knows(self):
        self.ask('phone')
        with patch.object(devices, 'NEWS_TIMEOUT', 30), patch.object(devices.time, 'sleep', side_effect=AssertionError):
            answer = self.client.get(COMMANDS_URL, {'device_id': 'laptop', 'client': 't', 'known': 'laptop'}).json()
        self.assertEqual(len(answer['devices']), 2)

    def test_a_command_reaches_the_device_until_it_has_done_it(self):
        self.ask()
        self.assertEqual(self.tell(action='seek', value=12).status_code, 200)
        [command] = self.ask()['commands']
        self.assertEqual((command['action'], command['value']), ('seek', 12))
        self.assertEqual(self.ask(after=command['id'])['commands'], [])

    def test_load_names_the_track(self):
        self.ask()
        self.tell(action='load', value=30, track_id=self.song.id, play=True, up_next_ids=[self.song.id, 'x'])
        [command] = self.ask()['commands']
        self.assertEqual(command['track']['id'], self.song.id)
        self.assertEqual([t['id'] for t in command['up_next']], [self.song.id])
        self.assertTrue(command['play'])
        self.assertIsNone(command['playlist'])

    def test_one_tab_of_a_browser_takes_the_commands_the_one_that_plays(self):
        self.ask(client='tab1')
        self.tell(action='play')
        self.assertEqual(self.ask(client='tab2')['commands'], [])
        self.assertEqual(len(self.ask(client='tab2', playing=True)['commands']), 1)
        self.assertEqual(self.ask(client='tab1')['commands'], [])

    def test_other_users_cannot_reach_a_device_or_send_their_tracks(self):
        other = self.make_user('other')
        theirs = self.make_track(other, 'Theirs', type='song', duration=60)
        self.ask()
        self.assertEqual(self.tell(action='load', value=0, track_id=theirs.id).status_code, 404)
        self.client.force_login(other)
        self.assertEqual(self.tell(action='pause').status_code, 404)
        self.assertEqual(self.ask('mine')['devices'], [{'device_id': 'mine', 'name': 'Mine'}])

    def test_rejects_bad_commands(self):
        self.ask()
        self.assertEqual(self.tell(action='explode').status_code, 400)
        self.assertEqual(self.tell(action='seek').status_code, 400)
