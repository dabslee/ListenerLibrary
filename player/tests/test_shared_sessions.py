"""Shared sessions: who can open, join and leave one, what guests can hear and
read meanwhile, and how sessions end (player/shared_sessions.py)."""
import threading
from datetime import timedelta
from unittest.mock import patch

from django.db import connection
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from player import shared_sessions
from player.models import (
    Ebook, EbookContent, Playlist, PlaylistItem, PodcastProgress, SharedSession, SharedSessionCommand,
    SharedSessionMember, Transcript, UserPlaybackState,
)

from .test_friends import FriendsTestCase

URL = '/api/shared-sessions/'


class SharedSessionTestCase(FriendsTestCase):
    def setUp(self):
        super().setUp()
        self.befriend(self.ann, self.bob)
        self.track = self.make_track(self.ann, name='One')
        self.next = self.make_track(self.ann, name='Two')
        self.other = self.make_track(self.ann, name='Three')

    def state(self, **fields):
        return {'client': 'tab', 'track_id': self.track.id, 'next_track_id': self.next.id, 'playlist_id': None,
                'position': 12.5, 'is_playing': True, 'playback_rate': 1.5, **fields}

    def start(self, *friends, user=None, **fields):
        client = self.as_user(user or self.ann)
        response = self.post_json(URL, self.state(**fields), client=client)
        self.assertEqual(response.status_code, 201, response.content)
        session = response.json()['session']['id']
        for friend in friends:
            client.put(f'{URL}{session}/members/{friend.id}/')
        return session

    def report(self, session, user=None, **fields):
        return self.post_json(f'{URL}{session}/', self.state(**fields), client=self.as_user(user or self.ann))

    def join(self, user, session):
        return self.as_user(user).post(f'{URL}{session}/join/')

    def listen(self, user, session):
        return self.as_user(user).get(f'{URL}{session}/')

    def members(self, session):
        return [(m['username'], m['status']) for m in self.report(session).json()['session']['members']]

    def stream(self, user, track):
        return self.as_user(user).get(f'/track/{track.id}/stream/').status_code

    def expire(self, session):
        SharedSession.objects.filter(pk=session).update(expires_at=timezone.now() - timedelta(seconds=1))


