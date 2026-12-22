import { useEffect, type RefObject } from 'react';

/** Takes the user to the first problem in a form after it was refused; it can be off the screen. */
export function useShowErrors(form: RefObject<HTMLElement | null>, errors: unknown): void {
  useEffect(() => {
    const field = form.current?.querySelector<HTMLElement>('.is-invalid');
    const shown = field ?? form.current?.querySelector<HTMLElement>('.invalid-feedback, .alert-danger');
    if (!shown) return;
    // A message about no field in particular can't take the focus by itself.
    if (!field) shown.tabIndex = -1;
    shown.focus({ preventScroll: true });
    shown.scrollIntoView?.({ block: 'center' });
  }, [form, errors]);
}
