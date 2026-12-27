"""Books to read along in: reading EPUBs, lining them up with transcripts, and
the API around both."""
import hashlib
import io
import json
import re
import time
import uuid
import zipfile
from datetime import timedelta
from unittest import TestCase as PlainTestCase, mock

from django.core.files.uploadedfile import SimpleUploadedFile

from player import booksearch, epub
from player.align import BookIndex, align
from player.epub_css import font_alias
from player.models import Ebook, EbookSync, Playlist, PlaylistItem, Transcript

from .utils import ApiTestCase, png_bytes

CHAPTER_ONE = [
    'The lighthouse keeper counted the steps every morning before breakfast.',
    'There were two hundred and eleven of them, and he had never once been wrong.',
    'On the day the ship came, however, he counted two hundred and twelve.',
    'He went back down to the bottom and began again, slower this time.',
]
CHAPTER_TWO = [
    'Nobody in the village believed him about the extra step.',
    'The baker laughed, and the schoolteacher offered to climb up and check.',
    'By evening a small crowd had gathered with lanterns and a length of rope.',
    'They found the door locked from the inside and a strange light in the window.',
]


BOOK_ID = 'urn:uuid:12345678-1234-1234-1234-1234567890ab'


def document(body, head='<title>Ignored</title>'):
    return (
        '<?xml version="1.0" encoding="utf-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" '
        f'xmlns:epub="http://www.idpf.org/2007/ops"><head>{head}</head><body class="page">{body}</body></html>'
    )


def make_epub(documents=None, toc=None, extra=None, ncx=None, head='<title>Ignored</title>'):
    """An EPUB of {file name: body}, with a table of contents of (title, href)."""
    if documents is None:
        documents = {
            'one.xhtml': '<h1>Chapter One</h1>' + ''.join(f'<p>{s}</p>' for s in CHAPTER_ONE),
            'two.xhtml': '<h1>Chapter Two</h1>' + ''.join(f'<p>{s}</p>' for s in CHAPTER_TWO),
        }
    items = ''.join(f'<item id="d{i}" href="{name}" media-type="application/xhtml+xml"/>' for i, name in enumerate(documents))
    spine = ''.join(f'<itemref idref="d{i}"/>' for i in range(len(documents)))
    if toc is not None:
        items += '<item id="nav" href="nav.xhtml" properties="nav" media-type="application/xhtml+xml"/>'
    if ncx is not None:
        items += '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>'
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, 'w', zipfile.ZIP_DEFLATED) as z:
        z.writestr('mimetype', 'application/epub+zip')
        z.writestr('META-INF/container.xml', (
            '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles>'
            '<rootfile full-path="OEBPS/book.opf"/></rootfiles></container>'
        ))
        z.writestr('OEBPS/book.opf', (
            '<package xmlns="http://www.idpf.org/2007/opf" unique-identifier="uid" xmlns:dc="http://purl.org/dc/elements/1.1/">'
            '<metadata><dc:title>The Extra Step</dc:title><dc:creator>A. Keeper</dc:creator>'
            f'<dc:identifier id="uid">{BOOK_ID}</dc:identifier></metadata>'
            f'<manifest>{items}</manifest><spine toc="ncx">{spine}</spine></package>'
        ))
        for name, body in documents.items():
            z.writestr(f'OEBPS/{name}', document(body, head))
        if toc is not None:
            links = ''.join(f'<li><a href="{href}">{title}</a></li>' for title, href in toc)
            z.writestr('OEBPS/nav.xhtml', document(f'<nav epub:type="toc"><ol>{links}</ol></nav>'))
        if ncx is not None:
            z.writestr('OEBPS/toc.ncx', ncx)
        for name, data in (extra or {}).items():
            z.writestr(name, data)
    return buffer.getvalue()


def parse(*args, **kwargs):
    return epub.parse_epub(io.BytesIO(make_epub(*args, **kwargs)))


def page_of(body, **kwargs):
    """The first document of a book with this body."""
    return parse({'one.xhtml': body}, **kwargs)['content']['documents'][0]


def css_of(css, **kwargs):
    content = parse({'one.xhtml': '<p>Text.</p>'}, head=f'<style>{css}</style>', **kwargs)['content']
    return ''.join(content['styles'])


def spoken(sentences, start=0.0, seconds=4.0):
    """The transcript segments of sentences read one after the other."""
    return [(start + i * seconds, start + (i + 1) * seconds, s) for i, s in enumerate(sentences)]


def srt(segments):
    def stamp(t):
        return f'{int(t // 3600):02}:{int(t // 60 % 60):02}:{int(t % 60):02},{round(t % 1 * 1000):03}'
    return ''.join(f'{i}\n{stamp(a)} --> {stamp(b)}\n{text}\n\n' for i, (a, b, text) in enumerate(segments, 1))


