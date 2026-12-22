// The TrackForm fields (name, artist, type, file, icon) shared by the upload
// and edit pages: label (with a red
// asterisk when required), input, then any field errors from the API.

import type { ReactNode } from 'react';
import type { TrackType } from '../../api/types';
import { TRACK_TYPES } from '../../lib/media';
import FieldErrors, { errorProps } from '../FieldErrors';

export interface TrackFieldValues {
  name: string;
  artist: string;
  type: TrackType | '';
}

function Field({
  id,
  label,
  required,
  errors,
  help,
  children,
}: {
  id: string;
  label: string;
  required?: boolean;
  errors?: string[];
  help?: string;
  children: ReactNode;
}) {
  return (
    <div className="mb-3">
      <label htmlFor={id} className="form-label">
        {label}
        {required && <span className="text-danger"> *</span>}
      </label>
      {children}
      {help && <small className="form-text text-muted">{help}</small>}
      <FieldErrors id={id} messages={errors} />
    </div>
  );
}

export interface TrackFieldsProps {
  values: TrackFieldValues;
  onChange: (values: TrackFieldValues) => void;
  /** Called with the chosen audio file (or null when cleared). */
  onFile: (file: File | null) => void;
  onIcon: (file: File | null) => void;
  /** Editing an existing track: the file is optional (keeps the current one). */
  editing?: boolean;
  /** The cover it has now. */
  currentIcon?: string | null;
  errors: Record<string, string[]>;
  disabled?: boolean;
  /** Changing this clears the file inputs (e.g. after a successful save). */
  fileInputKey?: number;
}

export default function TrackFields({
  values,
  onChange,
  onFile,
  onIcon,
  editing = false,
  currentIcon,
  errors,
  disabled,
  fileInputKey,
}: TrackFieldsProps) {
  const invalid = (field: string) => (errors[field]?.length ? ' is-invalid' : '');
  return (
    <fieldset disabled={disabled}>
      <Field id="id_name" label="Name" required errors={errors.name}>
        <input
          type="text"
          id="id_name"
          name="name"
          className={`form-control${invalid('name')}`}
          {...errorProps('id_name', errors.name)}
          maxLength={255}
          required
          value={values.name}
          onChange={(e) => onChange({ ...values, name: e.target.value })}
        />
      </Field>
      <Field id="id_artist" label="Artist or author" errors={errors.artist}>
        <input
          type="text"
          id="id_artist"
          name="artist"
          className={`form-control${invalid('artist')}`}
          {...errorProps('id_artist', errors.artist)}
          maxLength={255}
          value={values.artist}
          onChange={(e) => onChange({ ...values, artist: e.target.value })}
        />
      </Field>
      <Field id="id_type" label="Type" required errors={errors.type} help="Podcasts and audiobooks remember where you stopped.">
        <select
          id="id_type"
          name="type"
          className={`form-select${invalid('type')}`}
          {...errorProps('id_type', errors.type)}
          required
          value={values.type}
          onChange={(e) => onChange({ ...values, type: e.target.value as TrackType | '' })}
        >
          <option value="">Choose one</option>
          {TRACK_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </Field>
      <Field
        id="id_file"
        label="Audio file"
        required={!editing}
        errors={errors.file}
        help={editing ? 'Leave empty to keep the current audio file.' : undefined}
      >
        <input
          key={fileInputKey}
          type="file"
          id="id_file"
          name="file"
          className={`form-control${invalid('file')}`}
          {...errorProps('id_file', errors.file)}
          required={!editing}
          onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        />
      </Field>
      <Field
        id="id_icon"
        label="Cover image"
        errors={errors.icon}
        help={editing ? 'Leave empty to keep the current image.' : undefined}
      >
        {currentIcon && <img src={currentIcon} alt="Current cover" className="img-thumbnail d-block mb-2" style={{ maxWidth: 120 }} />}
        <input
          key={fileInputKey}
          type="file"
          id="id_icon"
          name="icon"
          accept="image/*"
          className={`form-control${invalid('icon')}`}
          {...errorProps('id_icon', errors.icon)}
          onChange={(e) => onIcon(e.target.files?.[0] ?? null)}
        />
      </Field>
    </fieldset>
  );
}

const KNOWN_FIELDS = new Set(['name', 'artist', 'type', 'file', 'icon', 'source_file']);

/**
 * Messages for the summary alert: non-field errors plus errors on fields the
 * form doesn't show inline (prefixed "Field name: ").
 */
export function summaryErrors(errors: Record<string, string[]>, fallback: string | null): string[] {
  const out: string[] = [];
  for (const [field, msgs] of Object.entries(errors)) {
    if (KNOWN_FIELDS.has(field)) continue;
    const prefix =
      field === '__all__' ? '' : `${field.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase())}: `;
    for (const m of msgs) out.push(prefix + m);
  }
  if (!out.length && !Object.keys(errors).length && fallback) out.push(fallback);
  return out;
}
