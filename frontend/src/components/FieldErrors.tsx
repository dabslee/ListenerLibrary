/** Validation messages under a form field (shown even without a sibling .is-invalid input). */
export default function FieldErrors({ messages }: { messages?: string[] }) {
  if (!messages?.length) return null;
  return (
    <div className="invalid-feedback d-block">
      {messages.map((m, i) => (
        <div key={i}>{m}</div>
      ))}
    </div>
  );
}

/** "default_track_icon" -> "Default Track Icon" (as the old upload page labelled errors). */
export function fieldLabel(field: string): string {
  return field.replace(/_/g, ' ').replace(/\b\w/g, (l) => l.toUpperCase());
}
