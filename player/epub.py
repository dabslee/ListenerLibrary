"""Reads an EPUB: its pages, split into sentences, with their formatting.

An EPUB is a zip of web pages written by a stranger, and the player shows them
on this site's origin. So a page is never passed on as it is: it is taken
apart and written again with only the tags and attributes that are known to be
harmless (TAGS, ATTRIBUTES). There are no scripts, event handlers, forms or
frames in what comes out, no addresses either, and the CSS goes through
player/epub_css.py. All that is left of a link is which place in the book it
leads to, if it does.

A parsed book is JSON (stored in EbookContent.data):

    {'documents': [{'html': str,         sentences are in <x-s data-s="number">,
                                         pictures have data-file="number", and links
                                         data-to="document's index#id" ("3#": its start)
                                         and data-note="" for a footnote's number
                    'root': {...},       the attributes of its <html>
                    'body': {...},       and <body>
                    'styles': [int],     its style sheets, in order
                    'first': int,        the number of its first sentence
                    'sentences': [str]}, ...],
     'chapters': [int, ...],             the first sentence of each chapter
     'contents': [{'title': str,         the book's own table of contents: a line,
                   'level': int,         how deep it is (0 and up),
                   'document': int,      the index of the document it leads to,
                   'sentence': int},     and the first sentence there (that of the
                  ...],                  next document when nothing comes after it)
     'styles': [str, ...],               the style sheets
     'fonts': [{'family', 'file', 'weight'?, 'style'?, 'stretch'?, 'unicode-range'?}, ...]}

and next to it, in Ebook.files, the pictures and fonts, whose numbers are their
place in the list:

    [{'path': str, 'scrambled'?: [method, key]}, ...]

Books stored by an older version have no 'contents' and no links, until
readalong.current_content reads them again.

Sentences are numbered through the whole book. player/align.py finds when each
is read aloud. They have a tag of their own so that a book's rules for its
<span>s don't apply to them.
"""
import codecs
import hashlib
import io
import logging
import posixpath
import re
import struct
import time
import unicodedata
import zipfile
from collections import Counter
from html import escape, unescape
from html.parser import HTMLParser
from urllib.parse import unquote
from xml.etree import ElementTree

from .epub_css import BookStyles, storable

MAX_EPUB_BYTES = 100 * 1024 * 1024
# What a file in the zip may unpack to, and all the text together: a zip of a
# few KB can hold gigabytes.
MAX_DOCUMENT_BYTES = 10 * 1024 * 1024
MAX_TEXT_BYTES = 25 * 1024 * 1024
# All that is read, also of files that turn out to be too big.
MAX_READ_BYTES = 150 * 1024 * 1024
# A few times what the longest books have. Each takes memory.
MAX_SENTENCES = 300_000
# Links to other places in the book; more are only text. Each takes memory, too.
MAX_LINKS = 200_000
# Of the table of contents.
MAX_CONTENTS = 5000
MAX_TITLE = 300
MAX_LEVEL = 10
MAX_STYLE_BYTES = 3 * 1024 * 1024
MAX_FILE_BYTES = 20 * 1024 * 1024
# For reading a book. Real ones take a few seconds, but a small file made for it
# could keep the server busy for hours, in more ways than can be ruled out.
MAX_SECONDS = 100
# Tags inside each other. Every step looks through the open ones.
MAX_DEPTH = 500

IMAGE_TYPES = {
    '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.gif': 'image/gif', '.webp': 'image/webp',
    '.svg': 'image/svg+xml',
}
FONT_TYPES = {'.ttf': 'font/ttf', '.otf': 'font/otf', '.woff': 'font/woff', '.woff2': 'font/woff2'}
FILE_TYPES = {**IMAGE_TYPES, **FONT_TYPES}

logger = logging.getLogger(__name__)


class EpubError(Exception):
    """The file can't be used; the message is shown to the user."""


# --- The zip ---

class _Zip(zipfile.ZipFile):
    _similar = None

    def __init__(self, file):
        super().__init__(file)
        self._started = time.monotonic()
        self.bytes_read = 0

    def check_time(self):
        if time.monotonic() - self._started > MAX_SECONDS:
            raise EpubError('This book takes too long to read.')

    def find(self, name):
        """The name of a file as the zip has it, or None. Links may write it
        with other capitals, or its accents in another way (zips made on a Mac)."""
        if name in self.NameToInfo:
            return name
        if self._similar is None:
            self._similar = {}
            for other in self.NameToInfo:
                self._similar.setdefault(_folded(other), other)
        return self._similar.get(_folded(name))


