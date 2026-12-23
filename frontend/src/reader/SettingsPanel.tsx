// Text size, font, theme, layout and what tapping does (prefs.ts). Changes
// show at once on the page, which stays in view.

import { useEffect, useId } from 'react';
import { declareFont, FONTS, fontStack } from '../lib/fonts';
import {
  ALIGNS, COLUMNS, DEFAULT_READER_PREFS, FLOWS, MARGINS, READER_THEMES, setReaderPrefs, SIZES, SPACINGS, useReaderPrefs, type ReaderPrefs,
} from './prefs';
import ReaderPanel from './ReaderPanel';

const FONT_OPTIONS = [{ value: 'book', label: 'Book default' }, ...FONTS] as const;

/** One of a few, in a row. Native radio buttons, so arrow keys work. */
function Choice<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  value: T;
  onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="setting-row reader-choice" role="radiogroup" aria-labelledby={id}>
      <span id={id}>{label}</span>
      <div className="reader-segments">
        {options.map((o) => (
          <label key={o.value}>
            <input type="radio" className="visually-hidden" name={id} checked={value === o.value} onChange={() => onChange(o.value)} />
            {o.label}
          </label>
        ))}
      </div>
    </div>
  );
}

function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (on: boolean) => void }) {
  const id = useId();
  return (
    <div className="setting-row">
      <label htmlFor={id}>{label}</label>
      <div className="form-check form-switch">
        <input id={id} type="checkbox" role="switch" className="form-check-input" checked={on} onChange={(e) => onChange(e.target.checked)} />
      </div>
    </div>
  );
}

function SizeStepper({ size }: { size: ReaderPrefs['size'] }) {
  const at = SIZES.indexOf(size);
  // Disabling the button that was pressed would take the focus from it.
  const step = (by: number) => SIZES[at + by] !== undefined && setReaderPrefs({ size: SIZES[at + by] });
  return (
    <div className="setting-row" role="group" aria-label="Text size">
      <span>Text size</span>
      <div className="reader-stepper">
        <button type="button" className="btn btn-secondary" title="Smaller text" aria-label="Smaller text" aria-disabled={at === 0} onClick={() => step(-1)}>
          <span className="small" aria-hidden="true">A</span>
        </button>
        <output className="tabular" aria-live="polite">{size}%</output>
        <button
          type="button"
          className="btn btn-secondary"
          title="Larger text"
          aria-label="Larger text"
          aria-disabled={at === SIZES.length - 1}
          onClick={() => step(1)}
        >
          <span className="fs-5" aria-hidden="true">A</span>
        </button>
      </div>
    </div>
  );
}

function ThemePicker({ theme }: { theme: ReaderPrefs['theme'] }) {
  const id = useId();
  return (
    <div className="setting-row reader-choice" role="radiogroup" aria-labelledby={id}>
      <span id={id}>Theme</span>
      <div className="swatches">
        {READER_THEMES.map((t) => (
          <label key={t.value} className={`swatch reader-swatch${t.value === 'app' ? ' swatch-auto' : ''}`} title={t.label}>
            <input
              type="radio"
              className="visually-hidden"
              name={id}
              aria-label={t.label}
              checked={theme === t.value}
              onChange={() => setReaderPrefs({ theme: t.value })}
            />
            {t.value === 'app' ? <i className="fas fa-wand-magic-sparkles" aria-hidden="true"></i> : <span data-reader-theme={t.value} aria-hidden="true">A</span>}
          </label>
        ))}
      </div>
    </div>
  );
}

function FontPicker({ font }: { font: ReaderPrefs['font'] }) {
  const id = useId();
  // Each is shown as itself.
  useEffect(() => FONTS.forEach((f) => declareFont(f.value)), []);
  return (
    <div className="reader-fonts" role="radiogroup" aria-labelledby={id}>
      <span id={id}>Font</span>
      <div>
        {FONT_OPTIONS.map((f) => (
          <label key={f.value} style={f.value === 'book' ? undefined : { fontFamily: fontStack(f.value) }}>
            <input type="radio" className="visually-hidden" name={id} checked={font === f.value} onChange={() => setReaderPrefs({ font: f.value })} />
            {f.label}
          </label>
        ))}
      </div>
    </div>
  );
}

/** Which view is shown isn't a setting of the page. */
const isDefault = (prefs: ReaderPrefs) =>
  (Object.keys(DEFAULT_READER_PREFS) as Array<keyof ReaderPrefs>).every((name) => name === 'view' || prefs[name] === DEFAULT_READER_PREFS[name]);

export function SettingsPanel({ onClose }: { onClose: () => void }) {
  const prefs = useReaderPrefs();
  const set = setReaderPrefs;
  return (
    <ReaderPanel title="Display" className="reader-settings" onClose={onClose}>
      <SizeStepper size={prefs.size} />
      <ThemePicker theme={prefs.theme} />
      <FontPicker font={prefs.font} />
      <Switch label="Bold" on={prefs.bold} onChange={(bold) => set({ bold })} />
      <Choice label="Line spacing" options={SPACINGS} value={prefs.spacing} onChange={(spacing) => set({ spacing })} />
      <Choice label="Paragraph spacing" options={SPACINGS} value={prefs.paragraphs} onChange={(paragraphs) => set({ paragraphs })} />
      <Choice label="Margins" options={MARGINS} value={prefs.margins} onChange={(margins) => set({ margins })} />
      <Choice label="Alignment" options={ALIGNS} value={prefs.align} onChange={(align) => set({ align })} />
      <Choice label="Layout" options={FLOWS} value={prefs.flow} onChange={(flow) => set({ flow })} />
      {prefs.flow === 'pages' && (
        <>
          <Choice label="Columns" options={COLUMNS} value={prefs.columns} onChange={(columns) => set({ columns })} />
          <Switch label="Page animation" on={prefs.animate} onChange={(animate) => set({ animate })} />
        </>
      )}
      <Switch label="Highlight the sentence being read" on={prefs.markSpoken} onChange={(markSpoken) => set({ markSpoken })} />
      <Switch label="Tap a sentence to play from it" on={prefs.tapToPlay} onChange={(tapToPlay) => set({ tapToPlay })} />
      <button
        type="button"
        className="btn btn-outline-secondary mt-3"
        aria-disabled={isDefault(prefs)}
        onClick={() => set({ ...DEFAULT_READER_PREFS, view: prefs.view })}
      >
        Reset
      </button>
    </ReaderPanel>
  );
}
