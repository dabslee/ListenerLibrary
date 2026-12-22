/** Validation messages under a form field (shown even without a sibling .is-invalid input). */
export default function FieldErrors({ id, messages }: { id?: string; messages?: string[] }) {
  if (!messages?.length) return null;
  return (
    <div className="invalid-feedback d-block" id={id && `${id}-errors`}>
      {messages.map((m, i) => (
        <div key={i}>{m}</div>
      ))}
    </div>
  );
}

/** Ties an input to its <FieldErrors id> for screen readers. */
export function errorProps(id: string, messages: string[] | undefined) {
  return messages?.length ? { 'aria-invalid': true, 'aria-describedby': `${id}-errors` } : {};
}

/** "default_track_icon" -> "Default Track Icon" (as the old upload page labelled errors). */
export function fieldLabel(field: string): string {
  return field.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
}
