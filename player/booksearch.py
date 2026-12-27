"""Search in what the user's audiobooks say, in the words of their EPUBs: a
transcript is only what a computer heard. For the tracks that are lined up with
a book (player/readalong.py), which says when each sentence is read.
"""
import re
import time
from bisect import bisect_right
from itertools import accumulate

from .bookmarks import BookPlaces
from .booknotes import sentences_of
from .models import Ebook, EbookContent, Playlist, PlaylistItem

# Books are megabytes. The tracks of those there is no time for are searched by transcript.
MAX_SECONDS = 2
# How long after a sentence of the book began something else can be heard:
# an afterword, or another book in the same file.
READING_SECONDS = 60
# How much later than its subtitle a sentence can begin.
AHEAD_SECONDS = 10
# Characters of a hit: a sentence can be a page long.
MAX_TEXT = 200
AROUND = 80

_QUOTES = {"'": '\u2018\u2019\u02bc', '"': '\u201c\u201d'}
# Chinese and Japanese have no space after a sentence.
_NO_SPACE_AFTER = ('\u3002', '\uff01', '\uff1f', '\u300d', '\u300f', '\uff09')


def straight(text):
    for quote, others in _QUOTES.items():
        for other in others:
            text = text.replace(other, quote)
    return text


def either_quotes(query):
    """A regular expression for a plain() query in text with any quotes; None when it has none itself."""
    if not any(quote in query for quote in _QUOTES):
        return None
    pattern = re.escape(query)
    for quote, others in _QUOTES.items():
        pattern = pattern.replace(quote, f'[{quote}{others}]')
    return pattern


def plain(text):
    """What is typed and what is printed, alike: straight quotes, single spaces."""
    return ' '.join(straight(text.replace('\u00ad', '')).split())


def _printed(sentence):
    sentence = ' '.join(sentence.replace('\u00ad', '').split())
    return sentence if sentence.endswith(_NO_SPACE_AFTER) else f'{sentence} '


def _folded(text):
    """For comparing. As long as the text, so that a place in one is the same in the other."""
    text = straight(text)
    lower = text.lower()
    return lower if len(lower) == len(text) else ''.join(c.lower() if len(c.lower()) == 1 else c for c in text)


def _snippet(text, start, end):
    """A match with the words around it."""
    before, match, after = text[:start], text[start:end], text[end:].rstrip()
    if len(before) + len(match) + len(after) <= MAX_TEXT:
        return before + match + after
    if len(before) > AROUND:
        cut = before[-AROUND:]
        before = '\u2026' + (cut.split(' ', 1)[-1] if before[-AROUND - 1] != ' ' else cut)
    if len(after) > AROUND:
        cut = after[:AROUND]
        after = (cut.rsplit(' ', 1)[0] if after[AROUND] != ' ' else cut) + '\u2026'
    return before + match + after


def _matches(sentences, wanted):
    """(sentence number, the text around it) for each sentence a match starts in."""
    printed = [_printed(s) for s in sentences]
    starts = [0, *accumulate(map(len, printed))]
    folded = _folded(''.join(printed))
    at = folded.find(wanted)
    while at >= 0:
        sentence = bisect_right(starts, at) - 1
        # It can go on in the next ones.
        last = bisect_right(starts, at + len(wanted) - 1) - 1
        text = ''.join(printed[sentence:last + 1])
        yield sentence, _snippet(text, at - starts[sentence], at - starts[sentence] + len(wanted))
        at = folded.find(wanted, max(at + len(wanted), starts[sentence + 1]))


def is_read(starts, seconds):
    """Whether the book is what is heard at a time in a track; `starts`: when its sentences begin."""
    at = bisect_right(starts, seconds + AHEAD_SECONDS)
    return at > 0 and seconds - starts[at - 1] <= READING_SECONDS


def search(user, track_ids, query, limit, playlist_id=None):
    """(hits, searched): [(track id, seconds, text)] in the order they are
    read, and {track id: when the sentences begin} of the tracks whose book
    was searched. `playlist_id`: whose book goes first."""
    wanted = _folded(plain(query))
    hits, searched = [], {}
    started = time.monotonic()
    playlists = Playlist.objects.accessible_by(user)
    ebooks = Ebook.objects.filter(playlist__in=playlists, syncs__track__in=track_ids).select_related('playlist').distinct()
    # Then the user's own, as when a track is played on its own (api.track_ebook_sync).
    for ebook in sorted(ebooks, key=lambda e: (e.playlist_id != playlist_id, e.playlist.owner_id != user.id, e.id)):
        if len(hits) >= limit or time.monotonic() - started >= MAX_SECONDS:
            break
        tracks = dict(PlaylistItem.objects.filter(playlist=ebook.playlist_id).order_by('order', 'id').values_list('track_id', 'track__name'))
        places = BookPlaces(ebook, tracks, [])
        here = (places.cues.keys() & track_ids) - searched.keys()
        if not here:
            continue
        data = EbookContent.objects.filter(pk=ebook.pk).values_list('data', flat=True).first()
        if data is None:  # deleted meanwhile
            continue
        places.chapters = data['chapters']
        searched.update((track_id, [start for _, start in places.cues[track_id]]) for track_id in here)
        found = set()
        for sentence, text in _matches(sentences_of(data), wanted):
            place = places.audio_at(sentence)
            if place[0] not in here or place in found:
                continue
            found.add(place)
            hits.append((*place, text))
            if len(hits) >= limit:
                break
    return hits, searched
