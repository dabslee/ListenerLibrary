"""Makes the CSS of a book safe to use on this site, for player/epub.py.

A book keeps its layout and fonts. What it loses:

- everything that loads a file, except its own fonts: the address could be
  anywhere, and would tell that server who reads the book and when;
- text and background colors, which are the theme's (black text can't be read
  on a dark page);
- ways to reach outside the box the book is shown in.

The CSS is written again from what was parsed, so nothing a browser might read
differently gets through.
"""
import hashlib
import json
import posixpath
import re

import tinycss2


def font_alias(name):
    """What a font of the book is called here: its own name may be that of one
    of the site's fonts."""
    return f'book-{hashlib.sha1(name.casefold().encode()).hexdigest()[:12]}'


DROPPED_PROPERTIES = {
    'color', '-webkit-text-fill-color', '-webkit-text-stroke', '-webkit-text-stroke-color', 'forced-color-adjust',
    'color-scheme', 'filter', 'mix-blend-mode', 'behavior', '-moz-binding', 'cursor', 'pointer-events', 'z-index',
}
DROPPED_PREFIXES = ('--', 'background', 'animation', 'transition', '-webkit-animation', '-webkit-transition')
# Functions that load something, or whose result can't be known here.
DROPPED_FUNCTIONS = {
    'url', 'src', 'image', 'image-set', '-webkit-image-set', 'cross-fade', '-webkit-cross-fade', 'element', 'paint',
    'var', 'env', 'attr', 'expression', 'if',
}
# Names that aren't those of a font.
FONT_KEYWORDS = {
    'inherit', 'initial', 'unset', 'revert', 'revert-layer', 'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy',
    'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'math', 'emoji',
}
FONT_SIZES = {
    'xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large', 'smaller', 'larger',
}
# The element the book is shown in, and what is put in that from outside.
AROUND = {'host', 'host-context', 'slotted'}
# The signs there can be, apart from brackets. Not a lone backslash or a
# semicolon: those would be read with what is written after them.
VALUE_SIGNS = {',', '/', '+', '-', '*'}
SELECTOR_SIGNS = {'.', ':', ',', '>', '+', '-', '~', '*', '|', '=', '~=', '|=', '^=', '$=', '*='}
CONDITION_SIGNS = {',', ':', '.', '/', '+', '-', '*', '<', '>', '='}
GROUPS = {'media', 'supports', 'layer'}
OVERFLOWS = {'overflow', 'overflow-x', 'overflow-y', 'overflow-block', 'overflow-inline'}
FITTED = OVERFLOWS | {'max-width', 'white-space', 'text-wrap'}
HEIGHTS = {'height', 'max-height', 'block-size', 'max-block-size'}
SIDEWAYS = 'auto hidden'  # An `overflow`
MAX_FONTS = 300
MAX_IMPORTS = 5
# Of CSS in a book, in characters; what comes after is left out. Reading it is
# slow (10 seconds for this much), and real books have a tenth of it.
MAX_CSS = 400_000


def storable(text):
    """`text` without halves of a surrogate pair, which an escape can make and
    Postgres can't store in JSON."""
    return re.sub('[\ud800-\udfff]', '\ufffd', text)


def _blank(token):
    return token.type in ('whitespace', 'comment')


def _inside(token):
    return getattr(token, 'arguments', None) or getattr(token, 'content', None) or []


def _any(tokens, test):
    return any(test(t) or _any(_inside(t), test) for t in tokens)


def _is_foreign(token, signs):
    """Whether a token isn't one of those that a book's CSS is made of here:
    something that loads, that is for what is around the book, or that could
    end the declaration or rule it is in for a browser."""
    if token.type == 'literal':
        return token.value not in signs
    if token.type == 'ident':
        return token.lower_value in AROUND
    if token.type == 'function':
        return token.lower_name in DROPPED_FUNCTIONS or token.lower_name in AROUND
    return token.type in ('url', 'error', 'at-keyword', '{} block')


