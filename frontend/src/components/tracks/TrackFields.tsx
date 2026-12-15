// The TrackForm fields (name, artist, type, file, icon) shared by the upload
// and edit pages, laid out like the old Django form loop: label (with a red
// asterisk when required), input, then any field errors from the API.

import type { ReactNode } from 'react';
import type { TrackType } from '../../api/types';
import FieldErrors from '../FieldErrors';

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
      <FieldErrors messages={errors} />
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
          maxLength={255}
          required
          value={values.name}
          onChange={(e) => onChange({ ...values, name: e.target.value })}
        />
      </Field>
      <Field id="id_artist" label="Artist" errors={errors.artist}>
        <input
          type="text"
          id="id_artist"
          name="artist"
          className={`form-control${invalid('artist')}`}
          maxLength={255}
          value={values.artist}
          onChange={(e) => onChange({ ...values, artist: e.target.value })}
        />
      </Field>
      <Field id="id_type" label="Type" required errors={errors.type}>
        <select
          id="id_type"
          name="type"
          className={`form-select${invalid('type')}`}
          required
          value={values.type}
          onChange={(e) => onChange({ ...values, type: e.target.value as TrackType | '' })}
        >
          <option value="">---------</option>
          <option value="song">Song</option>
          <option value="podcast">Podcast</option>
        </select>
      </Field>
      <Field
        id="id_file"
        label="File"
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
          required={!editing}
          onChange={(e) => onFile(e.target.files?.[0] ?? null)}
        />
      </Field>
      <Field
        id="id_icon"
        label="Icon"
        errors={errors.icon}
        help={editing ? 'Leave empty to keep the current icon.' : undefined}
      >
        <input
          key={fileInputKey}
          type="file"
          id="id_icon"
          name="icon"
          accept="image/*"
          className={`form-control${invalid('icon')}`}
          onChange={(e) => onIcon(e.target.files?.[0] ?? null)}
        />
      </Field>
    </fieldset>
  );
}

const KNOWN_FIELDS = new Set(['name', 'artist', 'type', 'file', 'icon', 'source_file']);

/**
 * Messages for the summary alert: non-field errors plus errors on fields the
 * form doesn't show inline (prefixed "Field name: ", as upload_track.html did).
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