class SharedSessionTest(SharedSessionTestCase):
    def test_needs_a_login(self):
        for method, url in (('get', URL), ('post', URL), ('get', f'{URL}1/'), ('post', f'{URL}1/join/'), ('put', f'{URL}1/members/1/')):
            self.assertEqual(getattr(self.client, method)(url).status_code, 401, url)

    def test_invite_join_leave_and_join_again(self):
        session = self.start(self.bob)
        self.assertEqual(self.members(session), [('bob', 'invited')])
        [invitation] = self.as_user(self.bob).get(URL).json()['invitations']
        self.assertEqual((invitation['id'], invitation['host']['username']), (session, 'ann'))
        self.assertEqual((invitation['is_in'], invitation['has_joined']), (False, False))
        # Not before they joined.
        self.assertEqual(self.listen(self.bob, session).status_code, 404)

        joined = self.join(self.bob, session)
        self.assertEqual(joined.status_code, 200)
        self.assertEqual(joined.json()['session']['track']['name'], 'One')
        self.assertEqual(self.members(session), [('bob', 'listening')])
        self.assertEqual(self.as_user(self.bob).delete(f'{URL}{session}/join/').status_code, 200)
        self.assertEqual(self.members(session), [('bob', 'left')])
        self.assertEqual(self.listen(self.bob, session).status_code, 404)
        [invitation] = self.as_user(self.bob).get(URL).json()['invitations']
        self.assertEqual((invitation['is_in'], invitation['has_joined']), (False, True))
        self.assertEqual(self.join(self.bob, session).status_code, 200)
        self.assertEqual(self.members(session), [('bob', 'listening')])

    def test_what_a_guest_gets(self):
        session = self.start(self.bob, recorded_at=1_700_000_000_000)
        self.join(self.bob, session)
        data = self.listen(self.bob, session).json()['session']
        self.assertEqual((data['position'], data['is_playing'], data['playback_rate']), (12.5, True, 1.5))
        self.assertEqual(data['recorded_at_ms'], 1_700_000_000_000)
        self.assertEqual((data['track']['id'], data['next_track']['id']), (self.track.id, self.next.id))
        self.assertEqual((data['track']['can_open'], data['track']['is_owner'], data['track']['download_url']), (False, False, None))
        self.assertEqual((data['host']['username'], data['listeners']), ('ann', []))

        self.report(session, track_id=self.next.id, next_track_id=None, position=0, is_playing=False)
        data = self.listen(self.bob, session).json()['session']
        self.assertEqual((data['track']['id'], data['next_track'], data['is_playing']), (self.next.id, None, False))
        # Nothing of it is the guest's own listening.
        self.assertFalse(UserPlaybackState.objects.filter(user=self.bob).exists())
        self.assertFalse(PodcastProgress.objects.filter(user=self.bob).exists())

    def test_a_guest_can_wait_for_the_next_report(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        client = self.as_user(self.bob)

        def version():
            return self.listen(self.bob, session).json()['session']['version']

        def ask(known, then=lambda: None):
            """The answer, and how many times it looked in vain. `then` happens at the third."""
            looked = []

            def sleep(_):
                looked.append(1)
                if len(looked) == 3:
                    then()
            with patch.object(shared_sessions.time, 'sleep', sleep):
                return client.get(f'{URL}{session}/', {'known': known}), len(looked)

        known = version()
        self.assertEqual(version(), known)
        # Something they don't know of yet.
        self.assertEqual(ask('old')[1], 0)
        # Nothing new: it is answered after a while.
        with patch.object(shared_sessions, 'NEWS_TIMEOUT', 0.1):
            answer, _ = ask(known)
        self.assertEqual(answer.json()['session']['version'], known)
        self.assertGreaterEqual(answer.json()['waited_ms'], 100)
        for fields in ({'is_playing': False}, {'leaving': True}):
            self.report(session)
            known = version()
            answer, looked = ask(known, lambda: self.report(session, **fields))
            self.assertEqual((answer.status_code, looked), (200, 3))
            self.assertNotEqual(answer.json()['session']['version'], known)
        self.report(session)
        answer, looked = ask(version(), lambda: self.as_user(self.ann).delete(f'{URL}{session}/'))
        self.assertEqual((answer.status_code, looked), (404, 3))

    def test_only_some_wait_at_once(self):
        session = self.start(self.bob)
        version = self.join(self.bob, session).json()['session']['version']
        with patch.object(shared_sessions, '_waiting', threading.BoundedSemaphore(1)) as waiting:
            waiting.acquire()
            answer = self.as_user(self.bob).get(f'{URL}{session}/', {'known': version})
            self.assertEqual((answer.status_code, answer.json()['waited_ms']), (200, 0))

    def press(self, user, session, action, **fields):
        return self.post_json(f'{URL}{session}/commands/', {'action': action, **fields}, client=self.as_user(user))

    def pressed(self, session, after=0, client='tab', user=None):
        with patch.object(shared_sessions, 'NEWS_TIMEOUT', 0):
            return self.as_user(user or self.ann).get(f'{URL}{session}/commands/', {'client': client, 'after': after})

    def allow(self, session, user, can_control):
        return self.as_user(self.ann).patch(
            f'{URL}{session}/members/{user.id}/', {'can_control': can_control}, content_type='application/json',
        )

    def test_a_guest_who_may_controls_the_player(self):
        session = self.start(self.bob)
        # Not before they are in it, nor without being allowed to.
        self.assertEqual(self.press(self.bob, session, 'pause').status_code, 404)
        self.assertFalse(self.join(self.bob, session).json()['session']['can_control'])
        self.assertEqual(self.press(self.bob, session, 'pause').status_code, 403)
        [member] = self.allow(session, self.bob, True).json()['session']['members']
        self.assertEqual((member['can_control'], member['status']), (True, 'listening'))
        self.assertTrue(self.listen(self.bob, session).json()['session']['can_control'])

        for action, fields in (('pause', {}), ('seek', {'value': 30, 'track_id': self.track.id}), ('rate', {'value': 99})):
            self.assertEqual(self.press(self.bob, session, action, **fields).status_code, 200)
        commands = self.pressed(session).json()['commands']
        self.assertEqual(
            [(c['username'], c['action'], c['value'], c['track_id']) for c in commands],
            [('bob', 'pause', None, None), ('bob', 'seek', 30, self.track.id), ('bob', 'rate', 3, None)],
        )
        # Again until the player says that it got them.
        self.assertEqual(self.pressed(session).json()['commands'], commands)
        self.assertEqual(self.pressed(session, after=commands[1]['id']).json()['commands'], commands[2:])
        self.assertEqual(SharedSessionCommand.objects.count(), 1)
        # Only the host's tab is told.
        self.assertEqual(self.pressed(session, client='another').status_code, 404)
        self.assertEqual(self.pressed(session, user=self.bob).status_code, 404)

        self.allow(session, self.bob, False)
        self.assertEqual(self.pressed(session).json()['commands'], [])
        self.assertEqual(self.press(self.bob, session, 'play').status_code, 403)

    def test_what_was_pressed_long_ago_is_dropped(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        self.allow(session, self.bob, True)
        self.press(self.bob, session, 'pause')
        SharedSessionCommand.objects.update(created_at=timezone.now() - timedelta(seconds=11))
        self.assertEqual(self.pressed(session).json()['commands'], [])

    def test_invalid_commands(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        self.allow(session, self.bob, True)
        for body in ({'action': 'x'}, {'action': None}, {'action': ['play']}, {'action': 'seek'}, {'action': 'rate', 'value': 'NaN'}):
            self.assertEqual(self.post_json(f'{URL}{session}/commands/', body, client=self.as_user(self.bob)).status_code, 400, body)

    def test_an_invitation_says_whether_they_may(self):
        session = self.start()
        url = f'{URL}{session}/members/{self.bob.id}/'
        self.assertEqual(self.allow(session, self.bob, True).status_code, 404)
        client = self.as_user(self.ann)
        [member] = client.put(url, {'can_control': True}, content_type='application/json').json()['session']['members']
        self.assertTrue(member['can_control'])
        invited_at = SharedSessionMember.objects.get().invited_at
        # That alone is no new invitation.
        self.allow(session, self.bob, False)
        self.assertEqual(SharedSessionMember.objects.get().invited_at, invited_at)

    def test_a_guest_is_told_at_once_that_they_may(self):
        self.befriend(self.cat, self.ann)
        session = self.start(self.bob, self.cat)
        self.join(self.cat, session)
        known = self.join(self.bob, session).json()['session']['version']
        self.allow(session, self.bob, True)
        with patch.object(shared_sessions.time, 'sleep', side_effect=AssertionError('waited')):
            answer = self.as_user(self.bob).get(f'{URL}{session}/', {'known': known})
        self.assertTrue(answer.json()['session']['can_control'])

    def test_guests_see_who_listens_but_not_who_is_invited(self):
        self.befriend(self.cat, self.ann)
        dan = self.make_user('dan')
        self.befriend(dan, self.ann)
        session = self.start(self.bob, self.cat, dan)
        self.join(self.bob, session)
        self.join(self.cat, session)
        data = self.listen(self.bob, session).json()['session']
        self.assertEqual([p['username'] for p in data['listeners']], ['cat'])

    def test_a_late_report_changes_nothing(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        now = timezone.now().timestamp() * 1000
        self.report(session, position=50, recorded_at=now)
        self.assertEqual(self.report(session, position=20, recorded_at=now - 3000).status_code, 200)
        self.assertEqual(self.listen(self.bob, session).json()['session']['position'], 50)

    def test_only_friends_can_be_invited(self):
        session = self.start(self.cat)
        self.assertEqual(self.members(session), [])
        client = self.as_user(self.ann)
        self.assertEqual(client.put(f'{URL}{session}/members/{self.cat.id}/').status_code, 400)
        self.assertEqual(client.put(f'{URL}{session}/members/{self.ann.id}/').status_code, 400)
        self.assertEqual(client.put(f'{URL}{session}/members/{self.bob.id}/').status_code, 200)
        self.assertEqual(self.members(session), [('bob', 'invited')])
        self.assertEqual(self.join(self.cat, session).status_code, 404)
        # Nor by someone else.
        self.assertEqual(self.as_user(self.bob).put(f'{URL}{session}/members/{self.cat.id}/').status_code, 404)

    def test_the_host_takes_someone_out(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        self.assertEqual(self.as_user(self.ann).delete(f'{URL}{session}/members/{self.bob.id}/').status_code, 200)
        self.assertEqual(self.listen(self.bob, session).status_code, 404)
        self.assertEqual(self.join(self.bob, session).status_code, 404)
        self.assertEqual(self.stream(self.bob, self.track), 404)

    def test_ending_the_friendship_takes_them_out(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        self.assertEqual(self.as_user(self.bob).delete(f'/api/friends/{self.ann.id}/').status_code, 200)
        self.assertEqual(self.listen(self.bob, session).status_code, 404)
        self.assertEqual(self.members(session), [])

    def test_invalid_requests(self):
        client = self.as_user(self.ann)
        for body in ({}, self.state(client=''), self.state(client='x' * 65), self.state(client=5), self.state(track_id='x')):
            self.assertEqual(self.post_json(URL, body, client=client).status_code, 400, body)
        session = self.start(self.bob, position='NaN', playback_rate='inf')
        self.join(self.bob, session)
        data = self.listen(self.bob, session).json()['session']
        self.assertEqual((data['position'], data['playback_rate']), (0, 1))


class SharedSessionEndTest(SharedSessionTestCase):
    def test_the_host_ends_it(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        # A guest can't.
        self.as_user(self.bob).delete(f'{URL}{session}/')
        self.assertEqual(self.listen(self.bob, session).status_code, 200)
        self.assertEqual(self.as_user(self.ann).delete(f'{URL}{session}/').status_code, 200)
        self.assertEqual(self.listen(self.bob, session).status_code, 404)
        self.assertEqual(self.report(session).status_code, 404)
        self.assertEqual(self.as_user(self.bob).get(URL).json(), {'hosting': None, 'invitations': []})
        self.assertEqual(self.stream(self.bob, self.track), 404)

    def test_it_ends_when_the_host_is_gone(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        self.expire(session)
        self.assertEqual(self.listen(self.bob, session).status_code, 404)
        self.assertEqual(self.join(self.bob, session).status_code, 404)
        self.assertEqual(self.report(session).status_code, 404)
        self.assertEqual(self.stream(self.bob, self.track), 404)
        self.assertEqual(self.as_user(self.bob).get(URL).json()['invitations'], [])
        # The row goes with the next one.
        self.start(user=self.cat)
        self.assertFalse(SharedSession.objects.filter(pk=session).exists())

    def test_closing_the_page_leaves_time_for_a_reload(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        self.assertEqual(self.post_json(f'{URL}{session}/', {'client': 'tab', 'leaving': True}, client=self.as_user(self.ann)).status_code, 200)
        left = SharedSession.objects.get().expires_at - timezone.now()
        self.assertLess(left, timedelta(seconds=16))
        self.assertFalse(self.listen(self.bob, session).json()['session']['is_playing'])
        self.assertEqual(self.report(session).status_code, 200)
        self.assertGreater(SharedSession.objects.get().expires_at - timezone.now(), timedelta(seconds=50))
        # A silent tab that is hidden may only report once a minute.
        self.assertEqual(self.report(session, is_playing=False).status_code, 200)
        self.assertGreater(SharedSession.objects.get().expires_at - timezone.now(), timedelta(seconds=110))

    def test_only_its_own_tab_reports(self):
        session = self.start(self.bob)
        self.assertEqual(self.report(session, client='another').status_code, 404)
        self.assertEqual(self.report(session, user=self.bob).status_code, 404)
        self.assertEqual(self.report(session).status_code, 200)

    def test_one_at_a_time(self):
        first = self.start(self.bob)
        self.join(self.bob, first)
        second = self.start(self.bob)
        self.assertEqual(self.listen(self.bob, first).status_code, 404)
        self.assertEqual(self.as_user(self.ann).get(URL).json()['hosting']['id'], second)
        # Whoever hosts can't be a guest, and whoever starts to is no longer one.
        self.join(self.bob, second)
        bobs = self.start(self.ann, user=self.bob, track_id=None, next_track_id=None)
        self.assertEqual(self.listen(self.bob, second).status_code, 404)
        response = self.join(self.ann, bobs)
        self.assertEqual((response.status_code, response.json()['error']), (409, 'End your own shared session first.'))

    def test_a_guest_is_in_one_at_a_time(self):
        self.befriend(self.cat, self.bob)
        anns, cats = self.start(self.bob), self.start(self.bob, user=self.cat, track_id=None, next_track_id=None)
        self.join(self.bob, anns)
        self.join(self.bob, cats)
        self.assertEqual(self.listen(self.bob, anns).status_code, 404)
        self.assertEqual(self.members(anns), [('bob', 'left')])

    def test_a_guest_who_went_silent_has_left(self):
        session = self.start(self.bob)
        self.join(self.bob, session)
        SharedSessionMember.objects.update(seen_at=timezone.now() - timedelta(minutes=2))
        self.assertEqual(self.members(session), [('bob', 'left')])
        # Their player comes back by itself, as from a phone's background.
        self.assertEqual(self.listen(self.bob, session).status_code, 200)
        self.assertEqual(self.members(session), [('bob', 'listening')])


class SharedSessionAccessTest(SharedSessionTestCase):
    def test_guests_stream_what_plays_and_what_follows(self):
        session = self.start(self.bob)
        self.assertEqual(self.stream(self.bob, self.track), 404)
        self.join(self.bob, session)
        self.assertEqual([self.stream(self.bob, t) for t in (self.track, self.next, self.other)], [200, 200, 404])
        self.assertEqual(self.as_user(self.bob).get(f'/track/{self.track.id}/download/').status_code, 404)
        self.report(session, track_id=self.other.id, next_track_id=None)
        self.assertEqual([self.stream(self.bob, t) for t in (self.track, self.next, self.other)], [404, 404, 200])
        self.as_user(self.bob).delete(f'{URL}{session}/join/')
        self.assertEqual(self.stream(self.bob, self.other), 404)

    def test_the_host_cannot_play_what_they_cannot_open(self):
        secret = self.make_track(self.cat)
        hidden = Playlist.objects.create(name='Hidden', owner=self.cat)
        session = self.start(self.bob, track_id=secret.id, next_track_id=secret.id, playlist_id=hidden.id)
        self.join(self.bob, session)
        data = self.listen(self.bob, session).json()['session']
        self.assertEqual((data['track'], data['next_track'], data['playlist'], data['is_playing']), (None, None, None, False))
        self.assertEqual(self.stream(self.bob, secret), 404)

    def test_a_playlist_is_only_named_when_it_can_be_opened_or_is_a_book(self):
        mix = Playlist.objects.create(name='Secret mix', owner=self.ann)
        PlaylistItem.objects.create(playlist=mix, track=self.track, order=0)
        session = self.start(self.bob, playlist_id=mix.id)
        self.join(self.bob, session)
        data = self.listen(self.bob, session).json()['session']
        self.assertEqual((data['playlist'], data['book']), (None, None))
        # A chapter among other things is not a book either.
        chapter = self.make_track(self.ann, type='audiobook')
        PlaylistItem.objects.create(playlist=mix, track=chapter, order=1)
        self.report(session, track_id=chapter.id, playlist_id=mix.id)
        data = self.listen(self.bob, session).json()['session']
        self.assertEqual((data['track']['id'], data['playlist'], data['book']), (chapter.id, None, None))
        self.report(session, playlist_id=mix.id)
        mix.accessors.add(self.bob)
        data = self.listen(self.bob, session).json()['session']
        self.assertEqual((data['playlist'], data['track']['can_open']), ({'id': mix.id, 'name': 'Secret mix'}, True))

    def queue(self, user, session):
        return self.as_user(user).get(f'{URL}{session}/queue/')

    def key(self, session):
        return self.listen(self.bob, session).json()['session']['queue_key']

    def test_guests_see_what_plays_next(self):
        gone = self.make_track(self.cat)
        session = self.start(self.bob, up_next_ids=[self.other.id, gone.id], rest_ids=[self.next.id, 999, self.track.id])
        self.assertEqual(self.queue(self.bob, session).status_code, 404)
        self.join(self.bob, session)
        data = self.queue(self.bob, session).json()
        # In that order, and nothing that the host can't open.
        self.assertEqual([t['name'] for t in data['up_next']], ['Three'])
        self.assertEqual([t['name'] for t in data['rest']], ['Two', 'One'])
        self.assertEqual((data['track_id'], data['chapters']), (self.track.id, None))
        self.assertEqual(set(data['rest'][0]), {'id', 'name', 'artist', 'type', 'duration', 'icon_url'})
        # To look at, not to hear.
        self.assertEqual(self.stream(self.bob, self.other), 404)

        key = self.key(session)
        self.report(session, up_next_ids=[self.other.id, gone.id], rest_ids=[self.next.id, 999, self.track.id], position=40)
        self.assertEqual(self.key(session), key)
        self.report(session, up_next_ids=[], rest_ids=[self.next.id])
        self.assertNotEqual(self.key(session), key)
        self.as_user(self.bob).delete(f'{URL}{session}/join/')
        self.assertEqual(self.queue(self.bob, session).status_code, 404)
        self.assertEqual(self.queue(self.cat, session).status_code, 404)

    def test_the_queue_is_checked_and_cut(self):
        session = self.start(self.bob, rest_ids=[self.next.id] * 300)
        self.assertEqual(len(SharedSession.objects.get(pk=session).rest_ids), 100)
        for bad in ('1', [self.next.id, 'x'], [None], {'a': 1}, [2**63], [-1], [1e300]):
            self.assertEqual(self.report(session, rest_ids=bad).status_code, 400, bad)
        self.assertEqual(self.report(session, rest_ids=None).status_code, 200)

    def test_guests_see_the_chapters_of_a_book(self):
        book = Playlist.objects.create(name='A Book', owner=self.ann)
        chapters = [self.make_track(self.ann, name=f'Chapter {i}', type='audiobook') for i in (1, 2, 3)]
        for order, track in enumerate(chapters):
            PlaylistItem.objects.create(playlist=book, track=track, order=order)
        playing = {'track_id': chapters[1].id, 'next_track_id': chapters[2].id, 'playlist_id': book.id}
        session = self.start(self.bob, **playing, rest_ids=[chapters[2].id])
        self.join(self.bob, session)
        data = self.queue(self.bob, session).json()
        self.assertEqual([t['name'] for t in data['chapters']], ['Chapter 1', 'Chapter 2', 'Chapter 3'])
        self.assertEqual([t['name'] for t in data['rest']], ['Chapter 3'])
        # A chapter from elsewhere, queued by hand.
        self.report(session, **{**playing, 'track_id': self.make_track(self.ann, type='audiobook').id})
        self.assertIsNone(self.queue(self.bob, session).json()['chapters'])
        # The rest of a collection that isn't a book is the host's own.
        PlaylistItem.objects.create(playlist=book, track=self.other, order=9)
        self.report(session, **playing, rest_ids=[chapters[2].id])
        data = self.queue(self.bob, session).json()
        self.assertEqual((data['chapters'], [t['name'] for t in data['rest']]), (None, ['Chapter 3']))
        key = self.key(session)
        book.accessors.add(self.bob)
        self.assertNotEqual(self.key(session), key)
        # Songs among them can be shuffled, so what comes next is only in the rest.
        self.assertIsNone(self.queue(self.bob, session).json()['chapters'])
        PlaylistItem.objects.filter(track=self.other).delete()
        self.assertEqual(len(self.queue(self.bob, session).json()['chapters']), 3)

    def test_asking_what_plays_is_cheap(self):
        for track in (self.track, self.next):
            Transcript.objects.create(track=track, status='completed', content='long')
        session = self.start(self.bob)
        self.join(self.bob, session)
        bob = self.as_user(self.bob)
        with CaptureQueriesContext(connection) as queries:
            data = bob.get(f'{URL}{session}/').json()['session']
        self.assertEqual(data['next_track']['transcript_status'], 'completed')
        self.assertFalse([q['sql'] for q in queries if '"content"' in q['sql']])
        # Two are for the login.
        self.assertLessEqual(len(queries), 7)

    def test_guests_read_along(self):
        book = Playlist.objects.create(name='A Book', owner=self.ann)
        chapter = self.make_track(self.ann, type='audiobook')
        for order, track in enumerate((chapter, self.make_track(self.ann, type='audiobook'))):
            PlaylistItem.objects.create(playlist=book, track=track, order=order)
        Transcript.objects.create(track=chapter, status='completed', content='1\n00:00:01,000 --> 00:00:02,000\nHello\n')
        ebook = Ebook.objects.create(playlist=book, title='A Book', file='x.epub', file_size=1)
        EbookContent.objects.create(ebook=ebook, data={'documents': [], 'chapters': [], 'styles': [], 'fonts': []})
        urls = (f'/api/tracks/{chapter.id}/transcript/segments/', f'/api/ebooks/{ebook.id}/annotations/')
        sync = f'/api/tracks/{chapter.id}/ebook/sync/'
        bob = self.as_user(self.bob)

        session = self.start(self.bob, track_id=chapter.id, next_track_id=None, playlist_id=book.id)
        self.assertEqual([bob.get(url).status_code for url in urls], [404, 404])
        self.assertIsNone(bob.get(sync).json()['id'])
        self.join(self.bob, session)
        self.assertEqual([bob.get(url).status_code for url in urls], [200, 200])
        self.assertEqual(bob.get(sync).json()['id'], ebook.id)
        self.assertEqual(self.listen(self.bob, session).json()['session']['book'], 'A Book')
        # The playlist itself stays closed.
        self.assertEqual(bob.get(f'/api/playlists/{book.id}/').status_code, 404)
        self.as_user(self.ann).delete(f'{URL}{session}/')
        self.assertEqual([bob.get(url).status_code for url in urls], [404, 404])
        self.assertIsNone(bob.get(sync).json()['id'])