def _font_name(tokens):
    """The font a part of a font-family names, or None for a keyword."""
    tokens = [t for t in tokens if not _blank(t)]
    if len(tokens) == 1 and tokens[0].type == 'string':
        name = tokens[0].value
    elif tokens and all(t.type == 'ident' for t in tokens):
        name = ' '.join(t.value for t in tokens)
        if name.lower() in FONT_KEYWORDS:
            return None
    else:
        return None
    return ' '.join(name.split()) or None


def _split(tokens):
    parts = [[]]
    for token in tokens:
        if token.type == 'literal' and token.value == ',':
            parts.append([])
        else:
            parts[-1].append(token)
    return parts


def _after_size(tokens):
    """Where the font names start in `font: italic 1em/1.5 Some Font`, or None."""
    is_size = (
        t.type in ('percentage', 'function') or (t.type == 'dimension' and t.lower_unit not in ('deg', 'grad', 'rad', 'turn'))
        or (t.type == 'ident' and t.lower_value in FONT_SIZES)
        for t in tokens
    )
    end = next((i + 1 for i, found in enumerate(is_size) if found), None)
    if end is None:
        return None
    rest = [i for i in range(end, len(tokens)) if not _blank(tokens[i])]
    if len(rest) > 1 and tokens[rest[0]].type == 'literal' and tokens[rest[0]].value == '/':
        return rest[1] + 1
    return end


def _families(tokens, shorthand):
    """A font-family (or `font`) that tries the book's own fonts first."""
    out = []
    for i, part in enumerate(_split(tokens)):
        before = []
        if shorthand and i == 0:
            names = _after_size(part)
            if names is None:
                return tinycss2.serialize(tokens)
            before, part = part[:names], part[names:]
        name = _font_name(part)
        text = tinycss2.serialize(part)
        out.append(tinycss2.serialize(before) + (f' {font_alias(name)},' if name else '') + text)
    return ','.join(out)


def _is_value_foreign(token):
    return _is_foreign(token, VALUE_SIGNS)


def _is_condition_foreign(token):
    return _is_foreign(token, CONDITION_SIGNS)


def _is_sound(css):
    """Whether what was written still reads as it was meant."""
    def is_wrong(token):
        return token.type != '{} block' and _is_foreign(token, SELECTOR_SIGNS | CONDITION_SIGNS | {';', '!'}) and not (
            token.type == 'at-keyword' and token.lower_value in GROUPS)
    return not _any(tinycss2.parse_component_value_list(css), is_wrong)


def _declarations(content):
    kept = []
    for node in tinycss2.parse_declaration_list(content, skip_comments=True, skip_whitespace=True):
        if node.type != 'declaration':
            continue
        name = node.lower_name
        if name in DROPPED_PROPERTIES or name.startswith(DROPPED_PREFIXES) or _any(node.value, _is_value_foreign):
            continue
        if name == 'position' and _any(node.value, lambda t: _is_ident(t, 'fixed', 'sticky', 'absolute')):
            continue
        if name in ('font', 'font-family'):
            value = _families(node.value, name == 'font').strip()
        else:
            name, value = _fitting(name, node.value)
        kept.append((name, value, node.important))
    if any(value == SIDEWAYS for _, value, _ in kept):
        kept = [d for d in kept if d[0] not in HEIGHTS]
    return ';'.join(
        f'{tinycss2.serializer.serialize_identifier(name)}:{value}{"!important" if important else ""}' for name, value, important in kept)


def _is_ident(token, *names):
    return token.type == 'ident' and token.lower_value in names


def _fitting(name, tokens):
    """A declaration such that what is written fits the box the book is in,
    which is what scrolls: all of the text is in its flow, as wide as the box
    at most, and as high as it gets."""
    tokens = [t for t in tokens if t.type not in ('whitespace', 'comment')] if name in FITTED else tokens
    if name in OVERFLOWS and any(_is_ident(t, 'auto', 'scroll', 'overlay') for t in tokens):
        return 'overflow', SIDEWAYS
    if len(tokens) == 1:
        [token] = tokens
        if name == 'max-width':
            if _is_ident(token, 'none'):
                return name, '100%'
            if token.type in ('dimension', 'percentage') or (token.type == 'function' and token.lower_name in ('calc', 'min', 'max', 'clamp')):
                return name, f'min({tinycss2.serialize(tokens)},100%)'
        if name in ('white-space', 'text-wrap') and _is_ident(token, 'nowrap'):
            return name, 'normal' if name == 'white-space' else 'wrap'
        if name == 'white-space' and _is_ident(token, 'pre'):
            return name, 'pre-wrap'
    return name, tinycss2.serialize(tokens).strip()


