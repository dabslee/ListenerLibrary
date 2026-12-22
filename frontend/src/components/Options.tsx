import type { ReactNode } from 'react';

/** A set of tiles to pick one from. Native radio buttons, so arrow keys work. */
export default function Options<T extends string | number>({
  legend,
  hideLegend = false,
  wide = false,
  name,
  options,
  value,
  onChange,
  art,
}: {
  legend: string;
  /** For screen readers only, when a heading says it already. */
  hideLegend?: boolean;
  /** For long names. */
  wide?: boolean;
  name: string;
  options: ReadonlyArray<{ value: T; label: string }>;
  /** undefined when none applies. */
  value: T | undefined;
  onChange: (value: T) => void;
  /** The tile's little picture. */
  art: (value: T) => ReactNode;
}) {
  return (
    <fieldset className="option-group">
      <legend className={hideLegend ? 'visually-hidden' : undefined}>{legend}</legend>
      <div className={`option-grid${wide ? ' is-wide' : ''}`}>
        {options.map((o) => (
          <label key={o.value} className="option">
            <input type="radio" className="visually-hidden" name={name} checked={value === o.value} onChange={() => onChange(o.value)} />
            <span className="option-art" aria-hidden="true">
              {art(o.value)}
            </span>
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
