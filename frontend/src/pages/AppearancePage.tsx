// How the app looks: ready-made looks, then every part of them on its own.
// Changes show at once on the page itself, so there is no separate preview
// and nothing to save.

import { useEffect, useRef, useState, type ChangeEvent, type CSSProperties } from 'react';
import { Link } from 'react-router';
import Options from '../components/Options';
import { useToast } from '../components/Toasts';
import { companion, tickOn } from '../lib/accent';
import { declareFont, FONTS, fontStack } from '../lib/fonts';
import {
  ACCENTS,
  applyPreset,
  BACKGROUNDS,
  BLUR_RANGE,
  BUTTONS,
  CORNERS,
  DEFAULT_LOOK,
  FADE_RANGE,
  matchPreset,
  PRESETS,
  removePhoto,
  resetLook,
  setLook,
  setPhoto,
  SHAPES,
  SURFACES,
  TEXT_SIZES,
  useLook,
  useLookPhoto,
  type Look,
} from '../lib/look';
import { isDark, resolveTheme, THEMES, type Theme } from '../lib/theme';
import { ApiError } from '../api/client';
import { cleanIconUrl } from '../player/logic';
import { usePlayer } from '../player/context';

/** A little page in a theme's own colors. */
function ThemeArt({ theme }: { theme: Theme }) {
  const names = theme === 'system' ? (['light', 'dark'] as const) : [theme];
  return names.map((name) => (
    <span key={name} className="mini-page" data-theme={name} data-bs-theme={isDark(name) ? 'dark' : 'light'} data-surface="solid" data-button="flat">
      <span className="mini-panel"></span>
      <span className="mini-dot"></span>
    </span>
  ));
}

function PresetArt({ name }: { name: string }) {
  const p = PRESETS.find((x) => x.name === name)!;
  const { look } = p;
  // Without an accent of its own, the theme's: not the one on the page now.
  const colors = {
    ...(look.accent ? { '--ll-accent': look.accent, '--ll-on-accent': '#fff' } : {}),
    '--ll-accent-2': look.accent ? companion(look.accent) : 'var(--ll-accent)',
  } as CSSProperties;
  return (
    <span
      className="mini-page"
      data-theme={resolveTheme(p.theme)}
      data-bs-theme={isDark(resolveTheme(p.theme)) ? 'dark' : 'light'}
      data-surface={look.surface}
      data-button={look.button}
      data-shape={look.shape}
      data-corners={look.corners}
      style={{ ...colors, fontFamily: fontStack(look.font) }}
    >
      {look.background !== 'plain' && <span className={`app-bg bg-${look.background === 'cover' ? 'glow' : look.background}`}></span>}
      <span className="mini-panel d-grid" style={{ placeItems: 'center', color: 'var(--ll-text)' }}>
        Aa
      </span>
      <span className="mini-dot"></span>
    </span>
  );
}

function AccentPicker({ accent }: { accent: string | null }) {
  const custom = accent !== null && !ACCENTS.some((a) => a.value === accent);
  return (
    <fieldset className="option-group">
      <legend>Accent color</legend>
      <div className="swatches">
        <label className="swatch swatch-auto" title="The theme's own">
          <input type="radio" className="visually-hidden" name="accent" aria-label="The theme's own" checked={accent === null} onChange={() => setLook({ accent: null })} />
          <i className="fas fa-wand-magic-sparkles" aria-hidden="true"></i>
        </label>
        {ACCENTS.map((a) => (
          <label key={a.value} className="swatch" title={a.label} style={{ '--swatch': a.value, color: tickOn(a.value) } as CSSProperties}>
            <input
              type="radio"
              className="visually-hidden"
              name="accent"
              aria-label={a.label}
              checked={accent === a.value}
              onChange={() => setLook({ accent: a.value })}
            />
            {accent === a.value && <i className="fas fa-check" aria-hidden="true"></i>}
          </label>
        ))}
        <label
          className={`swatch swatch-custom${custom ? ' set' : ''}`}
          title="Pick a color"
          style={custom ? ({ '--swatch': accent, color: tickOn(accent) } as CSSProperties) : undefined}
        >
          <i className={`fas ${custom ? 'fa-check' : 'fa-eye-dropper'}`} aria-hidden="true"></i>
          <input type="color" aria-label="Pick a color" value={accent ?? '#7656e8'} onChange={(e) => setLook({ accent: e.target.value })} />
        </label>
      </div>
      <div className="form-text">Made lighter or darker where needed, so text in it stays readable.</div>
    </fieldset>
  );
}