def _selector(tokens):
    """A rule's selector, or None when it is for what is around the book."""
    if _any(tokens, lambda t: _is_foreign(t, SELECTOR_SIGNS)):
        return None
    return _selector_text(tokens).strip()


def _selector_text(tokens):
    out = []
    for i, token in enumerate(tokens):
        following = tokens[i + 1] if i + 1 < len(tokens) else None
        before = tokens[i - 1] if i else None
        # Namespaces: [epub|type] is the attribute epub:type in HTML, and svg|a is an <a>.
        if following and following.type == 'literal' and following.value == '|' and token.type in ('ident', 'literal'):
            if not (token.type == 'ident' or token.value == '*') or not _starts_name(before):
                return ''
        elif token.type == 'literal' and token.value == '|':
            after_prefix = before and (before.type == 'ident' or (before.type == 'literal' and before.value == '*'))
            if not (after_prefix or _starts_name(before)) or not following or not (
                following.type == 'ident' or (following.type == 'literal' and following.value == '*')
            ):
                return ''
        elif token.type == 'ident' and token.lower_value == 'type' and _is_epub_prefix(tokens[max(0, i - 2):i]):
            out.append('epub\\:type')
        elif token.type in ('[] block', '() block', 'function'):
            inside = _selector_text(_inside(token))
            if not inside:
                return ''
            name = tinycss2.serializer.serialize_identifier(token.name) if token.type == 'function' else ''
            out.append(f'[{inside}]' if token.type == '[] block' else f'{name}({inside})')
        # The book's <html> isn't the root of the page it is shown in.
        elif token.type == 'ident' and token.lower_value == 'root' and out and out[-1] == ':':
            out.pop()
            if not out or out[-1][-1:] in ' \n\t,>+~':
                out.append('html')
        else:
            out.append(tinycss2.serialize([token]))
    return ''.join(out)


def _starts_name(before):
    """Whether what comes after the token `before` is the start of a name."""
    return before is None or before.type == 'whitespace' or (before.type == 'literal' and before.value in (',', '>', '+', '~'))


def _is_epub_prefix(tokens):
    return len(tokens) == 2 and tokens[0].type == 'ident' and tokens[0].lower_value == 'epub' and tokens[1] == '|'


def _media(tokens):
    """The start of a @media for a style sheet that is only for `tokens`: '' for
    everything, None when it can't be told."""
    tokens = [t for t in tokens if t.type != 'comment']
    text = tinycss2.serialize(tokens).strip()
    if text.lower() in ('', 'all'):
        return ''
    if _any(tokens, _is_condition_foreign):
        return None
    return f'@media {text}{{'


