from datetime import timedelta

from django.db import IntegrityError, connection, transaction
from django.test import Client
from django.test.utils import CaptureQueriesContext
from django.utils import timezone

from player.friends import LISTENING_WINDOW, MAX_REQUESTS
from player.models import (
    Friendship, Playlist, PlaylistItem, PodcastProgress, UserPlaybackState, UserProfile, UserTrackLastPlayed,
)
from player.serializers import avatar_color

from .utils import ApiTestCase


class FriendsTestCase(ApiTestCase):
    def setUp(self):
        self.ann = self.make_user('ann')
        self.bob = self.make_user('bob')
        self.cat = self.make_user('cat')

    def as_user(self, user):
        client = Client()
        client.force_login(user)
        return client

    def befriend(self, a, b):
        return Friendship.objects.create(from_user=a, to_user=b, accepted_at=timezone.now())

    def overview(self, user):
        response = self.as_user(user).get('/api/friends/')
        self.assertEqual(response.status_code, 200)
        return response.json()

    def ask(self, user, username):
        return self.post_json('/api/friends/requests/', {'username': username}, client=self.as_user(user))

    def names(self, rows):
        return [row.get('username') or row['user']['username'] for row in rows]


class FriendRequestTest(FriendsTestCase):
    def test_needs_a_login(self):
        for method, url in (
            ('get', '/api/friends/'), ('post', '/api/friends/requests/'), ('post', '/api/friends/requests/1/'),
            ('delete', '/api/friends/1/'), ('get', '/api/playlists/1/shares/'), ('put', '/api/playlists/1/shares/1/'),
            ('get', '/api/playlists/1/friends/'), ('put', '/api/playlists/1/friends/'),
            ('put', '/api/profile/privacy/'),
        ):
            self.assertEqual(getattr(self.client, method)(url).status_code, 401, url)

    def test_ask_and_accept(self):
        response = self.ask(self.ann, ' bob ')
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()['status'], 'requested')
        self.assertEqual(response.json()['username'], 'bob')
        self.assertEqual(self.names(self.overview(self.ann)['outgoing']), ['bob'])
        bobs = self.overview(self.bob)
        self.assertEqual(self.names(bobs['incoming']), ['ann'])
        self.assertEqual((bobs['friends'], bobs['outgoing']), ([], []))

        url = f"/api/friends/requests/{bobs['incoming'][0]['id']}/"
        # Not by the one who asked, nor by someone else.
        self.assertEqual(self.as_user(self.ann).post(url).status_code, 404)
        self.assertEqual(self.as_user(self.cat).post(url).status_code, 404)
        self.assertEqual(self.as_user(self.bob).post(url).status_code, 200)
        self.assertEqual(self.as_user(self.bob).post(url).status_code, 404)
        for user, other in ((self.ann, 'bob'), (self.bob, 'ann')):
            data = self.overview(user)
            self.assertEqual(self.names(data['friends']), [other])
            self.assertEqual((data['incoming'], data['outgoing']), ([], []))
        self.assertEqual(self.overview(self.cat)['friends'], [])

    def test_decline_and_withdraw(self):
        for user in (self.bob, self.ann):
            self.ask(self.ann, 'bob')
            url = f'/api/friends/requests/{Friendship.objects.get().id}/'
            self.assertEqual(self.as_user(self.cat).delete(url).status_code, 404)
            self.assertEqual(self.as_user(user).delete(url).status_code, 200)
            self.assertFalse(Friendship.objects.exists())

    def test_an_accepted_request_cannot_be_dropped(self):
        row = self.befriend(self.ann, self.bob)
        self.assertEqual(self.as_user(self.ann).delete(f'/api/friends/requests/{row.id}/').status_code, 404)
        self.assertTrue(Friendship.objects.exists())

    def test_asking_who_asked_accepts(self):
        self.ask(self.ann, 'bob')
        self.assertEqual(self.ask(self.bob, 'ann').json()['status'], 'accepted')
        self.assertEqual(self.names(self.overview(self.ann)['friends']), ['bob'])
        self.assertEqual(Friendship.objects.count(), 1)

    def test_refusals(self):
        self.ask(self.ann, 'bob')
        self.befriend(self.ann, self.cat)
        self.make_user('gone')
        type(self.ann).objects.filter(username='gone').update(is_active=False)
        for username, message in (
            ('', 'Enter a username.'),
            (['bob'], 'Enter a username.'),
            ('nobody', 'There is no user named "nobody".'),
            ('gone', 'There is no user named "gone".'),
            ('ann', "That's you."),
            ('bob', 'You have already asked bob.'),
            ('cat', 'You and cat are already friends.'),
        ):
            response = self.ask(self.ann, username)
            self.assertEqual(response.status_code, 400)
            self.assertEqual(response.json()['errors']['username'], [message])
        self.assertEqual(Friendship.objects.count(), 2)

    def test_finds_a_name_in_other_capitals_unless_ambiguous(self):
        self.assertEqual(self.ask(self.ann, 'BOB').json()['username'], 'bob')
        self.make_user('Cat')
        self.assertEqual(self.ask(self.ann, 'CAT').status_code, 400)
        self.assertEqual(self.ask(self.ann, 'Cat').json()['username'], 'Cat')

    def test_finds_a_name_typed_in_another_unicode_form(self):
        self.make_user('jos\u00e9')
        self.assertEqual(self.ask(self.ann, 'jose\u0301').json()['username'], 'jos\u00e9')

    def test_a_name_the_database_cannot_take(self):
        for username in ('a\0b', 'a\ud800'):
            self.assertEqual(self.ask(self.ann, username).status_code, 400)

    def test_who_was_asked_does_not_show_their_picture_yet(self):
        for user in (self.ann, self.bob):
            type(user.userprofile).objects.filter(user=user).update(avatar=f'avatars/{user.username}.webp')
        self.ask(self.ann, 'bob')
        self.assertIsNone(self.overview(self.ann)['outgoing'][0]['user']['avatar_url'])
        self.assertEqual(self.overview(self.bob)['incoming'][0]['user']['avatar_url'], '/media/avatars/ann.webp')
        self.ask(self.bob, 'ann')
        self.assertEqual(self.overview(self.ann)['friends'][0]['avatar_url'], '/media/avatars/bob.webp')

    def test_limit_on_waiting_requests(self):
        for i in range(MAX_REQUESTS):
            Friendship.objects.create(from_user=self.ann, to_user=self.make_user(f'u{i}'))
        self.assertEqual(self.ask(self.ann, 'bob').status_code, 400)
        # Those made by others don't count.
        self.assertEqual(self.ask(self.bob, 'u1').status_code, 201)

    def test_one_row_for_a_pair(self):
        self.befriend(self.ann, self.bob)
        for pair in ((self.bob, self.ann), (self.cat, self.cat)):
            with self.assertRaises(IntegrityError), transaction.atomic():
                self.befriend(*pair)


