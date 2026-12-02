const SENSITIVE_FIELDS = ['password', 'token', 'secret', 'authorization', 'api_key', 'apikey'];
const MAX_DEPTH = 20;

function isSensitive(key: string): boolean {
  const lower = key.toLowerCase();
  return SENSITIVE_FIELDS.some((field) => lower.includes(field));
}

/**
 * Returns a copy of a request body with sensitive-looking fields replaced by
 * "[REDACTED]". The request body itself is never modified (the route handler still
 * needs the real values), circular references become "[Circular]".
 */
export function sanitizeBody(body: unknown): unknown {
  return copy(body, [], 0);
}

function copy(value: unknown, ancestors: unknown[], depth: number): unknown {
  if (!value || typeof value !== 'object') {
    return value;
  }
  if (ancestors.includes(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Max Depth]';
  if (value instanceof Date || ArrayBuffer.isView(value)) return value;

  ancestors.push(value);
  try {
    // Arrays are filled by index keys like objects
    const out = (Array.isArray(value) ? [] : {}) as Record<string, unknown>;
    for (const key of Object.keys(value)) {
      let item: unknown;
      try {
        item = (value as Record<string, unknown>)[key];
      } catch {
        item = '[Getter threw]';
      }
      const result = isSensitive(key) ? '[REDACTED]' : copy(item, ancestors, depth + 1);
      if (key === '__proto__') {
        Object.defineProperty(out, key, {
          value: result,
          enumerable: true,
          writable: true,
          configurable: true,
        });
      } else {
        out[key] = result;
      }
    }
    return out;
  } finally {
    ancestors.pop();
  }
}
