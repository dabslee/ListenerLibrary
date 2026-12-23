import { describe, expect, it } from 'vitest';
import { readerCss, settingsCss } from './pageStyles';
import { DEFAULT_READER_PREFS } from './prefs';

const S = 'var(--reader-scale,1)';

describe('readerCss', () => {
  it('scales absolute text sizes, and leaves relative ones', () => {
    expect(readerCss('p{font-size:12pt;margin:12pt}')).toBe(`p{font-size:calc(12pt*${S});margin:12pt}`);
    expect(readerCss('a{color:red}\np{font-size:.8rem !important}')).toBe(`a{color:red}\np{font-size:calc(.8rem*${S}) !important}`);
    expect(readerCss('font-size:x-large')).toBe(`font-size:calc(24px*${S})`);
    for (const size of ['1.2em', '90%', 'smaller', 'inherit', 'calc(1em + 2px)']) expect(readerCss(`p{font-size:${size}}`)).toBe(`p{font-size:${size}}`);
    expect(readerCss('p{font-size:clamp(12px,2vw,20px)}')).toBe(`p{font-size:calc(clamp(12px,2vw,20px)*${S})}`);
  });

  it('scales absolute line heights', () => {
    expect(readerCss('p{line-height:18px}')).toBe(`p{line-height:calc(18px*${S})}`);
    for (const height of ['1.4', 'normal', '140%', '1.2em']) expect(readerCss(`p{line-height:${height}}`)).toBe(`p{line-height:${height}}`);
  });

  it('scales the size in a font', () => {
    expect(readerCss('p{font:italic small-caps 700 12px/18px book-1, serif}')).toBe(`p{font:italic small-caps 700 calc(12px*${S})/calc(18px*${S}) book-1, serif}`);
    expect(readerCss('p{font:small / 1.5 serif}')).toBe(`p{font:calc(13px*${S})/1.5 serif}`);
    expect(readerCss('p{font:1em serif}')).toBe('p{font:1em serif}');
  });

  it('takes no selector for a declaration', () => {
    expect(readerCss('@media screen{font:first-child{margin:0}\n}')).toBe('@media screen{font:first-child{margin:0}\n}');
  });

  it('makes blocks of what pages can not go through', () => {
    expect(readerCss('div{display:flex;float:left}')).toBe('div{display:block;float:left}');
    expect(readerCss('div{display:none}')).toBe('div{display:none}');
  });

  it('keeps everything in its column', () => {
    expect(readerCss('p{position:absolute;left:-90px;top:-.3em}')).toBe('p{position:static;left:auto;top:-.3em}');
    expect(readerCss('sup{position:relative;top:-.3em}')).toBe('sup{position:relative;top:-.3em}');
    expect(readerCss('p{margin:1em -20px 0 -2em;margin-left:-1em !important}')).toBe('p{margin:1em 0 0 0;margin-left:0 !important}');
    expect(readerCss('p{margin:calc(1em - 2px) 3px}')).toBe('p{margin:calc(1em - 2px) 3px}');
    expect(readerCss('p{white-space:nowrap}')).toBe('p{white-space:normal}');
  });

  it('lets the reader align running text only', () => {
    expect(readerCss('p{text-align:justify}h1{text-align:center}')).toBe('p{text-align:var(--reader-justified,justify)}h1{text-align:center}');
  });
});

describe('settingsCss', () => {
  it('changes nothing but the size by default', () => {
    expect(settingsCss(DEFAULT_READER_PREFS)).toBe(':host { --reader-scale: 1; font-size: 18px; }');
  });

  it('spaces paragraphs, with what the book has on top of its usual gap', () => {
    const css = settingsCss({ ...DEFAULT_READER_PREFS, paragraphs: 'loose' });
    expect(css).toContain('[data-gap] { margin-top: calc(1.2em + var(--reader-extra, 0em)) !important; }');
    expect(css).not.toContain('line-height');
    expect(settingsCss({ ...DEFAULT_READER_PREFS, spacing: 'loose' })).not.toContain('margin');
  });

  it('leaves code its own font', () => {
    const css = settingsCss({ ...DEFAULT_READER_PREFS, size: 150, font: 'merriweather', spacing: 'loose', align: 'left' });
    expect(css).toContain('--reader-scale: 1.5; font-size: 27px');
    expect(css).toContain("body *:not(pre, code");
    expect(css).toContain("'LL Merriweather'");
    expect(css).toContain('line-height: 1.85 !important');
    expect(css).toContain('--reader-justified: left');
  });
});