class ListeningTest(FriendsTestCase):
    def setUp(self):
        super().setUp()
        self.befriend(self.ann, self.bob)
        self.track = self.make_track(self.bob, 'Yesterday', artist='The Beatles')

    def play(self, track=None, **fields):
        UserPlaybackState.objects.update_or_create(user=self.bob, defaults={
            'track': track or self.track, 'is_playing': True, 'recorded_at': timezone.now(), 'playlist': None, **fields,
        })

    def bob_seen_by_ann(self):
        [friend] = self.overview(self.ann)['friends']
        return friend

    def test_listening_paused_and_gone_quiet(self):
        self.assertEqual(self.bob_seen_by_ann()['status'], 'idle')
        self.play()
        friend = self.bob_seen_by_ann()
        self.assertEqual(friend['status'], 'listening')
        self.assertEqual(friend['listening'], {
            'name': 'Yesterday', 'artist': 'The Beatles', 'type': 'song', 'book': None, 'image_url': None, 'playlist_id': None,
        })
        for change in (
            {'is_playing': False},
            {'recorded_at': timezone.now() - LISTENING_WINDOW - timedelta(seconds=1)},
        ):
            self.play(**change)
            friend = self.bob_seen_by_ann()
            self.assertEqual((friend['status'], friend['listening']), ('idle', None))

    def test_a_real_playback_report_shows(self):
        self.post_json('/api/playback/', {
            'track_id': self.track.id, 'position': 3, 'is_playing': True, 'device_id': 'd', 'device_name': "Bob's phone",
        }, client=self.as_user(self.bob))
        self.assertEqual(self.bob_seen_by_ann()['status'], 'listening')

    def test_deleted_track(self):
        self.play()
        self.track.delete()
        self.assertEqual(self.bob_seen_by_ann()['status'], 'idle')

    def test_only_friends_see_it(self):
        self.play()
        Friendship.objects.create(from_user=self.cat, to_user=self.bob)
        data = self.overview(self.cat)
        self.assertEqual(data['friends'], [])
        self.assertEqual(set(data['outgoing'][0]['user']), {'id', 'username', 'avatar_url', 'avatar_color'})

    def test_private(self):
        self.play()
        client = self.as_user(self.bob)
        response = client.put('/api/profile/privacy/', {'share_listening': False}, content_type='application/json')
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()['user']['share_listening'])
        self.assertFalse(client.get('/api/session/').json()['user']['share_listening'])
        friend = self.bob_seen_by_ann()
        self.assertEqual((friend['status'], friend['listening']), ('private', None))
        # The same when nothing is playing, so it doesn't give that away.
        self.play(is_playing=False)
        self.assertEqual(self.bob_seen_by_ann(), friend)
        for wrong in ({}, {'share_listening': 'no'}, {'share_listening': True, 'share_progress': 1}):
            self.assertEqual(client.put('/api/profile/privacy/', wrong, content_type='application/json').status_code, 400)

    def test_names_the_book_but_no_other_playlist(self):
        chapter = self.make_track(self.bob, 'Chapter 5', type='audiobook')
        playlist = Playlist.objects.create(name='Emma', owner=self.bob, image='playlist_images/emma.webp')
        PlaylistItem.objects.create(playlist=playlist, track=chapter, order=0)
        PlaylistItem.objects.create(playlist=playlist, track=self.make_track(self.bob, type='audiobook'), order=2)
        self.play(chapter, playlist=playlist)
        listening = self.bob_seen_by_ann()['listening']
        self.assertEqual((listening['name'], listening['book']), ('Chapter 5', 'Emma'))
        self.assertEqual(listening['image_url'], '/media/playlist_images/emma.webp')
        self.assertIsNone(listening['playlist_id'])

        playlist.accessors.add(self.ann)
        self.assertEqual(self.bob_seen_by_ann()['listening']['playlist_id'], playlist.id)

        playlist.accessors.clear()
        PlaylistItem.objects.create(playlist=playlist, track=self.track, order=1)
        for track in (chapter, self.track):
            self.play(track, playlist=playlist)
            listening = self.bob_seen_by_ann()['listening']
            self.assertEqual((listening['book'], listening['image_url']), (None, None))

    def test_does_not_name_a_collection_of_books(self):
        """Whole books by different authors: its name is the friend's own business."""
        playlist = Playlist.objects.create(name='For the divorce', owner=self.bob)
        books = [self.make_track(self.bob, f'Book {i}', type='audiobook', artist=f'Author {i}') for i in range(2)]
        for i, book in enumerate(books):
            PlaylistItem.objects.create(playlist=playlist, track=book, order=i)
        self.play(books[0], playlist=playlist)
        self.assertIsNone(self.bob_seen_by_ann()['listening']['book'])
        playlist.accessors.add(self.ann)
        self.assertEqual(self.bob_seen_by_ann()['listening']['book'], 'For the divorce')

    def test_a_friend_without_a_profile(self):
        self.play()
        UserProfile.objects.filter(user=self.bob).delete()
        self.assertEqual(self.bob_seen_by_ann()['status'], 'private')

    def test_queries_do_not_grow_with_friends(self):
        playlist = Playlist.objects.create(name='Mix', owner=self.bob)
        self.play(playlist=playlist)
        client = self.as_user(self.ann)
        with CaptureQueriesContext(connection) as few:
            client.get('/api/friends/')
        for i in range(5):
            friend = self.make_user(f'f{i}')
            self.befriend(friend, self.ann)
            Friendship.objects.create(from_user=self.make_user(f'g{i}'), to_user=self.ann)
            UserPlaybackState.objects.create(user=friend, track=self.track, playlist=playlist, is_playing=True)
        with self.assertNumQueries(len(few)):
            client.get('/api/friends/')