class ParseTests(PlainTestCase):
    def test_reads_title_author_chapters_and_numbered_sentences(self):
        book = parse()
        self.assertEqual((book['title'], book['author']), ('The Extra Step', 'A. Keeper'))
        one, two = book['content']['documents']
        self.assertEqual((one['first'], one['sentences'][0], two['first']), (0, 'Chapter One', 5))
        self.assertTrue(one['html'].startswith('<h1><x-s data-s="0">Chapter One</x-s></h1><p><x-s data-s="1">The '))
        self.assertEqual(one['body'], {'class': 'page'})
        self.assertEqual(book['content']['chapters'], [0, 5])

    def test_keeps_formatting(self):
        page = page_of(
            '<div class="v" id="a" lang="fr"><p style="text-indent: 1em; color: red">He <em>never <b>said</b></em>\n it.</p></div>'
            '<table><tr><td colspan="2">A &lt; B</td></tr></table>'
        )
        self.assertEqual(page['html'], (
            '<div class="v" id="a" lang="fr"><p style="text-indent:1em"><x-s data-s="0">He </x-s><em><x-s data-s="0">never </x-s>'
            '<b><x-s data-s="0">said</x-s></b></em><x-s data-s="0">\n it.</x-s></p></div>'
            '<table><tr><td colspan="2"><x-s data-s="1">A &lt; B</x-s></td></tr></table>'
        ))
        self.assertEqual(page['sentences'], ['He never said it.', 'A < B'])

    def test_keeps_nothing_that_runs_loads_or_links(self):
        html = page_of(
            '<p onclick="x()" data-s="9" class="a&quot; onclick=&quot;x()">One<script>alert(1)</script><a href="javascript:x()">two</a>'
            '<iframe src="//evil"></iframe><object data="x"><p>no</p></object><form action="//evil"><input name="a"/>three</form>'
            '<img src="//evil/a.png" onerror="x()"/><svg onload="x()"><script>x()</script><style>a{}</style></svg>'
            '<math><annotation-xml encoding="text/html"><img src="x" onerror="x()"/></annotation-xml></math>'
            '<span style="background:url(//evil/b)">&lt;img src=x onerror=x()&gt;</span><noscript><b>no</b></noscript></p>'
        )['html']
        self.assertEqual(html, (
            '<p class="a&quot; onclick=&quot;x()"><x-s data-s="0">One</x-s><a><x-s data-s="0">two</x-s></a>'
            '<x-s data-s="0">three</x-s><span><x-s data-s="0">&lt;img src=x onerror=x()&gt;</x-s></span></p>'
        ))

    def test_what_is_not_read_aloud(self):
        page = page_of('<p>He <span epub:type="pagebreak">12</span><span hidden="">no</span>is <ruby>漢<rt>kan</rt></ruby>.</p>')
        self.assertEqual(page['sentences'], ['He is 漢.'])
        self.assertIn('<span epub:type="pagebreak">12</span>', page['html'])
        self.assertIn('<rt>kan</rt>', page['html'])
        self.assertNotIn('no', page['html'])

    def test_splits_sentences_but_not_at_abbreviations(self):
        page = page_of(
            '<p>\n“Is that you, Mr. Darcy?” she asked. J. R. Smith left… It was <i>I. Then</i> 3.5 miles.<br/>A new line </p>'
        )
        self.assertEqual(page['sentences'], [
            '“Is that you, Mr. Darcy?” she asked.', 'J. R. Smith left…', 'It was I.', 'Then 3.5 miles.', 'A new line',
        ])
        self.assertIn('<i><x-s data-s="2">I.</x-s> <x-s data-s="3">Then</x-s></i>', page['html'])
        self.assertTrue(page['html'].endswith('<br><x-s data-s="4">A new line</x-s> </p>'))

    def test_dots_and_quotes_with_spaces(self):
        page = page_of(
            '<p>I . . . don’t know. “Wait . . . ” He left . . . . Then&#160;.&#160;.&#160;. Nothing.</p><p>* * *</p>'
            '<p>“She said, ‘Go home now.’\u200a” ’Twas late. ... </p>'
        )
        self.assertEqual(page['sentences'], [
            'I . . . don’t know.', '“Wait . . . ”', 'He left . . . .', 'Then . . .', 'Nothing.', '“She said, ‘Go home now.’\u200a”'.replace('\u200a', ' '),
            '’Twas late. ...',
        ])
        self.assertIn('<p>* * *</p>', page['html'])

    def test_long_runs_of_dots_are_not_slow(self):
        for dots in ('.' * 300_000, '. ' * 150_000, '.”' * 150_000, '. ”' * 100_000):
            started = time.monotonic()
            page_of(f'<p>a{dots}x</p>')
            self.assertLess(time.monotonic() - started, 5)

    def test_numbers_of_footnotes_are_not_read_aloud(self):
        page = page_of(
            '<p>It was so.<sup><a href="#n1">1</a></sup> Then not.<a epub:type="noteref" href="#n2">2</a> The end<a>[3]</a> came.<a><sup>*</sup></a> '
            'See page <a>12</a> or 10<sup>6</sup>.</p><h2><a>7</a></h2>'
        )
        self.assertEqual(page['sentences'], ['It was so.', 'Then not.', 'The end came.', 'See page 12 or 106.', '7'])
        self.assertIn('<sup><a data-to="0#n1" data-note="">1</a></sup>', page['html'])

    def test_what_only_xhtml_has(self):
        page = page_of('<p>Before <![CDATA[a < b & <i>c</i>]]> after.</p><![CDATA[', head='<style><![CDATA[p > i{margin:0}]]></style><style>p &gt; b{margin:0}</style>')
        self.assertEqual(page['sentences'][0], 'Before a < b & <i>c</i> after.')
        self.assertIn('a &lt; b &amp; &lt;i&gt;c&lt;/i&gt;', page['html'])
        self.assertEqual(css_of('<![CDATA[p > i{margin:0}]]>') + css_of('p &gt; b{margin:0}'), 'p > i{margin:0}\np > b{margin:0}\n')

    def test_declarations_in_the_doctype(self):
        text = '<?xml version="1.0"?>\n<!DOCTYPE html PUBLIC "a" "b" [\n<!ENTITY nbsp "&#160;">\n]>\n<html><body><p>Hi&nbsp;there.</p></body></html>'
        content = parse({'one.xhtml': ''}, extra={'OEBPS/one.xhtml': text})['content']
        self.assertEqual(content['documents'][0]['sentences'], ['Hi there.'])

    def test_old_encodings(self):
        for label in ('iso-8859-1', 'windows-1252', 'US-ASCII'):
            data = f'<?xml version="1.0" encoding="{label}"?><html><body><p>“Stop – it.” Good.</p></body></html>'.encode('cp1252')
            content = parse({'one.xhtml': ''}, extra={'OEBPS/one.xhtml': data})['content']
            self.assertEqual(content['documents'][0]['sentences'], ['“Stop – it.”', 'Good.'])

    def test_file_names_written_in_another_way(self):
        names = {'e\u0301.xhtml': '<p>One.</p><img src="B%C3%89.PNG"/>'}
        data = make_epub({'\u00e9.xhtml': ''}, extra={'OEBPS/e\u0301.xhtml': document(names['e\u0301.xhtml']), 'OEBPS/be\u0301.png': png_bytes()})
        source, copy = zipfile.ZipFile(io.BytesIO(data)), io.BytesIO()
        with zipfile.ZipFile(copy, 'w') as z:
            for name in source.namelist():
                if name != 'OEBPS/\u00e9.xhtml':
                    z.writestr(name, source.read(name))
        book = epub.parse_epub(copy)
        self.assertEqual(book['content']['documents'][0]['sentences'], ['One.'])
        self.assertEqual(book['files'], [{'path': 'OEBPS/be\u0301.png'}])
        self.assertEqual(epub.read_file(copy, book['files'], 0), (png_bytes(), 'image/png'))

    def test_a_package_file_that_is_not_quite_xml(self):
        source, copy = zipfile.ZipFile(io.BytesIO(make_epub())), io.BytesIO()
        with zipfile.ZipFile(copy, 'w') as z:
            for name in source.namelist():
                text = source.read(name).decode()
                if name.endswith('.opf'):
                    text = '\n<?xml version="1.0"?><!DOCTYPE package [<!ENTITY a "b">]>' + text.replace('Extra Step', 'Extra&nbsp;Step &amp; more')
                z.writestr(name, text)
        self.assertEqual(epub.parse_epub(copy)['title'], 'The Extra Step & more')

    def test_malformed_html_and_entities(self):
        page = page_of('<p>Caf&eacute;&nbsp;bar<p>Next <i>one</b></i></p></div>')
        self.assertEqual(page['sentences'], ['Café bar', 'Next one'])

    def test_markup_that_python_cannot_parse(self):
        number = '9' * 5000
        body = f'<p>One.</p><![ x</p><p>Two.&#{number};</p><p style="width: {number}px">Three.</p><!--<![endif]--><p>Four.</p>'
        for toc in (None, [(f'One <![ x> &#{number};', 'one.xhtml')]):
            book = epub.parse_epub(io.BytesIO(make_epub({'one.xhtml': body}, toc=toc, head=f'<style>p {{width: {number}px}}</style>')))
            self.assertEqual(book['content']['documents'][0]['sentences'], ['One.', 'Two.\ufffd', 'Three.', 'Four.'])
        with mock.patch('player.epub._contents', side_effect=AssertionError), self.assertLogs('player.epub', 'ERROR'):
            with self.assertRaisesRegex(epub.EpubError, 'damaged'):
                epub.parse_epub(io.BytesIO(make_epub()))

    def test_small_files_that_unpack_to_much(self):
        for method in (zipfile.ZIP_BZIP2, zipfile.ZIP_LZMA):
            packed = io.BytesIO()
            with zipfile.ZipFile(packed, 'w', method) as z:
                z.writestr('META-INF/container.xml', ' ' * 1000)
            with self.assertRaisesRegex(epub.EpubError, 'damaged'):
                epub.parse_epub(packed)
        style = '@import "big.css";' * 100
        data = make_epub(head=f'<style>{style}</style>', extra={'OEBPS/big.css': ' ' * 5000})
        with mock.patch.multiple('player.epub', MAX_STYLE_BYTES=4000, MAX_READ_BYTES=100_000):
            with self.assertRaisesRegex(epub.EpubError, 'too long'):
                epub.parse_epub(io.BytesIO(data))
        with mock.patch('player.epub.MAX_SENTENCES', 5), self.assertRaisesRegex(epub.EpubError, 'too long'):
            epub.parse_epub(io.BytesIO(make_epub()))

    def test_reading_takes_no_longer_than_the_limit(self):
        for documents in (None, {'one.xhtml': '<b>x</b>' * 1000}):
            with mock.patch('player.epub.MAX_SECONDS', -1), self.assertRaisesRegex(epub.EpubError, 'too long'):
                epub.parse_epub(io.BytesIO(make_epub(documents)))

    def test_nothing_postgres_cannot_store(self):
        css = r'a::before {content: "\d800"} @media (a: "\d800") {b {margin: 0}} @font-face {font-family: X; src: url(f.ttf); font-weight: "\d800"}'
        body = '<p>&#xD800;&#0;One.\0</p><p style="content: \'\\d800\'">Two.</p>'
        for encoding in ('utf-8', 'unicode_escape'):
            page = f'<?xml version="1.0" encoding="{encoding}"?><html><head><style>{css}</style></head><body>{body}</body></html>'
            data = make_epub({'one.xhtml': ''}, extra={'OEBPS/f.ttf': b'x', 'OEBPS/one.xhtml': page})
            book = json.dumps(epub.parse_epub(io.BytesIO(data)))
            self.assertIn('One.', book)
            self.assertNotRegex(book, r'\\u0000|\\ud[89a-f]')

    def test_unclosed_tags(self):
        self.assertEqual(len(page_of('<p>One' * 2000)['sentences']), 2000)
        with self.assertRaisesRegex(epub.EpubError, 'damaged'):
            page_of('<i>x' * 2000)

    def test_chapters_follow_the_table_of_contents(self):
        documents = {
            'cover.xhtml': '<p>Copyright</p>',
            'a.xhtml': '<h2 id="c1">1</h2><p>First.</p><h2><a id="c2"/>2</h2><p>Second.</p>',
            'b.xhtml': '<p>Second goes on in another file.</p>',
        }
        toc = [('One', 'a.xhtml#c1'), ('Two', 'a.xhtml#c2')]
        self.assertEqual(parse(documents, toc=toc)['content']['chapters'], [0, 1, 3])
        self.assertEqual(parse(documents)['content']['chapters'], [0, 1, 5])

    def test_keeps_the_table_of_contents(self):
        documents = {
            'cover.xhtml': '<img src="a.png"/>',
            'a.xhtml': '<h2 id="c1">1</h2><p>First.</p><h2><a name="c 2"></a>2</h2><p>Second.</p>',
            'end.xhtml': '<img src="a.png"/>',
        }
        toc = [
            ('Cover', 'cover.xhtml'), ('One &amp; &lt;b&gt;', 'a.xhtml#c1'), ('Two', 'a.xhtml#c%202'), ('No such place', 'a.xhtml#c3'),
            ('Gone', 'gone.xhtml'), ('Elsewhere', 'http://evil/a.xhtml'), (' ', 'a.xhtml'), ('x' * 400, 'end.xhtml'),
        ]
        content = parse(documents, toc=toc, extra={'OEBPS/a.png': png_bytes()})['content']
        self.assertEqual([(e['title'], e['level'], e['document'], e['sentence']) for e in content['contents']], [
            ('Cover', 0, 0, 0), ('One & <b>', 0, 1, 0), ('Two', 0, 1, 2), ('No such place', 0, 1, 0), ('x' * 300, 0, 2, 4),
        ])
        self.assertEqual(content['chapters'], [0, 2])
        self.assertEqual(parse()['content']['contents'], [])
        with mock.patch('player.epub.MAX_CONTENTS', 2):
            self.assertEqual(len(parse(documents, toc=toc)['content']['contents']), 2)

    def test_levels_of_the_table_of_contents(self):
        nav = '<nav epub:type="toc"><ol><li><a href="one.xhtml">Part</a><ol><li><a href="two.xhtml">Sub</a></li></ol></li></ol></nav>'
        deep = f'<nav>{"<ol>" * 40}<a href="one.xhtml">Deep</a></nav>'
        for body, levels in ((nav, [0, 1]), (deep, [epub.MAX_LEVEL])):
            with zipfile.ZipFile(io.BytesIO(make_epub(toc=[]))) as source, zipfile.ZipFile(copy := io.BytesIO(), 'w') as z:
                for name in source.namelist():
                    z.writestr(name, document(body) if name.endswith('nav.xhtml') else source.read(name))
            contents = epub.parse_epub(copy)['content']['contents']
            self.assertEqual([entry['level'] for entry in contents], levels)

    def test_links_lead_to_places_in_the_book(self):
        documents = {
            'a.xhtml': '<p><a href="#x">Here</a> <a class="l" href="sub/b.xhtml#y%20z">there</a> <a href="sub/b.xhtml">start</a>.</p>',
            'gone.txt': '',
            'sub/b.xhtml': '<p><a id="y z" href="../a.xhtml#">Back</a> <a href="../nav.xhtml">list</a> <a href="../a.png">map</a>.</p>',
        }
        # One that isn't a page, so it is left out of the documents.
        extra = {'OEBPS/gone.txt': 'words', 'OEBPS/a.png': png_bytes()}
        a, b = parse(documents, toc=[], extra=extra)['content']['documents']
        self.assertEqual(re.findall('<a[^>]*>', a['html']), ['<a data-to="0#x">', '<a class="l" data-to="1#y z">', '<a data-to="1#">'])
        self.assertEqual(re.findall('<a[^>]*>', b['html']), ['<a id="y z" data-to="0#">', '<a>', '<a>'])
        self.assertEqual((a['sentences'], b['sentences']), (['Here there start.'], ['Back list map.']))
        page = parse({'a.xhtml': '<p><a href="gone.txt#x">Gone</a>.</p>', 'gone.txt': ''}, extra=extra)['content']['documents']
        self.assertEqual(page[0]['html'], '<p><a><x-s data-s="0">Gone</x-s></a><x-s data-s="0">.</x-s></p>')

    def test_links_cannot_be_anything_else(self):
        for href in (
            'javascript:alert(1)', ' JavaScript:alert(1)//#one', 'java&#10;script:x()', '&#1;javascript:x()', '//evil/one.xhtml', '/one.xhtml',
            '\\\\evil/one.xhtml', 'https://evil/../../../OEBPS/one.xhtml', 'data:text/html,x', '%6aavascript:x()', '../../one.xhtml', '',
            'one.xhtml%00', 'mailto:a@b.c',
        ):
            with self.subTest(href):
                self.assertEqual(page_of(f'<p><a href="{href}">Go</a></p>')['html'], '<p><a><x-s data-s="0">Go</x-s></a></p>')

    def test_ids_of_links_stay_in_their_attribute(self):
        for name, written in (
            ('&quot; onclick=&quot;x()', '&quot; onclick=&quot;x()'),
            ('%22%3E%3Cscript%3Ex()%3C/script%3E', '&quot;&gt;&lt;script&gt;x()&lt;/script&gt;'),
            ("'&amp;quot;", '&#x27;&amp;quot;'),
            ('a%00b&#0;\0', 'ab\ufffd'), ('a%ED%A0%80', 'a\ufffd\ufffd\ufffd'), ('&#xD800;', '\ufffd'), ('1#2', '1#2'),
        ):
            with self.subTest(name):
                self.assertEqual(
                    page_of(f'<p><a href="one.xhtml#{name}">Go</a></p>')['html'], f'<p><a data-to="0#{written}"><x-s data-s="0">Go</x-s></a></p>',
                )

    def test_links_cannot_be_imitated(self):
        page = page_of(
            '<p title="data-to=&quot;0#x&quot;"><a data-to="0#x" data-note="" name="&quot;&gt;&lt;script&gt;">One</a> &lt;a data-to="0#x"&gt; '
            '<span data-to="0#x">(\'one.xhtml\', \'x\', False)</span></p>'
        )
        self.assertEqual(page['html'], (
            '<p title="data-to=&quot;0#x&quot;"><a id="&quot;&gt;&lt;script&gt;"><x-s data-s="0">One</x-s></a><x-s data-s="0"> '
            '&lt;a data-to="0#x"&gt; </x-s><span><x-s data-s="0">(\'one.xhtml\', \'x\', False)</x-s></span></p>'
        ))

    def test_a_place_marked_in_the_old_way(self):
        html = page_of('<p><a name="x"></a>One <a name="y" id="z">two</a> <a name="w" id="">three</a>. <img name="v" src=""/></p>')['html']
        self.assertEqual(re.findall('<a[^>]*>', html), ['<a id="x">', '<a id="z">', '<a id="w">'])

    def test_links_that_are_the_numbers_of_footnotes(self):
        def notes(body):
            return ['data-note' in tag for tag in re.findall('<a[^>]*>', page_of(body)['html'])]
        for body in (
            '<p>So.<a epub:type="noteref" href="#n"><b>1</b></a></p>', '<p>So. <a role="doc-noteref" href="#n">1</a></p>',
            '<p>So.<sup epub:type="noteref"><a href="#n">1</a></sup></p>', '<p>So.<sup><a href="#n">1</a></sup></p>',
            '<p>So.<a href="#n"><sup>1</sup></a></p>', '<p>So <sup><i><a href="#n">1</a></i></sup></p>',
            '<p>So <a href="#n"><i><sup>*</sup></i></a></p>', '<p>So<a href="#n">[12]</a></p>',
        ):
            with self.subTest(body):
                self.assertEqual(notes(body), [True])
        for body in (
            # The note itself, whose number leads back; a page; and a chapter.
            '<p><a href="#r">[1]</a> The note.</p>', '<p><sup><a href="#r">1</a></sup> The note.</p>', '<p>See page <a href="#p">12</a>.</p>',
            '<p><a href="#c">7</a></p>', '<p>He <a href="#x">went</a> on.<sup>1</sup></p>', '<p>He <a href="#x">went<sup>1</sup></a> on.</p>',
        ):
            with self.subTest(body):
                self.assertEqual(notes(body), [False])

    def test_no_more_links_than_the_limit(self):
        with mock.patch('player.epub.MAX_LINKS', 2):
            html = page_of('<p>' + '<a href="#x">a</a>' * 4 + '</p>')['html']
        self.assertEqual((html.count('data-to'), html.count('<a')), (2, 4))

    def test_many_links_are_not_slow(self):
        body = '<p>' + 'Word <a href="#x"><sup>1</sup></a>' * 20_000 + '</p>'
        started = time.monotonic()
        self.assertEqual(page_of(body)['html'].count('data-note'), 20_000)
        self.assertLess(time.monotonic() - started, 10)

    def test_epub2_table_of_contents(self):
        ncx = (
            '<?xml version="1.0"?><!DOCTYPE ncx PUBLIC "-//NISO//DTD ncx 2005-1//EN" "http://x/ncx.dtd">'
            '<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/"><navMap><navPoint><navLabel><text>Part</text></navLabel>'
            '<content src="one.xhtml"/><navPoint><navLabel><text>Sub</text></navLabel><content src="two.xhtml"/>'
            '</navPoint></navPoint></navMap></ncx>'
        )
        content = parse(ncx=ncx)['content']
        self.assertEqual(content['chapters'], [0, 5])
        self.assertEqual(content['contents'], [
            {'title': 'Part', 'level': 0, 'document': 0, 'sentence': 0}, {'title': 'Sub', 'level': 1, 'document': 1, 'sentence': 5},
        ])

    def test_pictures(self):
        extra = {'OEBPS/img/a b.png': png_bytes(), 'OEBPS/img/x.svg': '<svg/>'}
        body = (
            '<p>Look<img src="img/a%20b.png" alt="A map" width="40"/></p><img src="gone.png"/>'
            '<svg width="100%" viewBox="0 0 1 1"><image width="9" xlink:href="img/x.svg"/></svg>'
        )
        data = make_epub({'one.xhtml': body}, extra=extra)
        book = epub.parse_epub(io.BytesIO(data))
        self.assertEqual(book['files'], [{'path': 'OEBPS/img/a b.png'}, {'path': 'OEBPS/img/x.svg'}])
        self.assertEqual(book['content']['documents'][0]['html'], (
            '<p><x-s data-s="0">Look</x-s><img data-file="0" alt="A map" width="40"></p><img data-file="1">'
        ))
        self.assertEqual(epub.read_file(io.BytesIO(data), book['files'], 0), (png_bytes(), 'image/png'))
        self.assertIsNone(epub.read_file(io.BytesIO(data), book['files'], 2))

    def test_refuses_what_it_cannot_read(self):
        no_book = io.BytesIO()
        with zipfile.ZipFile(no_book, 'w') as z:
            z.writestr('a.txt', 'a')
        for data, message in (
            (b'not a zip', "isn't an EPUB"),
            (no_book.getvalue(), "isn't an EPUB"),
            (make_epub({'one.xhtml': '<img src="a.png"/>'}, extra={'OEBPS/a.png': png_bytes()}), 'no text'),
        ):
            with self.subTest(message), self.assertRaisesRegex(epub.EpubError, message):
                epub.parse_epub(io.BytesIO(data))

    def test_a_file_that_was_cut_off(self):
        pages = {'one.xhtml': '<p>First page.</p><img src="a.png"/>', 'two.xhtml': '<p>Second page.</p>'}
        data = make_epub(pages, extra={'OEBPS/a.png': png_bytes(), 'OEBPS/z.txt': 'last'})
        with zipfile.ZipFile(io.BytesIO(data)) as z:
            two, last = z.getinfo('OEBPS/two.xhtml').header_offset, z.infolist()[-1].header_offset
        # Without its index, and in the middle of the last file: all of the book is there.
        for end in (data.index(b'PK\x01\x02'), last + 20):
            book = epub.parse_epub(io.BytesIO(data[:end]))
            self.assertEqual([d['sentences'] for d in book['content']['documents']], [['First page.'], ['Second page.']])
            self.assertEqual(epub.read_file(io.BytesIO(data[:end]), book['files'], 0), (png_bytes(), 'image/png'))
        # In the middle of a page: the pages before it.
        book = epub.parse_epub(io.BytesIO(data[:two + 40]))
        self.assertEqual([d['sentences'] for d in book['content']['documents']], [['First page.']])
        with self.assertRaisesRegex(epub.EpubError, "isn't an EPUB"):
            epub.parse_epub(io.BytesIO(data[:60]))

    def test_limits_what_a_file_unpacks_to(self):
        with mock.patch.object(epub, 'MAX_TEXT_BYTES', 300), self.assertRaisesRegex(epub.EpubError, 'too long'):
            parse()


