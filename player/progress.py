"""Where someone is in an audiobook."""
from .serializers import is_finished


def place_in_book(book, index, positions, played):
    """(chapter index, seconds into it) where someone goes on after playing
    book[index] last, or None when they finished the book.

    book: its tracks in order; positions: {track id: seconds}; played: the
    ids of the tracks they have played."""
    position = positions.get(book[index].id) or 0
    if not is_finished(position, book[index].duration):
        return index, position
    # Chapters the user marked as played without playing them are skipped;
    # ones heard before are not, so a book can be listened to again.
    for i in range(index + 1, len(book)):
        position = positions.get(book[i].id) or 0
        if not is_finished(position, book[i].duration):
            return i, position
        if book[i].id in played:
            return i, 0
    return None
