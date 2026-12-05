/**
 * Canonical JSON: object keys sorted by UTF-16 code units at every depth, no whitespace, and
 * `undefined` members dropped as `JSON.stringify` does. Equal values always give equal text, which
 * is what the permissions hash (C3) and content hashes are computed over.
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, item: unknown) =>
    typeof item === 'object' && item !== null && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );
}