class StyleTests(PlainTestCase):
    def test_keeps_the_layout(self):
        css = '.v > p:first-child::first-letter{float:left;font-size:3em}\n'
        self.assertEqual(css_of(css), css)
        self.assertEqual(css_of('@media (min-width: 9em) { p { margin: 0 !important } }'), '@media (min-width: 9em) {p{margin:0!important}\n}\n')

    def test_style_sheets_of_a_page(self):
        extra = {
            'OEBPS/css/a.css': '@import "b.css"; @import url(http://evil/c.css); p{margin:0}',
            'OEBPS/css/b.css': '@import "a.css"; i{margin:1px}',
        }
        head = '<link rel="stylesheet" href="css/a.css"/><link rel="alternate stylesheet" href="css/b.css"/><style>b{margin:2px}</style>'
        content = parse(extra=extra, head=head)['content']
        self.assertEqual(content['styles'], ['i{margin:1px}\np{margin:0}\n', 'b{margin:2px}\n'])
        self.assertEqual([d['styles'] for d in content['documents']], [[0, 1], [0, 1]])

    def test_leaves_out_what_loads_or_escapes(self):
        for css in (
            'p{color:#000}', 'p{background:#fff url(a.png)}', 'p{list-style-image:url(//evil)}', 'p{content:u\\72l(//evil)}',
            'p{--x:url(//evil)}', 'p{border-image:var(--x)}', 'p{content:image-set("//evil" 1x)}', 'p{position:fixed}',
            ':host{margin:0}', ':is(:host, p){margin:0}', '@page{margin:0}', '@import url(//evil);', '@supports (a:url(//evil)){p{margin:0}}',
            'p{width:expression(alert(1))}', 'p{-moz-binding:url(x)}', '@media{',
        ):
            with self.subTest(css):
                self.assertNotRegex(css_of(css), 'evil|margin|color|fixed|url|expression')

    def test_what_would_not_fit_the_box(self):
        for css, expected in (
            # Nothing scrolls up and down on its own, or is cut off instead.
            ('height:9em;overflow-y:scroll;margin:0', 'overflow:auto hidden;margin:0'),
            ('max-height:9em;overflow: hidden auto', 'overflow:auto hidden'),
            ('height:9em;overflow:hidden', 'height:9em;overflow:hidden'),
            ('overflow-wrap:anywhere', 'overflow-wrap:anywhere'),
            ('max-width:20%', 'max-width:min(20%,100%)'),
            ('max-width: 600px !important', 'max-width:min(600px,100%)!important'),
            ('max-width:none', 'max-width:100%'),
            ('max-width:inherit', 'max-width:inherit'),
            ('white-space:pre', 'white-space:pre-wrap'),
            ('white-space:nowrap', 'white-space:normal'),
            ('white-space:pre-line', 'white-space:pre-line'),
            ('position:absolute;margin:0', 'margin:0'),
            ('position:relative', 'position:relative'),
        ):
            with self.subTest(css):
                self.assertEqual(css_of(f'p{{{css}}}'), f'p{{{expected}}}\n')

    def test_nothing_reaches_what_is_around_the_book(self):
        for css in (
            # Read with the bracket after it, which leaves the rule open.
            'p{a:b\\\n}\n;background-image:url(https://evil.example/x);x{y:z}',
            'p{margin:1px\\\n;padding:0}',
            'p\\\n{margin:0}',
            '@media screen\\\n{p{margin:0}}',
            # A declaration for tinycss2, and a rule or two declarations for browsers.
            'div{a:{}:is(:host,&),\\\n}\nq{contain:none!important;a:{} position:fixed!important}',
            'p{a:{} position:fixed}',
            'p{a:is(:host)}',
            # Put together from what a namespace was taken out of.
            ':ho*|st{margin:0}', ':ho|st{margin:0}', ':is(:ho*|st){margin:0}', ':|host{margin:0}', 'a|:host{margin:0}',
            ':ho/**/st{margin:0}', ':h\\6fst{margin:0}', '&{margin:0}', '::slotted(p){margin:0}', '@media (a:{}){p{margin:0}}',
        ):
            with self.subTest(css):
                self.assertNotRegex(css_of(css), r'host|url|slotted|fixed|\\|&|\{\}')

    def test_style_sheets_for_something_else_than_the_screen(self):
        extra = {'OEBPS/a.css': 'p{display:none}'}
        head = (
            '<link rel="stylesheet" href="a.css" media="print, handheld"/><style media="amzn-kf8">i{margin:0}</style>'
            '<style media="}b{margin:0}">b{margin:0}</style><style>@import "a.css" layer(x) print; @import url(a.css) all;</style>'
        )
        self.assertEqual(parse(extra=extra, head=head)['content']['styles'], [
            '@media print, handheld{p{display:none}\n}\n', '@media amzn-kf8{i{margin:0}\n}\n',
            '@media print{p{display:none}\n}\np{display:none}\n',
        ])

    def test_namespaces(self):
        css = (
            '@namespace epub "http://www.idpf.org/2007/ops";section[epub|type~="dedication"], .v{margin:0}'
            ':not([epub|type]) svg|a, *|b, [*|type]{margin:0}'
        )
        self.assertEqual(css_of(css), (
            'section[epub\\:type~="dedication"], .v{margin:0}\n:not([epub\\:type]) a, b, [type]{margin:0}\n'
        ))
        self.assertIn('<section epub:type="dedication">', page_of('<section epub:type="dedication"><p>To you.</p></section>')['html'])

    def test_the_root_is_the_html_of_the_book(self):
        self.assertEqual(css_of(':root{margin:0}html:root p{margin:0}'), 'html{margin:0}\nhtml p{margin:0}\n')

    def test_fonts(self):
        mine = font_alias('my font')
        css = (
            "@font-face{font-family:'My  Font';src:url(http://evil/a.ttf),url(f.otf) format('opentype');font-weight:700}"
            '@font-face{font-family:Gone;src:url(gone.ttf)}'
            'p{font-family:My Font,serif}i{font:italic 1em/1.5 "My Font",Georgia}b{font:inherit}'
        )
        content = parse({'one.xhtml': '<p>Text.</p>'}, head=f'<style>{css}</style>', extra={'OEBPS/f.otf': b'font'})['content']
        self.assertEqual(content['fonts'], [{'family': mine, 'file': 0, 'weight': '700'}])
        self.assertEqual(content['styles'], [
            f'p{{font-family:{mine},My Font,serif}}\ni{{font:italic 1em/1.5 {mine}, "My Font", {font_alias("Georgia")},Georgia}}\n'
            'b{font:inherit}\n'
        ])
        for size in ('bold large', '700 medium', 'oblique 9deg 1em / 1.2', 'x-large/120%'):
            self.assertEqual(css_of(f'p{{font:{size} X}}'), f'p{{font:{size} {font_alias("X")}, X}}\n')

    def test_scrambled_fonts(self):
        font = bytes(range(256)) * 6
        uid = BOOK_ID.encode()
        for method, key, length in (
            (epub.IDPF, hashlib.sha1(uid).digest(), 1040),
            (epub.ADOBE, uuid.UUID(BOOK_ID).bytes, 1024),
        ):
            with self.subTest(method):
                scrambled = bytes(b ^ key[i % len(key)] if i < length else b for i, b in enumerate(font))
                encryption = (
                    f'<e><EncryptedData><EncryptionMethod Algorithm="{method}"/><CipherReference URI="OEBPS/f.ttf"/></EncryptedData></e>'
                )
                data = make_epub(
                    head='<style>@font-face{font-family:F;src:url(f.ttf)}</style>',
                    extra={'OEBPS/f.ttf': scrambled, 'META-INF/encryption.xml': encryption},
                )
                files = epub.parse_epub(io.BytesIO(data))['files']
                self.assertEqual(epub.read_file(io.BytesIO(data), files, 0), (font, 'font/ttf'))


