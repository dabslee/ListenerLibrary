"""The home feed (GET /api/home/), the audiobook type, list filters by type,
and marking tracks as played."""
from datetime import timedelta

from django.utils import timezone

from player.api import MAX_PER_PAGE
from player.models import Playlist, PlaylistItem, PodcastProgress, Track, UserPlaybackState, UserTrackLastPlayed

from .utils import ApiTestCase, ms


class LibraryCase(ApiTestCase):
    def setUp(self):
        self.user = self.make_user('me')
        self.other = self.make_user('other')
        self.now = timezone.now()
        self.client.force_login(self.user)

    def track(self, name, type='song', owner=None, duration=600, **kwargs):
        return self.make_track(owner or self.user, name, type=type, duration=duration, **kwargs)

    def playlist(self, name, tracks, owner=None):
        playlist = Playlist.objects.create(owner=owner or self.user, name=name)
        for order, track in enumerate(tracks):
            PlaylistItem.objects.create(playlist=playlist, track=track, order=order)
        return playlist

    def listened(self, track, hours_ago, position=None, user=None):
        user = user or self.user
        when = self.now - timedelta(hours=hours_ago)
        UserTrackLastPlayed.objects.create(user=user, track=track, last_played=when)
        if position is not None:
            PodcastProgress.objects.create(user=user, track=track, position=position, recorded_at=when)

    def get(self, path='/api/home/', **params):
        response = self.client.get(path, params)
        self.assertEqual(response.status_code, 200, response.content)
        return response.json()