function RangeRow({ id, label, range, value, onChange }: { id: string; label: string; range: readonly [number, number]; value: number; onChange: (v: number) => void }) {
  const [min, max] = range;
  return (
    <div className="setting-row">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="range"
        className="slider"
        min={min}
        max={max}
        value={value}
        style={{ '--fill': `${((value - min) / (max - min)) * 100}%` } as CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </div>
  );
}

function BackgroundSection({ look }: { look: Look }) {
  const photo = useLookPhoto();
  const cover = cleanIconUrl(usePlayer().currentTrack?.icon_url);
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const byKeyboard = useRef(false);
  const [asking, setAsking] = useState(false);

  const pick = (background: Look['background']) => {
    if (background === 'photo' && !photo) {
      // Moving through the tiles with the arrow keys mustn't open a dialog.
      if (byKeyboard.current) setAsking(true);
      else fileRef.current?.click();
      return;
    }
    setAsking(false);
    setLook({ background });
  };
  const change = async (request: Promise<void>) => {
    setBusy(true);
    try {
      await request;
    } catch (err) {
      toast(err instanceof ApiError ? err.message : "Couldn't reach the server. Your background is unchanged.", 'error');
    } finally {
      setBusy(false);
    }
  };
  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // so the same file can be picked again
    if (file) void change(setPhoto(file));
  };

  const art = (value: Look['background']) => {
    const image = value === 'photo' ? photo : value === 'cover' ? cover : null;
    if (image) {
      return (
        <span className="app-bg" style={value === 'cover' ? ({ '--blur': '7px' } as CSSProperties) : undefined}>
          <img src={image} alt="" />
          <span className="fade-layer d-block" style={{ opacity: 0.3 }}></span>
        </span>
      );
    }
    if (value === 'photo') return <i className={`fas ${busy ? 'fa-spinner fa-spin' : 'fa-image'} fs-4 text-muted`}></i>;
    if (value === 'cover') return <><span className="app-bg bg-glow"></span><i className="fas fa-compact-disc fs-4 position-relative"></i></>;
    return <span className={`app-bg bg-${value}`}></span>;
  };

  return (
    <section
      className="panel"
      onKeyDownCapture={() => (byKeyboard.current = true)}
      onPointerDownCapture={() => (byKeyboard.current = false)}
    >
      <h2>Background</h2>
      <Options legend="Behind every page" name="background" options={BACKGROUNDS} value={look.background} onChange={pick} art={art} />
      <input ref={fileRef} type="file" accept="image/*" hidden onChange={onFile} data-testid="background-file" />
      {asking && !photo && (
        <div className="photo-row mb-3">
          <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? 'Saving…' : 'Choose a picture'}
          </button>
        </div>
      )}
      {look.background === 'photo' && (
        <div className="photo-row mb-3">
          <button type="button" className="btn btn-sm btn-secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
            {busy ? 'Saving…' : 'Change picture'}
          </button>
          <button type="button" className="btn btn-sm btn-outline-secondary" disabled={busy} onClick={() => void change(removePhoto())}>
            Remove
          </button>
        </div>
      )}
      {(look.background === 'photo' || look.background === 'cover') && (
        <div className="mb-3">
          <RangeRow id="look-fade" label="Fade" range={FADE_RANGE} value={look.fade} onChange={(fade) => setLook({ fade })} />
          {look.background === 'photo' && <RangeRow id="look-blur" label="Blur" range={BLUR_RANGE} value={look.blur} onChange={(blur) => setLook({ blur })} />}
        </div>
      )}
      <div className="setting-row">
        <label htmlFor="look-tint">Color playlists and the player from the cover art</label>
        <div className="form-check form-switch">
          <input id="look-tint" type="checkbox" role="switch" className="form-check-input" checked={look.tint} onChange={(e) => setLook({ tint: e.target.checked })} />
        </div>
      </div>
    </section>
  );
}