class AlignTests(PlainTestCase):
    def setUp(self):
        self.book = BookIndex(parse()['content'])

    def test_finds_a_chapter_in_the_book(self):
        # Sentences 5 to 9: the heading and four sentences of chapter two.
        cues = align(self.book, spoken(['Chapter 2.', *CHAPTER_TWO]))
        self.assertEqual([s for s, _ in cues], [5, 6, 7, 8, 9])
        for (_, time), expected in zip(cues, (0, 4, 8, 12, 16)):
            self.assertAlmostEqual(time, expected, delta=0.5)

    def test_misheard_words(self):
        heard = [s.replace('lighthouse', 'light house').replace('ship', 'sheep').replace('slower', 'lower') for s in CHAPTER_ONE]
        cues = dict(align(self.book, spoken(heard)))
        self.assertAlmostEqual(cues[3], 8, delta=0.5)
        self.assertAlmostEqual(cues[4], 12, delta=0.5)

    def test_an_intro_is_not_taken_for_the_chapter_before(self):
        intro = 'This recording is presented by the harbor press for listeners at home everywhere.'
        cues = align(self.book, spoken([intro, *CHAPTER_TWO]))
        self.assertEqual(cues[0][0], 5)
        self.assertAlmostEqual(dict(cues)[6], 4, delta=0.5)

    def test_a_track_of_two_chapters(self):
        cues = align(self.book, spoken([*CHAPTER_ONE, *CHAPTER_TWO]))
        self.assertAlmostEqual(dict(cues)[9], 28, delta=0.5)

    def test_times_never_go_back(self):
        cues = align(self.book, spoken([*CHAPTER_ONE, CHAPTER_ONE[0], *CHAPTER_TWO]))
        self.assertEqual(cues, sorted(cues))
        self.assertEqual([t for _, t in cues], sorted(t for _, t in cues))

    def test_something_else_does_not_match(self):
        self.assertEqual(align(self.book, spoken(['Welcome back to the show, today we talk about tax returns.'] * 5)), [])
        self.assertEqual(align(self.book, []), [])