class HomeTest(LibraryCase):
    def test_a_chapter_in_another_playlist_too_stays_with_its_book(self):
        chapters = [self.track(f'Chapter {i}', type='audiobook') for i in range(1, 5)]
        self.playlist('Favorites', [self.track('Song'), chapters[2]])
        self.playlist('Best chapter', [chapters[2]])
        book = self.playlist('Book', chapters)
        self.listened(chapters[2], 1, position=600)
        entry = self.client.get('/api/home/').json()['continue_listening'][0]
        self.assertEqual(entry['playlist']['id'], book.id)
        self.assertEqual(entry['book']['chapter'], 4)

    def test_a_long_book_does_not_hide_what_was_played_before_it(self):
        chapters = [self.track(f'Chapter {i}', type='audiobook') for i in range(130)]
        self.playlist('Long book', chapters)
        for i, chapter in enumerate(chapters):
            self.listened(chapter, 200 - i, position=600)
        episode = self.track('Episode', type='podcast')
        self.listened(episode, 500, position=100)
        entries = self.client.get('/api/home/').json()['continue_listening']
        self.assertEqual([e['track']['id'] for e in entries], [episode.id])

    def test_a_book_skips_chapters_marked_as_played_but_can_be_heard_again(self):
        chapters = [self.track(f'Chapter {i}', type='audiobook') for i in range(1, 5)]
        self.playlist('Book', chapters)
        self.listened(chapters[0], 1, position=600)
        for marked in chapters[1:3]:
            PodcastProgress.objects.create(user=self.user, track=marked, position=600, recorded_at=self.now)

        def chapter():
            return self.client.get('/api/home/').json()['continue_listening'][0]['book']['chapter']

        self.assertEqual(chapter(), 4)
        UserTrackLastPlayed.objects.create(user=self.user, track=chapters[1], last_played=self.now - timedelta(days=90))
        self.assertEqual(chapter(), 2)

    def test_requires_login(self):
        self.client.logout()
        self.assertEqual(self.client.get('/api/home/').status_code, 401)

    def test_empty_library(self):
        self.assertEqual(set(map(len, self.get().values())), {0})

    def test_continue_listening_is_in_progress_only_and_newest_first(self):
        old, new = self.track('Old', 'podcast'), self.track('New', 'podcast')
        done, unopened = self.track('Done', 'podcast'), self.track('Unopened', 'podcast')
        self.listened(old, 10, 100)
        self.listened(new, 1, 200)
        self.listened(done, 2, 595)
        self.listened(unopened, 3, 0)
        self.listened(self.track('Song'), 0)
        # Another user's later play of the same track doesn't reorder it.
        self.listened(old, 0, 50, user=self.other)

        entries = self.get()['continue_listening']
        self.assertEqual([e['track']['name'] for e in entries], ['New', 'Old'])
        self.assertEqual(entries[0]['track']['position'], 200)
        self.assertIsNone(entries[0]['playlist'])
        self.assertIsNone(entries[0]['book'])

    def test_a_book_is_one_entry_at_its_latest_chapter(self):
        chapters = [self.track(f'Chapter {i}', 'audiobook') for i in range(1, 5)]
        book = self.playlist('Book', chapters)
        self.listened(chapters[0], 5, 600)
        self.listened(chapters[1], 1, 150)
        self.listened(chapters[2], 3, 20)

        (entry,) = self.get()['continue_listening']
        self.assertEqual(entry['playlist'], {'id': book.id, 'name': 'Book'})
        self.assertEqual(entry['track']['id'], chapters[1].id)
        self.assertEqual(entry['book'], {'chapter': 2, 'chapter_count': 4, 'elapsed': 750, 'duration': 2400})

    def test_a_finished_chapter_moves_on_and_a_finished_book_is_left_out(self):
        chapters = [self.track(f'Chapter {i}', 'audiobook') for i in range(1, 3)]
        self.playlist('Book', chapters)
        self.listened(chapters[0], 1, 600)
        (entry,) = self.get()['continue_listening']
        self.assertEqual(entry['track']['id'], chapters[1].id)
        self.assertEqual(entry['book'], {'chapter': 2, 'chapter_count': 2, 'elapsed': 600, 'duration': 1200})

        self.listened(chapters[1], 0, 598)
        self.assertEqual(self.get()['continue_listening'], [])

    def test_other_tracks_in_a_books_playlist_are_not_chapters(self):
        chapter, song = self.track('Chapter', 'audiobook'), self.track('Song')
        self.playlist('Mixed', [song, chapter, self.track('Another')])
        self.listened(chapter, 1, 150)
        (entry,) = self.get()['continue_listening']
        self.assertEqual(entry['book'], {'chapter': 1, 'chapter_count': 1, 'elapsed': 150, 'duration': 600})

        PodcastProgress.objects.update(position=600)
        self.assertEqual(self.get()['continue_listening'], [])

    def test_an_episode_marked_as_played_is_not_new(self):
        episode = self.track('Episode', 'podcast')

        def mark(position):
            self.post_json('/api/playback/', {'track_id': episode.id, 'position': position, 'podcast_only': True, 'mark_only': True})
            return [t['name'] for t in self.get()['new_episodes']]

        self.assertEqual(mark(600), [])
        self.assertEqual(mark(0), ['Episode'])

    def test_only_reachable_tracks_and_playlists(self):
        shared, hidden = (self.track(n, 'podcast', owner=self.other) for n in ('Shared', 'Hidden'))
        playlist = self.playlist('Theirs', [shared], owner=self.other)
        playlist.accessors.add(self.user)
        self.playlist('Private', [shared, hidden], owner=self.other)
        self.listened(shared, 1, 100)
        self.listened(hidden, 1, 100)
        data = self.get()
        (entry,) = data['continue_listening']
        self.assertEqual((entry['track']['name'], entry['playlist']['name']), ('Shared', 'Theirs'))
        self.assertEqual([p['name'] for p in data['new_playlists']], ['Theirs'])
        self.assertEqual([p['name'] for p in data['recent_playlists']], ['Theirs'])

    def test_shelves(self):
        first, second, unplayed = self.track('First'), self.track('Second'), self.track('Unplayed')
        self.listened(first, 5)
        self.listened(second, 1)
        self.listened(first, 0, user=self.other)
        heard, fresh = self.track('Heard', 'podcast'), self.track('Fresh', 'podcast')
        self.listened(heard, 2, 10)
        self.playlist('Mix', [first, unplayed])
        self.playlist('Untouched', [unplayed])
        self.playlist('Novel', [self.track('Ch', 'audiobook')])

        data = self.get()
        self.assertEqual([t['name'] for t in data['recent_songs']], ['Second', 'First'])
        self.assertEqual([t['name'] for t in data['new_episodes']], ['Fresh'])
        self.assertEqual([p['name'] for p in data['recent_playlists']], ['Mix'])
        self.assertEqual([p['name'] for p in data['new_playlists']], ['Novel', 'Untouched', 'Mix'])
        self.assertEqual([p['name'] for p in data['audiobooks']], ['Novel'])


