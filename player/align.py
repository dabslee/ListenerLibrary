"""Finds when each sentence of a book is read aloud.

A transcript says what was heard and when, a few seconds at a time and with
mistakes ("Mr. Darcy" as "Mr. Darcey"); the book has the right words and no
times. Three words in a row that both have are nearly always the same place in
both, so those are the fixed points, and the words between them are timed by
interpolating.

Each track is looked for in the whole book on its own. So the tracks can be
lined up in any order, as their transcripts get done, and it doesn't matter
whether a track is a chapter, half of one or the entire book. What the
narrator adds (credits) or leaves out (an abridged book) is left without times.
"""
import re
import unicodedata
from bisect import bisect_left, bisect_right
from collections import defaultdict
from difflib import SequenceMatcher

# Scripts written without spaces: every character counts as a word.
WORD = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]|[^\W_\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]+(?:['’][^\W_]+)*")
# Speech recognition writes "Chapter 7" where the book has "Chapter Seven".
NUMBERS = {
    word: str(value) for value, word in [
        *enumerate(
            'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen '
            'seventeen eighteen nineteen twenty'.split()
        ),
        (30, 'thirty'), (40, 'forty'), (50, 'fifty'), (60, 'sixty'), (70, 'seventy'), (80, 'eighty'), (90, 'ninety'),
    ]
}

NGRAM = 3
# A phrase the book has more often than this says little about the place.
MAX_OCCURRENCES = 12
# Where the book and the audio move on by amounts this different (in words),
# one of them has something the other doesn't.
MAX_DRIFT = 40
# A stretch with fewer matches than this is a coincidence.
MIN_RUN = 8
# A track that has less than this share of its words in the book isn't from it.
MIN_COVERAGE = 0.25
# Unmatched words between two fixed points are compared one by one up to this many.
MAX_GAP = 60
# How many words before the first fixed point (after the last) are still taken
# to be read, when the track has words there too.
EDGE_WORDS = 15


def words_of(text):
    out = []
    # Soft hyphens only say where a word may be broken.
    for word in WORD.findall(text.replace('\u00ad', '')):
        word = unicodedata.normalize('NFKD', word.lower())
        word = ''.join(ch for ch in word if ch.isalnum())
        if word:
            out.append(NUMBERS.get(word, word))
    return out


class BookIndex:
    """A book's words, and which sentence each is in."""

    def __init__(self, content):
        self.words = []
        self.sentences = []  # sentence number of each word
        self.chapters = []  # where each chapter starts
        chapters = set(content['chapters'])
        for document in content['documents']:
            for number, sentence in enumerate(document['sentences'], document['first']):
                if number in chapters:
                    self.chapters.append(len(self.words))
                words = words_of(sentence)
                self.words += words
                self.sentences += [number] * len(words)
        self._ngrams = None

    @property
    def ngrams(self):
        """{three words: where they are}."""
        if self._ngrams is None:
            self._ngrams = _ngrams(self.words)
        return self._ngrams


def _ngrams(words):
    places = defaultdict(list)
    for i, ngram in enumerate(zip(*(words[n:] for n in range(NGRAM)))):
        places[ngram].append(i)
    return places


def _timed_words(segments):
    """The words of (start, end, text) segments, and when each starts and ends.
    Within a segment, longer words take longer."""
    words, starts, ends = [], [], []
    for start, end, text in segments:
        spoken = words_of(text)
        total = sum(len(w) + 1 for w in spoken)
        before = 0
        for word in spoken:
            words.append(word)
            starts.append(start + (end - start) * before / total)
            before += len(word) + 1
            ends.append(start + (end - start) * before / total)
    return words, starts, ends


def _longest_chain(pairs):
    """The most (spoken, book) pairs that move forward in both."""
    # Book places of one spoken word from last to first, so only one is used.
    pairs = sorted(pairs, key=lambda p: (p[0], -p[1]))
    tails, tail_index, previous = [], [], [None] * len(pairs)
    for i, (_, place) in enumerate(pairs):
        at = bisect_left(tails, place)
        previous[i] = tail_index[at - 1] if at else None
        if at == len(tails):
            tails.append(place)
            tail_index.append(i)
        else:
            tails[at] = place
            tail_index[at] = i
    chain = []
    i = tail_index[-1] if tail_index else None
    while i is not None:
        chain.append(pairs[i])
        i = previous[i]
    return chain[::-1]


def _runs(chain):
    """The chain cut where the book and the audio go apart."""
    runs = []
    for pair in chain:
        if runs:
            spoken, place = runs[-1][-1]
            if abs((pair[0] - spoken) - (pair[1] - place)) <= MAX_DRIFT:
                runs[-1].append(pair)
                continue
        runs.append([pair])
    return runs


def _region(pairs, length):
    """The part of the book, about as long as the track, with the most of
    these pairs: the same phrases elsewhere are left out."""
    places = sorted(place for _, place in pairs)
    width = int(length * 1.25) + 50
    best, best_start = 0, 0
    for i, place in enumerate(places):
        count = bisect_right(places, place + width) - i
        if count > best:
            best, best_start = count, place
    return best_start - width, best_start + 2 * width


def _fill(run, spoken, book):
    """Add the words that match one by one between the fixed points."""
    filled = [run[0]]
    for (s0, b0), (s1, b1) in zip(run, run[1:]):
        if 1 < s1 - s0 <= MAX_GAP and 1 < b1 - b0 <= MAX_GAP:
            matcher = SequenceMatcher(None, spoken[s0 + 1:s1], book[b0 + 1:b1], autojunk=False)
            for match in matcher.get_matching_blocks():
                filled += [(s0 + 1 + match.a + n, b0 + 1 + match.b + n) for n in range(match.size)]
        filled.append((s1, b1))
    return filled


def align(book, segments):
    """[[sentence number, start time], ...] in the order they are read, for
    one track's transcript: (start, end, text) segments. [] when the track
    isn't from this book."""
    spoken, starts, ends = _timed_words(segments)
    if not spoken or not book.words:
        return []

    pairs = [
        (i, place)
        for ngram, at in _ngrams(spoken).items()
        if ngram in book.ngrams and len(book.ngrams[ngram]) <= MAX_OCCURRENCES
        for i in at
        for place in book.ngrams[ngram]
    ]
    if not pairs:
        return []
    low, high = _region(pairs, len(spoken))
    chain = _longest_chain([p for p in pairs if low <= p[1] <= high])
    # Coincidences inside a stretch cut it in two: without them it is one again.
    chain = [pair for run in _runs(chain) if len(run) >= MIN_RUN for pair in run]
    runs = _runs(chain)
    # A fixed point is three matching words, not one.
    matched = {i + n for i, _ in chain for n in range(NGRAM)}
    if len(matched) < MIN_COVERAGE * len(spoken):
        return []

    cues = []
    previous_end = 0  # first spoken word no run has used
    for number, run in enumerate(runs):
        last_spoken, last_place = run[-1]
        run = [*run, *((last_spoken + n, last_place + n) for n in range(1, NGRAM))]
        run = _fill(sorted(set(run)), spoken, book.words)
        next_start = runs[number + 1][0][0] if number + 1 < len(runs) else len(spoken)
        cues += _cues(book, run, starts, ends, previous_end, next_start)
        previous_end = run[-1][0] + 1

    # Never back in time or in the text.
    out = []
    for sentence, time in cues:
        if out and (sentence <= out[-1][0] or time < out[-1][1]):
            continue
        out.append([sentence, round(time, 2)])
    return out


def _cues(book, run, starts, ends, free_from, free_to):
    """When the sentences of one stretch start."""
    first_spoken, first_place = run[0]
    last_spoken, last_place = run[-1]
    # Words misheard at the edges of the stretch were read all the same.
    # Not into another chapter, though: there it was an intro or the credits.
    first = max(
        first_place - min(EDGE_WORDS, max(0, first_spoken - free_from)),
        book.chapters[bisect_right(book.chapters, first_place) - 1],
    )
    after = bisect_right(book.chapters, last_place)
    last = min(
        last_place + min(EDGE_WORDS, max(0, free_to - 1 - last_spoken)),
        book.chapters[after] - 1 if after < len(book.chapters) else len(book.words) - 1,
    )
    places = [place for _, place in run]
    cues = []
    word = bisect_left(book.sentences, book.sentences[first])
    while word <= last:
        sentence = book.sentences[word]
        if word >= first:
            cues.append((sentence, _time_of(word, run, places, starts, ends)))
        elif bisect_right(book.sentences, sentence) > first_place:
            # Begun before the stretch (the track starts mid-sentence).
            cues.append((sentence, starts[max(free_from, first_spoken - (first_place - first))]))
        word = bisect_right(book.sentences, sentence)
    return cues


def _time_of(word, run, places, starts, ends):
    at = bisect_left(places, word)
    if at < len(run) and places[at] == word:
        return starts[run[at][0]]
    if at == 0:
        return starts[max(0, run[0][0] - (places[0] - word))]
    if at == len(run):
        return starts[min(len(starts) - 1, run[-1][0] + (word - places[-1]))]
    # Between two words that are known.
    (s0, b0), (s1, b1) = run[at - 1], run[at]
    share = (word - b0 - 1) / (b1 - b0 - 1)
    return ends[s0] + max(0.0, starts[s1] - ends[s0]) * share
