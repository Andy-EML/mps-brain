/** A URL parameter's value, or its first when it is repeated (`?tab=a&tab=b`). */
export function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