class SearchTests(PlainTestCase):
    def test_quotes_and_capitals_and_what_is_not_seen(self):
        sentences = ['\u201cI don\u2019t know,\u201d she  said.', 'An \u0130stanbul mo\u00adrning.']
        for query in ('"i don\'t KNOW,"', '\u201cI don\u2019t'):
            wanted = booksearch._folded(booksearch.plain(query))
            self.assertEqual(list(booksearch._matches(sentences, wanted)), [(0, '\u201cI don\u2019t know,\u201d she said.')])
        self.assertEqual(list(booksearch._matches(sentences, 'morning')), [(1, 'An \u0130stanbul morning.')])

    def test_a_long_book_takes_no_time(self):
        sentences = ['\u201cShe wouldn\u2019t say what it was, and nobody in the whole of the village asked her about it.\u201d'] * 26000
        started = time.monotonic()
        self.assertEqual(list(booksearch._matches(sentences, 'needle')), [])
        self.assertLess(time.monotonic() - started, 1)

    def test_a_long_sentence_is_cut_around_the_match(self):
        sentence = 'before ' * 50 + 'needle' + ' after' * 50 + '.'
        [(_, text)] = booksearch._matches([sentence], 'needle')
        self.assertRegex(text, r'^\u2026(before )+needle( after)+\u2026$')
        self.assertLessEqual(len(text), booksearch.MAX_TEXT)
        [(_, text)] = booksearch._matches(['x' * 500 + 'needle'], 'needle')
        self.assertEqual(text, '\u2026' + 'x' * 80 + 'needle')


