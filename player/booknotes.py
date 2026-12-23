"""Takes readers' highlights, notes and bookmarks along when a book changes.

They go by sentence numbers (player/epub.py), and the same sentences can have
others in another file of the book, or when the file is read in a new way. So
each is moved to where its sentences are now, if they still are. Two EPUBs of a
book often differ in quotes, dashes and soft hyphens, so only letters and
digits are compared.
"""
import unicodedata
from bisect import bisect_left
from itertools import chain

from .models import EbookAnnotation, EbookContent, EbookReading

# How many places with the same sentence are looked at on each side.
NEARBY = 20


def sentences_of(content):
    return list(chain.from_iterable(d['sentences'] for d in content['documents']))


def _letters(text):
    return ''.join(ch for ch in unicodedata.normalize('NFKD', text).casefold() if ch.isalnum())


def _key(text):
    """What two sentences have in common that say the same."""
    # One without letters ("* * *") is only like itself.
    return _letters(text) or text


def _same_offset(old, new, offset):
    """Where the place `offset` characters into `old` is in `new`, which has
    the same letters."""
    if old == new or offset <= 0:
        return offset
    if offset >= len(old):
        return len(new)
    letters = len(_letters(old[:offset]))
    # Before a letter or after one: what stands between them goes with it.
    before = old[offset].isalnum()
    at = found = 0
    while at < len(new) and (found < letters or (before and not new[at].isalnum())):
        found += len(_letters(new[at]))
        at += 1
    return at


class _Mover:
    def __init__(self, old, new):
        self.old_documents, self.new_documents = old['documents'], new['documents']
        self.old_texts, self.new_texts = sentences_of(old), sentences_of(new)
        self.old, self.new = [_key(s) for s in self.old_texts], [_key(s) for s in self.new_texts]
        self.places = {}  # sentence -> its numbers in the new book
        for number, text in enumerate(self.new):
            self.places.setdefault(text, []).append(number)

    def find(self, number, near):
        """The new number of an old sentence: `near` if it is the same there,
        else the nearest that is, or None."""
        if number == len(self.old):  # after the last sentence, where only pictures are
            return len(self.new)
        if number > len(self.old):
            return None
        text = self.old[number]
        if near < len(self.new) and self.new[near] == text:
            return near
        places = self.places.get(text)
        if not places:
            return None
        # Of short ones there are many ("Yes."): one between the same two, if any.
        around = [(-1, self._at(self.old, number - 1)), (1, self._at(self.old, number + 1))]
        at = bisect_left(places, near)
        return max(places[max(0, at - NEARBY):at + NEARBY], key=lambda place: (
            sum(self._at(self.new, place + step) == other for step, other in around), -abs(place - near),
        ))

    @staticmethod
    def _at(sentences, number):
        return sentences[number] if 0 <= number < len(sentences) else None

    def _offset(self, old, new, offset):
        """Where a place in the sentence `old` is in the sentence `new`, which says the same."""
        if old >= len(self.old_texts) or new >= len(self.new_texts):
            return offset
        return _same_offset(self.old_texts[old], self.new_texts[new], offset)

    def move_annotation(self, annotation):
        a = annotation
        length = a.end_sentence - a.start_sentence
        start = self.find(a.start_sentence, a.start_sentence)
        if start is not None:
            end = self.find(a.end_sentence, start + length)
        else:
            end = self.find(a.end_sentence, a.end_sentence) if length else None
        if start is None and end is None:
            return False
        # When one of its ends was changed, it is as long as it was.
        if start is None:
            start, start_offset = max(0, end - length), 0
        else:
            start_offset = self._offset(a.start_sentence, start, a.start_offset)
        if end is None or end < start:
            end = min(start + length, len(self.new) - 1)
            end_offset = len(self.new_texts[end]) if end >= 0 else 0
        else:
            end_offset = self._offset(a.end_sentence, end, a.end_offset)
        if (end, end_offset) < (start, start_offset):
            return False
        a.start_sentence, a.start_offset, a.end_sentence, a.end_offset = start, start_offset, end, end_offset
        return True

    def move_reading(self, reading):
        old = reading.sentence
        sentence = self.find(old, old)
        while sentence is None and old > 0:
            # It isn't there anymore: the last one before it that is.
            old = min(old, len(self.old)) - 1
            sentence = self.find(old, old) if old >= 0 else None
        if sentence is None:
            return False
        document = _document_of(self.new_documents, sentence)
        # On one of the pictures before it, perhaps.
        same = document + reading.document - _document_of(self.old_documents, old)
        if 0 <= same < len(self.new_documents) and self.new_documents[same]['first'] == sentence:
            document = same
        reading.document, reading.sentence = document, sentence
        return True


def _document_of(documents, sentence):
    """The index of the document a sentence is in."""
    found = (i for i, d in enumerate(documents) if d['first'] <= sentence and d['sentences'])
    return max(found, default=0)


def moved(ebook, content):
    """Everyone's notes in `ebook`, as new rows with their places in the book
    `content`, for keep(). Those whose text isn't in it are left out. Lock the
    Ebook first, or one saved meanwhile is lost."""
    annotations, readings = list(ebook.annotations.all()), list(ebook.readings.all())
    if not annotations and not readings:
        return []
    old = EbookContent.objects.filter(pk=ebook.pk).values_list('data', flat=True).first()
    if old is None:
        return []
    mover = _Mover(old, content)
    rows = [a for a in annotations if mover.move_annotation(a)] + [r for r in readings if mover.move_reading(r)]
    for row in rows:
        row.pk = None
    return rows


def keep(ebook, rows):
    """Make `rows` (from moved) the notes in `ebook`, instead of those it has."""
    for model in (EbookAnnotation, EbookReading):
        model.objects.filter(ebook=ebook).delete()
        kept = [row for row in rows if isinstance(row, model)]
        for row in kept:
            row.ebook = ebook
        model.objects.bulk_create(kept, batch_size=500)