class PlaylistShareTest(FriendsTestCase):
    def setUp(self):
        super().setUp()
        self.befriend(self.bob, self.ann)
        self.track = self.make_track(self.ann)
        self.playlist = Playlist.objects.create(name='Mix', owner=self.ann)
        PlaylistItem.objects.create(playlist=self.playlist, track=self.track, order=0)
        self.url = f'/api/playlists/{self.playlist.id}/shares/'

    def can_open(self, user):
        client = self.as_user(user)
        opened = client.get(f'/api/playlists/{self.playlist.id}/').status_code == 200
        response = client.get(f'/track/{self.track.id}/stream/')
        if response.status_code == 200:
            b''.join(response.streaming_content)
        self.assertEqual(opened, response.status_code == 200)
        return opened

    def test_share_and_stop(self):
        owner = self.as_user(self.ann)
        self.assertFalse(self.can_open(self.bob))
        for _ in range(2):  # twice is harmless
            self.assertEqual(owner.put(f'{self.url}{self.bob.id}/').status_code, 200)
        self.assertTrue(self.can_open(self.bob))
        self.assertEqual(owner.get(self.url).json()['people'], [
            {'id': self.bob.id, 'username': 'bob', 'avatar_url': None, 'avatar_color': avatar_color(self.bob), 'is_friend': True, 'has_access': True},
        ])
        for _ in range(2):
            self.assertEqual(owner.delete(f'{self.url}{self.bob.id}/').status_code, 200)
        self.assertFalse(self.can_open(self.bob))
        self.assertFalse(owner.get(self.url).json()['people'][0]['has_access'])

    def test_only_with_friends(self):
        Friendship.objects.create(from_user=self.cat, to_user=self.ann)  # not accepted
        for user_id in (self.cat.id, self.ann.id, 99999):
            self.assertEqual(self.as_user(self.ann).put(f'{self.url}{user_id}/').status_code, 400)
        self.assertFalse(self.playlist.accessors.exists())

    def test_only_by_the_owner(self):
        self.playlist.accessors.add(self.bob)
        self.befriend(self.bob, self.cat)
        client = self.as_user(self.bob)
        self.assertEqual(client.get(self.url).status_code, 404)
        self.assertEqual(client.put(f'{self.url}{self.cat.id}/').status_code, 404)
        self.playlist.accessors.add(self.cat)
        self.assertEqual(client.delete(f'{self.url}{self.cat.id}/').status_code, 404)
        self.assertTrue(self.can_open(self.cat))

    def test_someone_can_remove_a_playlist_shared_with_them(self):
        self.playlist.accessors.add(self.bob, self.cat)
        client = self.as_user(self.bob)
        self.assertEqual(client.delete(f'{self.url}{self.bob.id}/').status_code, 200)
        self.assertEqual(client.delete(f'{self.url}{self.bob.id}/').status_code, 404)
        self.assertFalse(self.can_open(self.bob))
        self.assertTrue(self.can_open(self.cat))

    def test_who_the_admin_gave_access_is_listed_and_can_be_removed(self):
        self.playlist.accessors.add(self.cat)
        owner = self.as_user(self.ann)
        people = {p['username']: (p['is_friend'], p['has_access']) for p in owner.get(self.url).json()['people']}
        self.assertEqual(people, {'bob': (True, False), 'cat': (False, True)})
        self.assertEqual(owner.delete(f'{self.url}{self.cat.id}/').status_code, 200)
        self.assertFalse(self.can_open(self.cat))

    def test_ending_a_friendship_unshares_both_ways(self):
        theirs = Playlist.objects.create(name='Theirs', owner=self.bob)
        other = Playlist.objects.create(name='Other', owner=self.cat)
        self.playlist.accessors.add(self.bob, self.cat)
        theirs.accessors.add(self.ann)
        other.accessors.add(self.ann)
        client = self.as_user(self.ann)
        self.assertEqual(client.delete(f'/api/friends/{self.cat.id}/').status_code, 404)
        self.assertEqual(client.delete(f'/api/friends/{self.bob.id}/').status_code, 200)
        self.assertEqual(client.delete(f'/api/friends/{self.bob.id}/').status_code, 404)
        self.assertEqual(self.overview(self.bob)['friends'], [])
        self.assertEqual(list(self.playlist.accessors.all()), [self.cat])
        self.assertFalse(theirs.accessors.exists())
        self.assertEqual(list(other.accessors.all()), [self.ann])

    def test_a_request_is_not_a_friendship_to_end(self):
        Friendship.objects.create(from_user=self.ann, to_user=self.cat)
        self.assertEqual(self.as_user(self.ann).delete(f'/api/friends/{self.cat.id}/').status_code, 404)

    def test_list_by_when_shared(self):
        newer = Playlist.objects.create(name='Newer', owner=self.ann)
        Playlist.objects.create(name='Own', owner=self.bob)
        newer.accessors.add(self.bob)
        self.playlist.accessors.add(self.cat, self.bob)
        client = self.as_user(self.bob)
        for query, names in (('owner=shared&', ['Mix', 'Newer']), ('', ['Mix', 'Newer', 'Own'])):
            results = client.get(f'/api/playlists/?paged=1&{query}sort=last_shared').json()['results']
            self.assertEqual([p['name'] for p in results], names)