class EbookApiTests(ApiTestCase):
    def setUp(self):
        self.user = self.make_user()
        self.client.force_login(self.user)
        self.playlist = Playlist.objects.create(name='The Extra Step', owner=self.user)
        self.one, self.two = (self.make_track(self.user, name=f'Chapter {n}', type='audiobook') for n in (1, 2))
        for order, track in enumerate((self.one, self.two)):
            PlaylistItem.objects.create(playlist=self.playlist, track=track, order=order)
        self.url = f'/api/playlists/{self.playlist.id}/ebook/'

    def transcribe(self, track, sentences):
        Transcript.objects.update_or_create(track=track, defaults={'content': srt(spoken(sentences)), 'status': 'completed'})

    def upload(self, data=None, name='book.epub', client=None):
        return (client or self.client).post(self.url, {'file': SimpleUploadedFile(name, data or make_epub())})

    def statuses(self, response):
        return [t['status'] for t in response.json()['ebook']['tracks']]

    def test_upload_lines_up_what_is_transcribed_and_queues_the_rest(self):
        self.transcribe(self.one, CHAPTER_ONE)
        self.assertIsNone(self.client.get(f'/api/playlists/{self.playlist.id}/').json()['ebook_id'])
        response = self.upload()
        self.assertEqual(response.status_code, 201)
        self.assertEqual(response.json()['ebook']['title'], 'The Extra Step')
        self.assertEqual(self.statuses(response), ['ready', 'waiting'])
        self.assertEqual(self.two.transcript.status, 'pending')
        self.assertEqual(self.client.get(f'{self.url}sync/').json()['waiting'], [self.two.id])
        ebook_id = response.json()['ebook']['id']
        self.assertEqual(self.client.get(f'/api/playlists/{self.playlist.id}/').json()['ebook_id'], ebook_id)

        # The worker finishes the other one.
        self.transcribe(self.two, CHAPTER_TWO)
        self.assertEqual(self.statuses(self.client.get(self.url)), ['ready', 'ready'])
        tracks = self.client.get(f'{self.url}sync/').json()['tracks']
        self.assertEqual([t['track_id'] for t in tracks], [self.one.id, self.two.id])
        self.assertEqual(tracks[1]['cues'][-1][0], 9)

    def found(self, query, client=None, **params):
        hits = (client or self.client).get('/api/transcripts/search/', {'q': query, **params}).json()
        return [(hit['track']['id'], round(hit['start_time']), hit['text']) for hit in hits]

    def test_search_is_in_the_words_of_the_book(self):
        heard = [s.replace('lighthouse keeper', 'light house keeper') for s in CHAPTER_ONE]
        self.transcribe(self.one, heard)
        self.assertEqual(self.found('light house keeper'), [(self.one.id, 0.0, heard[0])])
        self.upload()
        self.assertEqual(self.found('light house keeper'), [])
        hit = (self.one.id, 0.0, CHAPTER_ONE[0])
        self.assertEqual(self.found('Lighthouse  KEEPER'), [hit])
        self.assertEqual(self.found('lighthouse keeper', playlist_id=self.playlist.id), [hit])
        [with_playlist] = self.client.get('/api/transcripts/search/', {'q': 'lighthouse keeper', 'in_playlists': 1}).json()
        self.assertEqual((with_playlist['playlist']['id'], with_playlist['start_time_formatted']), (self.playlist.id, '00:00:00'))
        # One hit for a sentence; the next one starts four seconds later.
        self.assertEqual([start for _, start, _ in self.found('he')], [0.0, 4.0, 8.0, 12.0])
        self.assertEqual(self.found('been wrong. On the day'), [(self.one.id, 4.0, f'{CHAPTER_ONE[1]} {CHAPTER_ONE[2]}')])
        # Not read in this audio: the second chapter isn't lined up.
        self.assertEqual(self.found('schoolteacher'), [])
        self.transcribe(self.two, ['Something else entirely was said by the schoolteacher in this one.'] * 4)
        self.client.get(self.url)
        # Not from the book, so by its transcript.
        self.assertEqual(len(self.found('schoolteacher')), 4)
        elsewhere = Playlist.objects.create(name='Elsewhere', owner=self.user)
        self.assertEqual(self.found('lighthouse keeper', playlist_id=elsewhere.id), [])

    def test_search_of_a_book_that_is_shared(self):
        self.transcribe(self.one, CHAPTER_ONE)
        self.upload()
        friend = self.make_user('friend')
        client = self.client_class()
        client.force_login(friend)
        self.assertEqual(self.found('lighthouse', client), [])
        self.playlist.accessors.add(friend)
        self.assertEqual(self.found('lighthouse', client), [(self.one.id, 0.0, CHAPTER_ONE[0])])

    def test_search_of_what_is_not_from_the_book(self):
        # Another story follows in the same file.
        after = ['Then the lighthouse was sold to a man who grew orchids in it.', 'He kept them warm with the old lamp.']
        self.transcribe(self.one, CHAPTER_ONE)
        Transcript.objects.filter(track=self.one).update(content=srt([*spoken(CHAPTER_ONE), *spoken(after, start=100.0)]))
        self.upload()
        self.assertEqual(self.found('lighthouse'), [(self.one.id, 0, CHAPTER_ONE[0]), (self.one.id, 100, after[0])])

    def test_search_in_a_playlist_goes_by_its_own_book(self):
        self.transcribe(self.one, CHAPTER_ONE)
        self.upload()
        other = Playlist.objects.create(name='Another edition', owner=self.user)
        PlaylistItem.objects.create(playlist=other, track=self.one, order=0)
        text = [s.replace('lighthouse', 'light-tower') for s in CHAPTER_ONE]
        edition = make_epub({'one.xhtml': ''.join(f'<p>{s}</p>' for s in text)})
        self.client.post(f'/api/playlists/{other.id}/ebook/', {'file': SimpleUploadedFile('b.epub', edition)})
        self.assertEqual(self.found('light-tower', playlist_id=other.id), [(self.one.id, 0, text[0])])
        self.assertEqual(self.found('light-tower', playlist_id=self.playlist.id), [])

    def test_search_goes_by_transcript_when_it_takes_long(self):
        heard = [s.replace('lighthouse', 'light house') for s in CHAPTER_ONE]
        self.transcribe(self.one, heard)
        self.upload()
        with mock.patch('player.booksearch.MAX_SECONDS', 0):
            self.assertEqual(self.found('light house'), [(self.one.id, 0.0, heard[0])])

    def test_lines_up_again_only_when_a_transcript_changes(self):
        self.transcribe(self.one, CHAPTER_ONE)
        self.upload()
        with mock.patch('player.readalong.align') as again:
            self.client.get(self.url)
            again.assert_not_called()
        # Being made again: the old times stay until it is done.
        Transcript.objects.filter(track=self.one).update(status='pending')
        self.assertEqual(self.statuses(self.client.get(self.url))[0], 'ready')
        transcript = Transcript.objects.get(track=self.one)
        Transcript.objects.filter(pk=transcript.pk).update(
            status='completed', content=srt(spoken(['Something else entirely was said in this one.'] * 4)),
            updated_at=transcript.updated_at + timedelta(seconds=1),
        )
        self.assertEqual(self.statuses(self.client.get(self.url))[0], 'unmatched')

    def test_lining_up_takes_turns(self):
        for track, sentences in ((self.one, CHAPTER_ONE), (self.two, CHAPTER_TWO)):
            self.transcribe(track, sentences)
        with mock.patch('player.readalong.MAX_SECONDS', 0):
            self.assertEqual(sorted(self.statuses(self.upload())), ['aligning', 'ready'])
            waiting = self.client.get(f'{self.url}sync/')
            self.assertEqual((len(waiting.json()['tracks']), waiting.json()['waiting']), (2, []))

    def test_what_is_deleted_while_lining_up(self):
        for track, sentences in ((self.one, CHAPTER_ONE), (self.two, CHAPTER_TWO)):
            self.transcribe(track, sentences)

        def delete_first(*args):
            type(self.one).objects.filter(pk=self.one.pk).delete()
            return [[0, 0.0]]
        with mock.patch('player.readalong.align', delete_first):
            response = self.upload()
        self.assertEqual((response.status_code, self.statuses(response)), (201, ['ready']))

        Transcript.objects.update(updated_at=Transcript.objects.get().updated_at + timedelta(seconds=1))
        with mock.patch('player.readalong.align', lambda *args: Ebook.objects.all().delete() and []):
            self.assertEqual(self.client.get(f'{self.url}sync/').status_code, 200)

    def test_a_track_played_on_its_own(self):
        self.transcribe(self.one, CHAPTER_ONE)
        url = f'/api/tracks/{self.one.id}/ebook/sync/'
        self.assertIsNone(self.client.get(url).json()['id'])
        ebook_id = self.upload().json()['ebook']['id']
        self.assertEqual(self.client.get(url).json(), self.client.get(f'{self.url}sync/').json())
        self.assertEqual(self.client.get(url).json()['id'], ebook_id)
        self.client.force_login(self.make_user('stranger'))
        self.assertIsNone(self.client.get(url).json()['id'])
        self.assertEqual(self.client.get(f'/api/ebooks/{ebook_id}/content/').status_code, 404)

    def test_failed_and_new_tracks_can_be_transcribed(self):
        self.upload()
        Transcript.objects.filter(track=self.one).update(status='failed', error_message='No')
        new = self.make_track(self.user, name='Chapter 3', type='audiobook')
        PlaylistItem.objects.create(playlist=self.playlist, track=new, order=2)
        self.assertEqual(self.statuses(self.client.get(self.url)), ['missing', 'waiting', 'missing'])
        self.assertEqual(self.statuses(self.client.post(f'{self.url}transcribe/')), ['waiting'] * 3)

    def test_content_is_only_sent_once(self):
        url = f"/api/ebooks/{self.upload().json()['ebook']['id']}/content/"
        response = self.client.get(url)
        self.assertEqual([(d['first'], d['count']) for d in response.json()['documents']], [(0, 5), (5, 5)])
        self.assertNotIn('sentences', response.json()['documents'][0])
        again = self.client.get(url, headers={'If-None-Match': f'W/{response["ETag"]}'})
        self.assertEqual((again.status_code, again.content), (304, b''))

    def test_files_are_served_as_what_they_are(self):
        body = '<p>Look</p><img src="a.png"/><img src="fake.jpg"/>'
        extra = {'OEBPS/a.png': png_bytes(), 'OEBPS/fake.jpg': '<script>alert(1)</script>'}
        ebook_id = self.upload(make_epub({'one.xhtml': body}, extra=extra)).json()['ebook']['id']
        url = f'/api/ebooks/{ebook_id}/files/'
        response = self.client.get(f'{url}0/')
        self.assertEqual((response['Content-Type'], response.content), ('image/png', png_bytes()))
        fake = self.client.get(f'{url}1/')
        self.assertEqual((fake['Content-Type'], fake['X-Content-Type-Options']), ('image/jpeg', 'nosniff'))
        self.assertIn('sandbox', fake['Content-Security-Policy'])
        self.assertEqual(self.client.get(f'{url}2/').status_code, 404)
        self.client.force_login(self.make_user('stranger'))
        self.assertEqual(self.client.get(f'{url}0/').status_code, 404)

    def test_replacing_and_removing_deletes_the_file(self):
        self.upload()
        first = Ebook.objects.get()
        self.assertRegex(first.file.name, r'^ebooks/[0-9a-f]{32}\.epub$')
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.upload().status_code, 201)
        second = Ebook.objects.get()
        self.assertFalse(first.file.storage.exists(first.file.name))
        self.assertTrue(second.file.storage.exists(second.file.name))
        with self.captureOnCommitCallbacks(execute=True):
            self.assertEqual(self.client.delete(self.url).status_code, 200)
        self.assertFalse(second.file.storage.exists(second.file.name))
        self.assertIsNone(self.client.get(self.url).json()['ebook'])
        self.assertEqual(self.client.get(f'{self.url}sync/').json(), {'id': None, 'tracks': [], 'waiting': []})
        self.assertEqual(self.client.delete(self.url).status_code, 404)

    def download(self):
        response = self.client.get(f'/ebook/{Ebook.objects.get().id}/download/')
        return response, b''.join(response.streaming_content) if response.streaming else b''

    def test_the_owner_can_download_the_epub(self):
        data = make_epub()
        self.upload(data)
        response, body = self.download()
        self.assertEqual((response.status_code, body), (200, data))
        self.assertEqual(response['Content-Type'], 'application/epub+zip')
        self.assertEqual(response['Content-Disposition'], 'attachment; filename="The Extra Step.epub"')
        self.assertEqual(int(response['Content-Length']), len(data))

        # Like tracks, it isn't for the people the playlist is shared with.
        reader = self.make_user('reader')
        self.playlist.accessors.add(reader)
        self.client.force_login(reader)
        self.assertEqual(self.download()[0].status_code, 404)
        self.client.logout()
        self.assertIn('/login/', self.download()[0]['Location'])

    def test_the_name_of_a_downloaded_epub(self):
        self.upload()
        for title, header in (
            ('', 'attachment; filename="The Extra Step.epub"'),
            ('A "B"\r\nX: \x01y\x7f', 'attachment; filename="A \\"B\\" X: y.epub"'),
            ('Été', "attachment; filename*=utf-8''%C3%89t%C3%A9.epub"),
            # The joiners that are part of how Persian and Hindi are written.
            ('می\u200cخواهم', "attachment; filename*=utf-8''%D9%85%DB%8C%E2%80%8C%D8%AE%D9%88%D8%A7%D9%87%D9%85.epub"),
        ):
            Ebook.objects.update(title=title)
            self.assertEqual(self.download()[0]['Content-Disposition'], header)

    def test_refused_uploads_keep_the_old_book(self):
        self.upload()
        for data, name in ((b'junk', 'book.epub'), (make_epub(), 'book.pdf')):
            response = self.upload(data, name)
            self.assertEqual(response.status_code, 400)
            self.assertIn('file', response.json()['errors'])
        self.assertEqual(self.client.post(self.url).status_code, 400)
        self.assertEqual(Ebook.objects.count(), 1)

    def test_books_count_towards_the_storage_limit(self):
        data = make_epub()
        profile = self.user.userprofile
        profile.storage_limit_gb = len(data) * 1.5 / 1024 ** 3
        profile.save()
        self.assertEqual(self.upload(data).status_code, 201)
        self.assertEqual(self.client.get('/api/profile/').json()['storage']['usage'], len(data))
        # Replacing it frees the old one's space.
        self.assertEqual(self.upload(data).status_code, 201)
        self.assertIn('storage limit', self.upload(data + b'0' * len(data)).json()['error'])

    def test_people_it_is_shared_with_can_read_but_not_change_it(self):
        self.upload()
        reader = self.make_user('reader')
        self.client.force_login(reader)
        for path in ('', 'sync/'):
            self.assertEqual(self.client.get(f'{self.url}{path}').status_code, 404)
        self.playlist.accessors.add(reader)
        for path in ('', 'sync/'):
            self.assertEqual(self.client.get(f'{self.url}{path}').status_code, 200)
        self.assertEqual(self.upload().status_code, 404)
        self.assertEqual(self.client.delete(self.url).status_code, 404)
        self.assertEqual(self.client.post(f'{self.url}transcribe/').status_code, 404)

    def test_deleting_a_track_leaves_the_book(self):
        self.transcribe(self.one, CHAPTER_ONE)
        self.upload()
        self.one.delete()
        self.assertEqual(self.statuses(self.client.get(self.url)), ['waiting'])
        self.assertEqual(EbookSync.objects.count(), 0)

    def test_a_new_playlist_with_a_book(self):
        book = {'ebook': SimpleUploadedFile('book.epub', make_epub())}
        response = self.client.post('/api/playlists/', {'name': 'New', 'tracks': [self.one.id], **book})
        self.assertEqual(response.status_code, 201)
        ebook = Ebook.objects.get(playlist=response.json()['playlist']['id'])
        self.assertEqual(ebook.title, 'The Extra Step')
        self.assertEqual(self.one.transcript.status, 'pending')

        bad = {'ebook': SimpleUploadedFile('book.epub', b'junk')}
        response = self.client.post('/api/playlists/', {'name': 'Bad', 'tracks': [self.one.id], **bad})
        self.assertIn('ebook', response.json()['errors'])
        self.assertFalse(Playlist.objects.filter(name='Bad').exists())

    def upload_playlist(self, data):
        return self.client.post('/api/playlists/upload/', {
            'name': 'Uploaded', 'default_track_type': 'audiobook',
            'tracks': [SimpleUploadedFile('1.mp3', b'audio')], 'ebook': SimpleUploadedFile('book.epub', data),
        })

    def test_uploading_a_playlist_with_its_book(self):
        response = self.upload_playlist(make_epub())
        self.assertEqual(response.status_code, 201, response.content)
        ebook = Ebook.objects.get(playlist=response.json()['playlist']['id'])
        self.assertRegex(ebook.file.name, r'^ebooks/[0-9a-f]{32}\.epub$')
        self.assertTrue(ebook.file.storage.exists(ebook.file.name))
        self.assertEqual(Transcript.objects.get().status, 'pending')

        self.assertIn('ebook', self.upload_playlist(b'junk').json()['errors'])
        self.assertEqual(Playlist.objects.filter(name='Uploaded').count(), 1)

    def test_editing_a_playlist_changes_its_book(self):
        url = f'/api/playlists/{self.playlist.id}/'
        response = self.client.post(url, {'name': 'Same', 'ebook': SimpleUploadedFile('book.epub', make_epub())})
        self.assertEqual(response.status_code, 200)
        first = Ebook.objects.get().id
        self.client.post(url, {'name': 'Same'})
        self.assertEqual(Ebook.objects.get().id, first)
        self.client.post(url, {'name': 'Same', 'ebook': SimpleUploadedFile('book.epub', make_epub())})
        self.assertNotEqual(Ebook.objects.get().id, first)
        self.client.post(url, {'name': 'Same', 'remove_ebook': '1'})
        self.assertFalse(Ebook.objects.exists())

    def test_tracks_added_to_a_book_are_transcribed(self):
        self.upload()
        Transcript.objects.filter(track=self.one).update(status='failed', error_message='No')
        added = [self.make_track(self.user, name=f'Chapter {n}', type='audiobook') for n in (3, 4)]
        self.client.post(f'/api/playlists/{self.playlist.id}/tracks/', {'track_id': added[0].id}, content_type='application/json')
        ids = [self.one.id, self.two.id, *(t.id for t in added)]
        self.client.post(f'/api/playlists/{self.playlist.id}/', {'name': 'Same', 'tracks': ids})
        self.assertEqual([t.transcript.status for t in added], ['pending', 'pending'])
        # Not one that failed, without being asked.
        self.assertEqual(Transcript.objects.get(track=self.one).status, 'failed')