class _WithIndex(io.RawIOBase):
    """A zip that was cut off (a download that stopped, say), up to its last
    whole file, with the index that a zip has at its end written anew."""

    def __init__(self, file):
        self.file, self.position = file, 0
        size = file.seek(0, io.SEEK_END)
        index, count, at = [], 0, 0
        while count < 0xFFFF:
            file.seek(at)
            header = file.read(30)
            if len(header) < 30 or header[:4] != b'PK\x03\x04':
                break
            flags, = struct.unpack('<H', header[6:8])
            packed, _, name_length, extra_length = struct.unpack('<IIHH', header[18:30])
            end = at + 30 + name_length + extra_length + packed
            # Bit 3: how long it is comes after it, so where it ends can't be told.
            if flags & 8 or end > size:
                break
            name = file.read(name_length)
            index.append(b'PK\x01\x02' + header[4:6] + header[4:28] + struct.pack('<HHHHII', 0, 0, 0, 0, 0, at) + name)
            count, at = count + 1, end
        self.end, index = at, b''.join(index)
        self.index = index + struct.pack('<4sHHHHIIH', b'PK\x05\x06', 0, 0, count, count, len(index), at, 0)

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.position

    def seek(self, offset, whence=io.SEEK_SET):
        self.position = max(0, offset + {io.SEEK_SET: 0, io.SEEK_CUR: self.position, io.SEEK_END: self.end + len(self.index)}[whence])
        return self.position

    def readinto(self, buffer):
        if self.position < self.end:
            self.file.seek(self.position)
            data = self.file.read(min(len(buffer), self.end - self.position))
        else:
            start = self.position - self.end
            data = self.index[start:start + len(buffer)]
        buffer[:len(data)] = data
        self.position += len(data)
        return len(data)


def _open(file):
    try:
        return _Zip(file)
    except zipfile.BadZipFile:
        return _Zip(io.BufferedReader(_WithIndex(file)))


def _folded(name):
    return unicodedata.normalize('NFC', name).casefold()


def _read(archive, name, limit):
    """A file of the zip, or None when it isn't there or unpacks to more than `limit`."""
    archive.check_time()
    name = archive.find(name)
    if name is None:
        return None
    # The only ways an EPUB may be packed. zipfile unpacks others whole, however
    # large they get.
    if archive.NameToInfo[name].compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED):
        raise EpubError('This EPUB is damaged.')
    try:
        with archive.open(name) as f:
            data = f.read(limit + 1)
    except Exception as e:  # zipfile's errors, the decompressors' own, a password
        raise EpubError('This EPUB is damaged.') from e
    archive.bytes_read += len(data)
    if archive.bytes_read > MAX_READ_BYTES:
        raise EpubError('This book is too long.')
    return data if len(data) <= limit else None


def _xml(data):
    text = _without_doctype(_decode(data or b'')).strip()
    if '<!ENTITY' in text:  # can stand for gigabytes
        return None
    text = re.sub(r'&(?!(?:amp|lt|gt|quot|apos);)\w+;', lambda m: escape(unescape(m.group())), text)
    try:
        return ElementTree.fromstring(text)
    except (ElementTree.ParseError, ValueError, LookupError):
        return None


def _tag(element):
    return element.tag.rsplit('}', 1)[-1].lower() if isinstance(element.tag, str) else ''


def _all(root, name):
    return [e for e in root.iter() if _tag(e) == name] if root is not None else []


def _join(base, href):
    """(path in the zip, fragment) of a link in the file `base`."""
    path, _, fragment = (href or '').partition('#')
    path = unquote(path)
    full = posixpath.normpath(posixpath.join(posixpath.dirname(base), path)) if path else base
    # %00 is a NUL, which Postgres can't store.
    return full, unquote(fragment).replace('\0', '')


# What browsers read as Windows-1252, because it mostly is.
LATIN = {'iso-8859-1', 'iso8859-1', 'iso_8859-1', 'latin-1', 'latin1', 'us-ascii', 'ascii', 'windows-1252', 'cp1252'}