class KindTest(LibraryCase):
    def test_summary_kind_and_artist(self):
        song, episode = self.track('S', artist='A'), self.track('E', 'podcast', artist='B')
        chapter = self.track('C', 'audiobook', artist='A')
        cases = [([song], 'song', 'A'), ([chapter], 'audiobook', 'A'), ([song, episode], 'mixed', None),
                 ([song, chapter], 'mixed', 'A'), ([], None, None)]
        for tracks, kind, artist in cases:
            playlist = self.playlist('P', tracks)
            for summary in (self.get(f'/api/playlists/{playlist.id}/'),
                            next(p for p in self.get('/api/playlists/') if p['id'] == playlist.id)):
                self.assertEqual((summary['kind'], summary['artist']), (kind, artist))
                self.assertEqual(summary['track_count'], len(tracks))

    def test_filters_by_type(self):
        song, episode = self.track('S'), self.track('E', 'podcast')
        self.playlist('Songs', [song])
        self.playlist('Both', [song, episode])
        self.assertEqual([t['name'] for t in self.get('/api/tracks/', type='podcast')['results']], ['E'])
        names = [p['name'] for p in self.get('/api/playlists/', paged=1, kind='podcast')['results']]
        self.assertEqual(names, ['Both'])
        self.assertEqual(self.client.get('/api/tracks/', {'type': 'nope'}).status_code, 400)
        self.assertEqual(self.client.get('/api/playlists/', {'paged': 1, 'kind': 'nope'}).status_code, 400)

    def test_per_page(self):
        for i in range(12):
            self.track(f'T{i:02d}')
        self.assertEqual(len(self.get('/api/tracks/')['results']), 10)
        self.assertEqual(len(self.get('/api/tracks/', per_page=12)['results']), 12)
        self.assertEqual(len(self.get('/api/tracks/', per_page=0)['results']), 1)
        self.assertEqual(len(self.get('/api/tracks/', per_page='x')['results']), 10)
        self.assertEqual(self.get('/api/tracks/', per_page=10 ** 9)['num_pages'], 1)
        self.assertLessEqual(MAX_PER_PAGE, 100)

    def test_retyping_a_playlist(self):
        tracks = [self.track('1', 'podcast'), self.track('2', 'podcast')]
        outside = self.track('3', 'podcast')
        playlist = self.playlist('Book', tracks)
        updated = Track.objects.get(pk=tracks[0].pk).updated_at
        response = self.client.post(f'/api/playlists/{playlist.id}/', {'track_type': 'audiobook'})
        self.assertEqual(response.json()['playlist']['kind'], 'audiobook')
        self.assertEqual(Track.objects.get(pk=tracks[0].pk).updated_at, updated)
        self.assertEqual(Track.objects.get(pk=outside.pk).type, 'podcast')
        response = self.client.post(f'/api/playlists/{playlist.id}/', {'track_type': 'nope'})
        self.assertEqual(response.status_code, 400)


class AudiobookProgressTest(LibraryCase):
    def test_audiobooks_remember_their_position(self):
        chapter = self.track('Ch', 'audiobook')
        response = self.post_json('/api/playback/', {'track_id': chapter.id, 'position': 42, 'recorded_at': ms(self.now)})
        self.assertTrue(response.json()['applied_podcast'])
        self.assertEqual(self.get(f'/api/tracks/{chapter.id}/')['track']['position'], 42)

    def test_marking_as_played_does_not_count_as_listening(self):
        episode = self.track('Ep', 'podcast')
        body = {'track_id': episode.id, 'position': 600, 'podcast_only': True, 'mark_only': True}
        self.assertEqual(self.post_json('/api/playback/', body).status_code, 200)
        self.assertEqual(PodcastProgress.objects.get().position, 600)
        self.assertFalse(UserTrackLastPlayed.objects.exists())
        self.assertFalse(UserPlaybackState.objects.exists())
        # Only together with podcast_only: a real report always counts.
        self.post_json('/api/playback/', {'track_id': episode.id, 'position': 5, 'mark_only': True})
        self.assertTrue(UserTrackLastPlayed.objects.exists())