class BookPlacesTest(FriendsTestCase):
    """Where friends are in an audiobook they share."""

    def setUp(self):
        super().setUp()
        self.befriend(self.ann, self.bob)
        self.book = Playlist.objects.create(name='Emma', owner=self.ann)
        self.book.accessors.add(self.bob, self.cat)  # cat isn't ann's friend
        self.chapters = [self.make_track(self.ann, f'Chapter {i + 1}', type='audiobook', duration=100) for i in range(4)]
        for i, chapter in enumerate(self.chapters):
            PlaylistItem.objects.create(playlist=self.book, track=chapter, order=i)
        self.url = f'/api/playlists/{self.book.id}/friends/'

    def places(self, user):
        response = self.as_user(user).get(self.url)
        self.assertEqual(response.status_code, 200)
        return response.json()['people']

    def report(self, user, chapter, position, **fields):
        response = self.post_json('/api/playback/', {
            'track_id': self.chapters[chapter].id, 'position': position, 'playlist_id': self.book.id, **fields,
        }, client=self.as_user(user))
        self.assertEqual(response.status_code, 200)

    def test_where_they_are_without_playing(self):
        [bob] = self.places(self.ann)
        self.assertEqual(bob, {
            'id': self.bob.id, 'username': 'bob', 'avatar_url': None, 'avatar_color': avatar_color(self.bob), 'status': 'not_started',
            'chapter': None, 'chapter_count': 4, 'track_id': None, 'position': 0, 'elapsed': 0, 'duration': 400,
        })
        self.report(self.bob, 0, 100)
        self.report(self.bob, 1, 30, is_playing=False)
        # Listening to something else since.
        self.post_json('/api/playback/', {'track_id': self.make_track(self.bob).id, 'position': 1}, client=self.as_user(self.bob))
        [bob] = self.places(self.ann)
        self.assertEqual((bob['status'], bob['chapter'], bob['elapsed']), ('started', 2, 130))
        self.assertEqual((bob['track_id'], bob['position']), (self.chapters[1].id, 30))

    def test_after_a_finished_chapter_and_the_whole_book(self):
        self.report(self.bob, 1, 99)
        [bob] = self.places(self.ann)
        self.assertEqual((bob['status'], bob['chapter'], bob['elapsed']), ('started', 3, 200))
        self.assertEqual((bob['track_id'], bob['position']), (self.chapters[2].id, 0))
        self.report(self.bob, 3, 100)
        [bob] = self.places(self.ann)
        self.assertEqual((bob['status'], bob['chapter'], bob['elapsed']), ('finished', None, 400))

    def test_accessors_see_the_owner_and_each_other_only_as_friends(self):
        self.report(self.ann, 2, 50)
        self.assertEqual([(p['username'], p['chapter']) for p in self.places(self.bob)], [('ann', 3)])
        self.assertEqual(self.places(self.cat), [])
        self.befriend(self.cat, self.bob)
        self.assertEqual([p['username'] for p in self.places(self.bob)], ['ann', 'cat'])

    def test_can_be_hidden_by_each_who_sees_them(self):
        self.report(self.ann, 2, 50)
        self.report(self.bob, 1, 30)

        def put(user, shown):
            return self.as_user(user).put(self.url, {'shown': shown}, content_type='application/json')
        self.assertIs(self.as_user(self.ann).get(self.url).json()['shown'], True)
        for _ in range(2):
            self.assertEqual(put(self.ann, False).json(), {'shown': False, 'people': []})
        self.assertEqual(self.as_user(self.ann).get(self.url).json(), {'shown': False, 'people': []})
        # Only for them, and only in this one.
        self.assertEqual([p['username'] for p in self.places(self.bob)], ['ann'])
        other = Playlist.objects.create(name='Other', owner=self.ann)
        self.assertIs(self.as_user(self.ann).get(f'/api/playlists/{other.id}/friends/').json()['shown'], True)
        self.assertEqual([p['username'] for p in put(self.ann, True).json()['people']], ['bob'])
        self.assertEqual([p['username'] for p in self.places(self.ann)], ['bob'])
        self.assertEqual(put(self.ann, 'no').status_code, 400)
        self.assertEqual(put(self.make_user('stranger'), False).status_code, 404)

    def test_not_of_friends_who_cannot_open_it(self):
        self.report(self.bob, 1, 30)
        self.book.accessors.remove(self.bob)
        self.assertEqual(self.places(self.ann), [])
        self.assertEqual(self.as_user(self.bob).get(self.url).status_code, 404)

    def test_private(self):
        self.report(self.bob, 1, 30)
        client = self.as_user(self.bob)
        response = client.put('/api/profile/privacy/', {'share_progress': False}, content_type='application/json')
        self.assertEqual(response.status_code, 200)
        # Each setting is its own.
        user = response.json()['user']
        self.assertEqual((user['share_listening'], user['share_progress']), (True, False))
        [bob] = self.places(self.ann)
        self.assertEqual((bob['status'], bob['chapter'], bob['elapsed']), ('private', None, 0))
        # The same whether they started it or not.
        PodcastProgress.objects.all().delete()
        UserTrackLastPlayed.objects.all().delete()
        self.assertEqual(self.places(self.ann), [bob])

    def test_only_audiobooks(self):
        self.report(self.bob, 1, 30)
        PlaylistItem.objects.create(playlist=self.book, track=self.make_track(self.ann), order=9)
        self.assertEqual(self.places(self.ann), [])
        PlaylistItem.objects.all().delete()
        self.assertEqual(self.places(self.ann), [])

    def test_queries_do_not_grow_with_friends(self):
        client = self.as_user(self.ann)
        with CaptureQueriesContext(connection) as few:
            client.get(self.url)
        queries = len(few)  # the log is emptied by the next request
        for i in range(4):
            friend = self.make_user(f'f{i}')
            self.befriend(friend, self.ann)
            self.book.accessors.add(friend)
            self.report(friend, i, 20)
        with self.assertNumQueries(queries):
            people = client.get(self.url).json()['people']
        self.assertEqual([p['username'] for p in people], ['f3', 'f2', 'f1', 'f0', 'bob'])