class BookStyles:
    """The style sheets of a book.

    `read(path)` returns the text of a file of the book, or None.
    `join(base, href)` resolves a link, and `add_font(path)` returns the number
    a font file gets, or None when it isn't one."""

    def __init__(self, read, join, add_font, check_time):
        self.read, self.join, self.add_font, self.check_time = read, join, add_font, check_time
        self.sheets = []  # CSS text
        self._fonts = {}  # JSON of each, in order
        self._left = MAX_CSS
        self._numbers = {}  # CSS text -> its number
        self._read = {}  # (folder, source, media) -> its number: every page may have the same <style>
        self._inline = {}  # source -> CSS text
        self._files = {}  # (path, media) -> its number

    @property
    def fonts(self):
        return list(self._fonts.values())

    def _afford(self, text):
        self._left -= len(text)
        return self._left >= 0

    def inline(self, text):
        """The value of a `style` attribute."""
        if text not in self._inline:
            try:
                self._inline[text] = storable(_declarations(text)) if self._afford(text) else ''
            except (RecursionError, ValueError):  # nested too deep, or a number too long
                self._inline[text] = ''
        return self._inline[text]

    def add_file(self, path, media=''):
        """The number of the style sheet at `path`, or None when it has nothing."""
        if (path, media) not in self._files:
            text = self.read(path)
            self._files[path, media] = self.add(path, text, media) if text else None
        return self._files[path, media]

    def add(self, base, text, media=''):
        """The number of the style sheet `text`, found in the file `base`. It is
        for the screens and such that `media` says."""
        # Links in it only depend on the folder.
        key = posixpath.dirname(base), text, media
        if key not in self._read:
            self._read[key] = self._add(base, text, media)
        return self._read[key]

    def _add(self, base, text, media):
        if not self._afford(text):
            return None
        try:
            start = _media(tinycss2.parse_component_value_list(media))
            if start is None:
                return None
            css = storable(''.join(self._rules(tinycss2.parse_stylesheet(text, skip_comments=True, skip_whitespace=True), base, (base,))))
        except (RecursionError, ValueError):  # nested too deep, or a number too long
            return None
        if not css or not _is_sound(css):
            return None
        if start:
            css = f'{storable(start)}{css}}}\n'
        if css not in self._numbers:
            self._numbers[css] = len(self.sheets)
            self.sheets.append(css)
        return self._numbers[css]

    def _rules(self, nodes, base, importing):
        for node in nodes:
            self.check_time()
            if node.type == 'qualified-rule':
                selector = _selector(node.prelude)
                declarations = _declarations(node.content)
                if selector and declarations:
                    yield f'{selector}{{{declarations}}}\n'
            elif node.type != 'at-rule':
                continue
            elif node.lower_at_keyword == 'import':
                yield from self._import(node, base, importing)
            elif node.content is None:
                continue
            elif node.lower_at_keyword == 'font-face':
                self._font_face(node, base)
            elif node.lower_at_keyword in GROUPS and not _any(node.prelude, _is_condition_foreign):
                inner = tinycss2.parse_rule_list(node.content, skip_comments=True, skip_whitespace=True)
                yield f'@{node.lower_at_keyword}{tinycss2.serialize(node.prelude)}{{'
                yield from self._rules(inner, base, importing)
                yield '}\n'

    def _import(self, node, base, importing):
        # @import "a.css" layer(x) supports(y) screen;
        tokens = [t for t in node.prelude if not _blank(t)]
        path = next((self.join(base, href) for href in _addresses(tokens[:1], strings=True)), None)
        if path is None or path in importing or len(importing) > MAX_IMPORTS:
            return
        address = node.prelude.index(tokens[0])
        start = _media([
            t for t in node.prelude[address + 1:]
            if not (t.type == 'function' and t.lower_name in ('layer', 'supports')) and not (t.type == 'ident' and t.lower_value == 'layer')
        ])
        text = self.read(path) if start is not None else None
        if text and self._afford(text):
            nodes = tinycss2.parse_stylesheet(text, skip_comments=True, skip_whitespace=True)
            yield start
            yield from self._rules(nodes, path, (*importing, path))
            yield '}\n' if start else ''

    def _font_face(self, node, base):
        found = {}
        for d in tinycss2.parse_declaration_list(node.content, skip_comments=True, skip_whitespace=True):
            if d.type == 'declaration':
                found[d.lower_name] = d.value
        name = _font_name(found.get('font-family', ()))
        files = (self.add_font(self.join(base, href)) for href in _addresses(found.get('src', ())))
        number = next((n for n in files if n is not None), None)
        if not name or number is None:
            return
        font = {'family': font_alias(name), 'file': number}
        for key in ('font-weight', 'font-style', 'font-stretch', 'unicode-range'):
            if key in found:
                font[key.removeprefix('font-')] = storable(tinycss2.serialize(found[key]).strip())
        if len(self._fonts) < MAX_FONTS:
            self._fonts[json.dumps(font)] = font


def _addresses(tokens, strings=False):
    for token in tokens:
        if token.type == 'url' or (strings and token.type == 'string'):
            yield token.value
        elif token.type == 'function' and token.lower_name == 'url':
            yield from (t.value for t in token.arguments if t.type == 'string')
