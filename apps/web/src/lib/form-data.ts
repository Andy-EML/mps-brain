/** A posted text field, trimmed; `''` when it is missing or a file. No imports: client components use this too. */
export function formText(formData: FormData, name: string): string {
  return formTextOrNull(formData, name) ?? '';
}

/** As `formText`, but null when the field was not posted, for forms where missing and blank differ. */
export function formTextOrNull(formData: FormData, name: string): string | null {
  const value = formData.get(name);
  return typeof value === 'string' ? value.trim() : null;
}