export default function AppearancePage() {
  const look = useLook();
  const preset = matchPreset(look);
  const untouched = preset === PRESETS[0] && look.textSize === DEFAULT_LOOK.textSize;

  // The tiles show each font as itself.
  useEffect(() => FONTS.forEach((f) => declareFont(f.value)), []);

  return (
    <div className="page-narrow">
      <div className="page-head">
        <div className="d-flex align-items-center gap-2">
          <Link to="/profile/" className="icon-btn" title="Settings" aria-label="Back to settings">
            <i className="fas fa-arrow-left" aria-hidden="true"></i>
          </Link>
          <h1>Appearance</h1>
        </div>
        <button type="button" className="btn btn-sm btn-outline-secondary" disabled={untouched} onClick={resetLook}>
          Reset
        </button>
      </div>

      <section className="panel">
        <h2>Looks</h2>
        <Options
          legend="Start from one, then change what you like"
          name="preset"
          options={PRESETS.map((p) => ({ value: p.name, label: p.name }))}
          value={preset?.name}
          onChange={(name) => applyPreset(PRESETS.find((p) => p.name === name)!)}
          art={(name) => <PresetArt name={name} />}
        />
      </section>

      <section className="panel">
        <h2>Colors</h2>
        <Options legend="Theme" name="theme" options={THEMES} value={look.theme} onChange={(theme) => setLook({ theme })} art={(value) => <ThemeArt theme={value} />} />
        <AccentPicker accent={look.accent} />
      </section>

      <BackgroundSection look={look} />

      <section className="panel">
        <h2>Surfaces</h2>
        <Options
          legend="Bars, cards and dialogs"
          name="surface"
          options={SURFACES}
          value={look.surface}
          onChange={(surface) => setLook({ surface })}
          art={(value) => (
            <span className="mini-page" data-surface={value}>
              <span className="app-bg bg-glow"></span>
              <span className="mini-panel"></span>
            </span>
          )}
        />
        <Options
          legend="Corners"
          name="corners"
          options={CORNERS}
          value={look.corners}
          onChange={(corners) => setLook({ corners })}
          art={(value) => <span className="mini-corner" data-corners={value}></span>}
        />
      </section>

      <section className="panel">
        <h2>Buttons</h2>
        <Options
          legend="Style"
          name="button"
          options={BUTTONS}
          value={look.button}
          onChange={(button) => setLook({ button })}
          art={(value) => (
            <span className="mini-btn" data-button={value}>
              Play
            </span>
          )}
        />
        <Options
          legend="Shape"
          name="shape"
          options={SHAPES}
          value={look.shape}
          onChange={(shape) => setLook({ shape })}
          art={(value) => (
            <span className="mini-btn" data-shape={value}>
              Play
            </span>
          )}
        />
      </section>

      <section className="panel">
        <h2>Text</h2>
        <Options
          legend="Font"
          name="font"
          options={FONTS}
          value={look.font}
          onChange={(font) => setLook({ font })}
          art={(value) => (
            <span className="mini-text" style={{ fontFamily: fontStack(value) }}>
              Aa
            </span>
          )}
        />
        <Options
          legend="Size"
          name="text-size"
          options={TEXT_SIZES}
          value={look.textSize}
          onChange={(textSize) => setLook({ textSize })}
          art={(value) => (
            <span className="mini-text" style={{ fontSize: (value / 100) * 22 }}>
              Aa
            </span>
          )}
        />
      </section>
      <p className="text-muted small">Your look is saved to your account and shows on every device you sign in on.</p>
    </div>
  );
}