def _decode(data):
    """A document's text, in the encoding it declares."""
    if data[:2] in (b'\xff\xfe', b'\xfe\xff'):
        encoding = 'utf-16'
    else:
        declared = re.search(rb'(?:encoding|charset)\s*=\s*["\']?\s*([\w.:-]+)', data[:1024])
        encoding = declared.group(1).decode('ascii').lower() if declared else 'utf-8'
    try:
        if encoding in LATIN:
            text = data.decode('cp1252', errors='replace')
        elif codecs.lookup(encoding).name in ('punycode', 'idna'):  # not for documents, and slow
            raise LookupError(encoding)
        else:
            text = data.decode(encoding)
    except (UnicodeError, LookupError):
        text = data.decode('utf-8', errors='replace')
    # Postgres can't store NULs in JSON.
    return storable(text.lstrip('\ufeff').replace('\0', ''))


def _without_doctype(text):
    """`text` without the declarations of its own a DOCTYPE may have, which
    HTMLParser takes for text."""
    start = re.search(r'<!DOCTYPE[^>\[]*\[', text[:4096], re.I)
    end = re.compile(r'\]\s*>').search(text, start.end()) if start else None
    return text[:start.start()] + text[end.end():] if end else text


def _without_cdata(text):
    """`text` with its <![CDATA[ ]]> sections as ordinary text."""
    before, *sections = text.split('<![CDATA[')
    out = [before]
    for section in sections:
        inside, end, after = section.partition(']]>')
        out.append(escape(inside, quote=False) + after if end else section)
    return ''.join(out)


def _html(data):
    """A document's text, without what HTMLParser reads otherwise than browsers
    do, or fails on."""
    text = _without_cdata(_without_doctype(_decode(data)))
    # A number no character has, of any length.
    text = re.sub(r'&#(?:\d{8,}|x[0-9a-f]{8,});?', '\ufffd', text, flags=re.I)
    return text.replace('<![', '<! [')  # a comment


# --- One document ---

