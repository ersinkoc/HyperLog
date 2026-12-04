/**
 * A copy of `options` without its `undefined` values, so that spreading it over
 * defaults keeps a default when an option is passed as `undefined` (forwarded unset).
 */
export function definedOnly<T extends object>(options: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined)
  ) as Partial<T>;
}