BLOCK_TAGS = {
    'address', 'article', 'aside', 'blockquote', 'body', 'caption', 'center', 'dd', 'div', 'dl', 'dt', 'figcaption',
    'figure', 'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'nav', 'ol', 'p',
    'pre', 'section', 'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
}
# The tags that are kept; of others, only what is inside.
TAGS = (BLOCK_TAGS - {'body'}) | {
    'a', 'abbr', 'acronym', 'b', 'bdi', 'bdo', 'big', 'br', 'cite', 'code', 'col', 'colgroup', 'del', 'dfn', 'em', 'font',
    'i', 'ins', 'kbd', 'mark', 'q', 'rb', 'rp', 'rt', 'ruby', 's', 'samp', 'small', 'span', 'strike', 'strong', 'sub',
    'sup', 'time', 'tt', 'u', 'var', 'wbr',
}
# None of these load, link to or run anything. `style` is cleaned.
ATTRIBUTES = {
    'epub:type',  # some books' styles go by it
    'align', 'alt', 'border', 'cellpadding', 'cellspacing', 'class', 'colspan', 'dir', 'height', 'id', 'lang', 'nowrap',
    'reversed', 'rowspan', 'size', 'span', 'start', 'title', 'type', 'valign', 'value', 'width',
}
# Left out with all that is inside.
DROPPED_TAGS = {
    'annotation', 'annotation-xml', 'audio', 'button', 'canvas', 'desc', 'embed', 'head', 'iframe', 'metadata', 'noembed',
    'noframes', 'noscript', 'object', 'plaintext', 'script', 'select', 'style', 'template', 'textarea', 'title', 'video',
    'xmp',
}
# Shown, but not read aloud: how to pronounce the characters below.
UNSPOKEN_TAGS = {'rt', 'rp'}
# A footnote's number or symbol.
NOTE = re.compile(r'\s*(?:\d{1,4}|[*†‡§¶]{1,4}|[\[(]\s*(?:\d{1,4}|[a-z*†‡§¶])\s*[\])])\s*')
NOTE_KINDS = {'noteref', 'doc-noteref'}
# The start of an address that isn't a file next to the page: "http:", "javascript:", "//".
ELSEWHERE = re.compile(r'[a-z][a-z0-9+.-]*:|[/\\]{2}', re.I)
VOID_TAGS = {'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'image'}


def _attributes(attrs, styles):
    """The attributes that are kept, by name."""
    kept = {}
    for name, value in attrs.items():
        name = 'lang' if name == 'xml:lang' else name
        if name == 'style':
            value = styles.inline(value or '')
            if not value:
                continue
        elif name not in ATTRIBUTES:
            continue
        kept.setdefault(name, value or '')
    return kept


def _markup(attrs):
    return ''.join(f' {name}="{escape(value)}"' for name, value in attrs.items())


class _DocumentParser(HTMLParser):
    """Writes a document again as harmless HTML (see the top of this file), its
    sentences numbered from `first`. `add_image` and `find_link` say what a
    picture or link in the file `path` leads to, or None."""

    def __init__(self, path, first, add_image, find_link, styles):
        super().__init__(convert_charrefs=True)
        self.path, self.first, self.add_image, self.find_link, self.book_styles = path, first, add_image, find_link, styles
        self.out = []  # pieces of HTML; None for text whose sentences aren't known yet
        self.links = []  # [index in out, path, id, whether it is a footnote's number]
        self.run = []  # (index in out or None, text) of the block being read
        self.sentences = []
        self.anchors = {}  # id -> the sentence it is at
        # (tag, written, dropped, unspoken, is a footnote's number, run, length of run, number of links) of the open tags
        self.stack = []
        self.open = Counter()  # tag -> how many are
        self.dropping = 0
        self.unspoken = 0
        self.root, self.body, self.styles = {}, {}, {}  # styles: the numbers, in order
        self.css = None  # the text of the <style> being read
        self.is_page = False

    def add_style(self, number):
        if number is not None:
            self.styles[number] = True

    def flush(self):
        """End a block: cut its text into sentences."""
        self.book_styles.check_time()
        run, self.run = self.run, []
        text = ''.join(piece for _, piece in run)
        if not _has_words(text):  # a line of stars, say
            text = ''
        spans = []  # (start, end) of the sentences, without the space around them
        start = 0
        for end in _sentence_ends(text) if text.strip() else ():
            sentence = text[start:end]
            if sentence.strip():
                left = start + len(sentence) - len(sentence.lstrip())
                spans.append((left, start + len(sentence.rstrip()), self.first + len(self.sentences)))
                self.sentences.append(' '.join(sentence.split()))
                if self.first + len(self.sentences) > MAX_SENTENCES:
                    raise EpubError('This book is too long.')
            start = end
        offset = 0
        at = 0
        for index, piece in run:
            stop = offset + len(piece)
            if index is not None:
                html, position = [], offset
                source = self.out[index]
                while at < len(spans) and spans[at][0] < stop:
                    left, right, number = spans[at]
                    left, cut = max(left, offset), min(right, stop)
                    if left < cut:
                        html.append(escape(source[position - offset:left - offset], quote=False))
                        html.append(f'<x-s data-s="{number}">{escape(source[left - offset:cut - offset], quote=False)}</x-s>')
                        position = cut
                    if right > stop:
                        break  # goes on in the next piece
                    at += 1
                html.append(escape(source[position - offset:], quote=False))
                self.out[index] = ''.join(html)
            offset = stop

    def handle_starttag(self, tag, attrs):
        self.book_styles.check_time()
        pairs, attrs = attrs, {}
        for name, value in pairs:
            attrs.setdefault(name, value)  # the first of two counts
        if tag == 'link':
            rel = (attrs.get('rel') or '').lower().split()
            if 'stylesheet' in rel and 'alternate' not in rel:
                self.add_style(self.book_styles.add_file(_join(self.path, attrs.get('href'))[0], attrs.get('media') or ''))
            return
        if tag in ('html', 'body'):
            self.is_page = True
            self.handle_endtag('head')
            kept = _attributes(attrs, self.book_styles)
            (self.root if tag == 'html' else self.body).update(kept)
        if tag in BLOCK_TAGS and not self.dropping:
            # A block ends the paragraph before it, closed or not.
            self.handle_endtag('p')
            self.flush()
        dropped = tag in DROPPED_TAGS or 'hidden' in attrs
        # Page numbers of the printed book, and numbers of footnotes.
        kinds = f"{attrs.get('epub:type') or ''} {attrs.get('role') or ''}".split()
        is_note = not NOTE_KINDS.isdisjoint(kinds)
        unspoken = tag in UNSPOKEN_TAGS or is_note or not {'pagebreak', 'doc-pagebreak'}.isdisjoint(kinds)
        written = False
        links = len(self.links)
        if not self.dropping and not dropped:
            for name in (attrs.get('id'), attrs.get('name') if tag == 'a' else None):
                if name:
                    self.anchors.setdefault(name, self.first + len(self.sentences))
            if tag in ('img', 'image'):
                self._add_image(tag, attrs)
            elif tag in TAGS:
                kept = _attributes(attrs, self.book_styles)
                if tag == 'a':
                    if attrs.get('name') and not kept.get('id'):  # the old way to mark a place
                        kept['id'] = attrs['name']
                    found = self.find_link(self.path, attrs.get('href'))
                    if found:
                        self.links.append([len(self.out), *found, False])
                self.out.append(f'<{tag}{_markup(kept)}>')
                written = True
                if tag == 'br':
                    self.run.append((None, '\n'))
        if tag == 'style':
            self.css = []
            self.css_media = attrs.get('media') or ''
        if tag not in VOID_TAGS:
            if len(self.stack) >= MAX_DEPTH:
                raise EpubError('This EPUB is damaged.')
            self.stack.append((tag, written, dropped, unspoken, is_note, self.run, len(self.run), links))
            self.open[tag] += 1
            self.dropping += dropped
            self.unspoken += unspoken

    def _add_image(self, tag, attrs):
        src = attrs.get('src') or attrs.get('xlink:href') or attrs.get('href')
        number = self.add_image(self.path, src) if src else None
        if number is None:
            return
        kept = _attributes(attrs, self.book_styles)
        if tag == 'image':  # in an SVG, whose sizes mean something else
            kept = {}
        self.out.append(f'<img data-file="{number}"{_markup(kept)}>')

    def handle_endtag(self, tag):
        self.book_styles.check_time()
        if tag in VOID_TAGS or not self.open[tag]:
            return
        if tag == 'style' and self.css is not None:
            css, self.css = unescape(''.join(self.css)), None
            self.add_style(self.book_styles.add(self.path, css, self.css_media))
        if tag in BLOCK_TAGS and not self.dropping:
            self.flush()
        while self.stack:
            closed, written, dropped, unspoken, is_note, run, length, links = self.stack.pop()
            self.open[closed] -= 1
            if closed in ('a', 'sup') and run is self.run and self._leave_out_note(closed, length):
                # At the start of a paragraph it is the note itself, with a link back.
                if any(piece.strip() for _, piece in self.run):
                    is_note = True
                    links = self._links_around(links)
            if is_note:
                for link in self.links[links:]:
                    link[3] = True
            self.dropping -= dropped
            self.unspoken -= unspoken
            if written:
                self.out.append(f'</{closed}>')
            if closed == tag:
                break

    def _leave_out_note(self, tag, start):
        """Don't take the text since `start` for spoken when it is the number of
        a footnote, which many books don't mark as such. Returns whether it is."""
        text = ''.join(piece for _, piece in self.run[start:])
        if not NOTE.fullmatch(text):
            return False
        before = self.run[start - 1][1][-1:] if start else ''
        # Not 10<sup>6</sup>, "see page <a>12</a>" or a linked chapter number.
        if before.isdigit() or (tag == 'a' and text.strip().isdigit() and (not before or before.isspace())):
            return False
        for index, _ in self.run[start:]:
            if index is not None:
                self.out[index] = escape(self.out[index], quote=False)
        del self.run[start:]
        return True

    def _links_around(self, links):
        """The number of links before the tags that were opened since the last
        text, as in <a><sup>, given that before the innermost."""
        for *_, run, length, before in reversed(self.stack):
            if run is not self.run or length != len(run):
                break
            links = before
        return links

    def handle_data(self, data):
        if self.css is not None:
            self.css.append(data)
        if self.dropping:
            return
        if self.unspoken:
            self.out.append(escape(data, quote=False))
            return
        self.run.append((len(self.out), data if self.open['pre'] else re.sub(r'[\t\r\n\f]', ' ', data)))
        self.out.append(data)

    def finish(self):
        self.close()
        self.flush()
        while self.stack:
            self.handle_endtag(self.stack[-1][0])
        return {
            'html': self._pieces(), 'root': self.root, 'body': self.body, 'styles': list(self.styles),
            'first': self.first, 'sentences': self.sentences,
        }

    def _pieces(self):
        """The HTML, cut where each link's data-to goes: [html, link, html, ...].
        The documents after this one have no index yet. A mark in the text would
        have to be one that no book can have in it."""
        pieces, start = [], 0
        for index, path, name, is_note in self.links:
            tag = self.out[index]
            pieces += [''.join(self.out[start:index]) + tag[:-1], (path, name, is_note)]
            self.out[index], start = tag[-1], index
        return [*pieces, ''.join(self.out[start:])]


def _linked(pieces, indexes):
    """The HTML of _pieces. `indexes`: a document's path -> its index."""
    out = []
    for piece in pieces:
        if isinstance(piece, tuple):
            path, name, is_note = piece
            if path not in indexes:  # not a page
                continue
            piece = _markup({'data-to': f'{indexes[path]}#{name}', **({'data-note': ''} if is_note else {})})
        out.append(piece)
    return ''.join(out)


# --- Sentences ---

# A full stop (or ? ! … or . . .) with its closing quotes, before white space;
# one of the CJK stops, which nothing follows; or a line break. The limits and
# the ++ keep it from trying the same long text again and again.
SENTENCE_END = re.compile(
    r'(?<![.!?…])[.!?…]++(?:[^\S\n]{1,3}[.!?…]++){0,20}(?:[^\S\n]{0,3}[”’»)\]]){0,9}["\']{0,3}\s+'
    r'|[。！？]++[」』”’）]*+\s*+|\n++\s*+'
)
ABBREVIATIONS = {
    'mr', 'mrs', 'ms', 'dr', 'prof', 'st', 'mt', 'rev', 'gen', 'col', 'capt', 'lt', 'sgt', 'gov', 'sen',
    'rep', 'hon', 'messrs', 'mme', 'mlle', 'vs', 'vol', 'fig', 'pp', 'cf', 'approx',
}


def _has_words(text):
    return any(c.isalnum() for c in text)


def _sentence_ends(text):
    """Where the sentences of a block end, the last one included."""
    ends = []
    seen = 0  # up to where it is known
    words = False  # whether there are any since the last end
    for match in SENTENCE_END.finditer(text):
        end = match.end()
        if end >= len(text):
            break
        mark = match.group()
        if mark[0] in '.!?…' and '\n' not in mark:
            following = text[end:end + 20].lstrip('"\'“‘«([—–- ')[:1]
            if following.islower():
                continue
            if mark[0] == '.' and not re.match(r'\.\s*[.!?…]', mark):
                word = re.search(r'[^\s"\'“‘(\[—–]*$', text[max(0, match.start() - 20):match.start()]).group().lower()
                # "Mr. Darcy", "J. Smith", "the U.S. Army"
                if word in ABBREVIATIONS or (word != 'i' and re.fullmatch(r'[^\W\d_](\.[^\W\d_])*', word)):
                    continue
        words = words or _has_words(text[seen:end])
        seen = end
        if words:  # else it goes with the next one
            ends.append(end)
            words = False
    if ends and not words and not _has_words(text[seen:]):
        ends.pop()
    return [*ends, len(text)]


# --- The book ---

def _package(archive):
    """(path of the OPF file, its root element)."""
    container = _xml(_read(archive, 'META-INF/container.xml', MAX_DOCUMENT_BYTES))
    for rootfile in _all(container, 'rootfile'):
        path = rootfile.get('full-path') or ''
        root = _xml(_read(archive, path, MAX_DOCUMENT_BYTES))
        if root is not None:
            return path, root
    raise EpubError("This isn't an EPUB, or it is damaged.")


def _contents(archive, opf_path, opf, manifest):
    """The table of contents as (title, level, path, fragment): the EPUB 3
    navigation document, else the EPUB 2 NCX."""
    nav = next((item for item in manifest.values() if 'nav' in (item.get('properties') or '').split()), None)
    if nav is not None:
        path = _join(opf_path, nav.get('href'))[0]
        data = _read(archive, path, MAX_DOCUMENT_BYTES)
        entries = _nav_entries(path, _html(data), archive.check_time) if data else []
        if entries:
            return entries
    ncx_id = next((s.get('toc') for s in _all(opf, 'spine')), None)
    ncx = manifest.get(ncx_id) if ncx_id else None
    if ncx is None:
        ncx = next((i for i in manifest.values() if i.get('media-type') == 'application/x-dtbncx+xml'), None)
    if ncx is None:
        return []
    path = _join(opf_path, ncx.get('href'))[0]
    entries = []

    def walk(element, level):
        for point in element:
            if _tag(point) != 'navpoint':
                continue
            label = next((' '.join((t.text or '').split()) for t in _all(point, 'text')), '')
            content = next((c for c in point if _tag(c) == 'content'), None)
            if content is not None:
                entries.append((label, level, *_join(path, content.get('src'))))
            if level < 10:
                walk(point, level + 1)

    for nav_map in _all(_xml(_read(archive, path, MAX_DOCUMENT_BYTES)), 'navmap')[:1]:
        walk(nav_map, 0)
    return entries


class _NavParser(HTMLParser):
    def __init__(self, check_time):
        super().__init__(convert_charrefs=True)
        self.check_time = check_time
        self.navs = []  # (epub:type, [(title, level, href)])
        self.depth = 0
        self.link = None

    def handle_starttag(self, tag, attrs):
        self.check_time()
        attrs = dict(attrs)
        if tag == 'nav':
            self.navs.append((attrs.get('epub:type') or '', []))
            self.depth = 0
        elif tag == 'ol':
            self.depth += 1
        elif tag == 'a' and self.navs and attrs.get('href'):
            self.link = ['', attrs['href']]

    def handle_endtag(self, tag):
        if tag == 'ol':
            self.depth -= 1
        elif tag == 'a' and self.link:
            title, href = self.link
            self.navs[-1][1].append((' '.join(title.split()), max(0, self.depth - 1), href))
            self.link = None

    def handle_data(self, data):
        if self.link:
            self.link[0] += data


def _nav_entries(path, text, check_time):
    parser = _NavParser(check_time)
    parser.feed(text)
    parser.close()
    nav = next((entries for kind, entries in parser.navs if 'toc' in kind.split()), None)
    if nav is None:
        nav = parser.navs[0][1] if parser.navs else []
    return [(title, level, *_join(path, href)) for title, level, href in nav]


# --- Scrambled fonts ---
#
# Publishers scramble the fonts in a book, so they can't be used by just taking
# them out of the zip. How to read them is part of the EPUB standard ("font
# obfuscation"): the start of the file is XORed with a key made from the book's
# own identifier.

IDPF = 'http://www.idpf.org/2008/embedding'
ADOBE = 'http://ns.adobe.com/pdf/enc#RC'
SCRAMBLED_BYTES = {IDPF: 1040, ADOBE: 1024}


def _scrambled(archive, opf):
    """{path: [method, key as hex]} of the scrambled files."""
    identifiers = [(e.get('id'), ''.join((e.text or '').split())) for e in _all(opf, 'identifier')]
    unique = next((text for name, text in identifiers if name and name == opf.get('unique-identifier')), '')
    uuids = (re.sub(r'^urn:uuid:|-', '', text, flags=re.I) for _, text in [(None, unique), *identifiers])
    keys = {
        IDPF: hashlib.sha1(unique.encode()).hexdigest(),
        ADOBE: next((u for u in uuids if re.fullmatch(r'[0-9a-fA-F]{32}', u)), None),
    }
    found = {}
    encryption = _xml(_read(archive, 'META-INF/encryption.xml', MAX_DOCUMENT_BYTES))
    for data in encryption if encryption is not None else ():
        if _tag(data) != 'encrypteddata':
            continue
        method = next((e.get('Algorithm') for e in _all(data, 'encryptionmethod')), None)
        if keys.get(method):
            for reference in _all(data, 'cipherreference'):
                found[unquote(reference.get('URI') or '')] = [method, keys[method]]
    return found


def _unscramble(data, method, key):
    key = bytes.fromhex(key)
    length = SCRAMBLED_BYTES[method]
    return bytes(b ^ key[i % len(key)] for i, b in enumerate(data[:length])) + data[length:]


def parse_epub(file):
    """{'title', 'author', 'files', 'content'} of an EPUB. Raises EpubError."""
    try:
        return _parse_epub(file)
    except EpubError:
        raise
    except Exception as e:  # what only a broken or hostile file has
        logger.exception('An EPUB could not be read')
        raise EpubError('This EPUB is damaged.') from e


def _parse_epub(file):
    try:
        archive = _open(file)
    except (zipfile.BadZipFile, OSError, ValueError, NotImplementedError) as e:
        raise EpubError("This isn't an EPUB, or it is damaged.") from e
    with archive:
        opf_path, opf = _package(archive)
        manifest = {item.get('id'): item for item in _all(opf, 'item') if item.get('id')}
        spine = {}  # in this order
        for ref in _all(opf, 'itemref'):
            item = manifest.get(ref.get('idref'))
            # The table of contents isn't read aloud.
            if item is None or not item.get('href') or 'nav' in (item.get('properties') or '').split():
                continue
            path = archive.find(_join(opf_path, item.get('href'))[0])
            if path:
                spine[path] = True

        files, numbers = [], {}

        def add_file(path, types):
            """The number of a picture or font, or None when it can't be used."""
            path = archive.find(path)
            if not path or posixpath.splitext(path)[1].lower() not in types:
                return None
            if path not in numbers:
                numbers[path] = len(files)
                files.append(path)
            return numbers[path]

        def read_style(path):
            data = _read(archive, path, MAX_STYLE_BYTES)
            return _decode(data) if data else None

        link_count = 0

        def find_link(base, href):
            """(path, id) of the place in the book a link leads to, or None."""
            nonlocal link_count
            href = (href or '').strip()
            if not href or ELSEWHERE.match(href) or link_count >= MAX_LINKS:
                return None
            path, name = _join(base, href)
            path = archive.find(path)
            if path not in spine:
                return None
            link_count += 1
            return path, name

        styles = BookStyles(
            read_style, lambda base, href: _join(base, href)[0], lambda path: add_file(path, FONT_TYPES), archive.check_time,
        )
        documents, indexes, anchors, total, sentence_count = [], {}, {}, 0, 0
        for path in spine:
            data = _read(archive, path, MAX_DOCUMENT_BYTES)
            if data is None:
                continue
            total += len(data)
            if total > MAX_TEXT_BYTES:
                raise EpubError('This book is too long.')
            parser = _DocumentParser(
                path, sentence_count, lambda base, src: add_file(_join(base, src)[0], IMAGE_TYPES), find_link, styles,
            )
            parser.feed(_html(data))
            document = parser.finish()
            if not parser.is_page:
                continue
            indexes[path] = len(documents)
            for name, sentence in parser.anchors.items():
                anchors[path, name] = sentence
            sentence_count += len(document['sentences'])
            documents.append(document)

        for document in documents:
            archive.check_time()
            document['html'] = _linked(document['html'], indexes)

        contents = []
        for title, level, path, name in _contents(archive, opf_path, opf, manifest):
            archive.check_time()
            path = archive.find(path)
            if path in indexes:
                contents.append({
                    'title': title, 'level': min(level, MAX_LEVEL), 'document': indexes[path],
                    'sentence': anchors.get((path, name), documents[indexes[path]]['first']),
                })
        chapters = {entry['sentence'] for entry in contents}
        scrambled = {archive.find(path): how for path, how in _scrambled(archive, opf).items()}

    if not sentence_count:
        raise EpubError('This EPUB has no text.')

    # Chapters start where the table of contents says. Converters cut long
    # chapters into several files, so files only count when it is missing.
    if len(chapters) < 2:
        chapters |= {document['first'] for document in documents}

    def metadata(name):
        return next((' '.join((e.text or '').split()) for e in _all(opf, name) if (e.text or '').strip()), '')[:255]

    return {
        'title': metadata('title'),
        'author': metadata('creator'),
        'files': [{'path': path, **({'scrambled': scrambled[path]} if path in scrambled else {})} for path in files],
        'content': {
            'documents': documents,
            'chapters': sorted(n for n in chapters | {0} if n < sentence_count),
            'contents': [{**entry, 'title': entry['title'][:MAX_TITLE]} for entry in contents if entry['title']][:MAX_CONTENTS],
            'styles': styles.sheets,
            'fonts': styles.fonts,
        },
    }


def read_file(file, files, number):
    """(data, content type) of a picture or font of the book, or None."""
    if number >= len(files):
        return None
    path = files[number]['path']
    with _open(file) as archive:
        data = _read(archive, path, MAX_FILE_BYTES)
    if data is None:
        return None
    if 'scrambled' in files[number]:
        data = _unscramble(data, *files[number]['scrambled'])
    return data, FILE_TYPES[posixpath.splitext(path)[1].lower()]
