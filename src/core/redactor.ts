import { ErrorSerializer } from '../utils/error-serializer';

const REDACTED = '[REDACTED]';
const MAX_DEPTH = 100;

type Matcher = readonly [path: readonly string[], index: number];

function isLeaf(value: object): boolean {
  return (
    value instanceof Date ||
    value instanceof RegExp ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer
  );
}

function hasToJSON(value: object): value is { toJSON(): unknown } {
  return typeof (value as { toJSON?: unknown }).toJSON === 'function' && !Array.isArray(value);
}

function setKey(target: Record<string, unknown>, key: string, value: unknown): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  } else {
    target[key] = value;
  }
}

/**
 * Produces a redacted copy of a log entry. The input (and every object reachable from
 * it, i.e. the caller's data) is never modified. Handles circular references, throwing
 * getters and nested Errors.
 */
export class Redactor {
  private keys: Set<string>;
  private paths: string[][];
  private errorSerializer = new ErrorSerializer();

  /** Field names and path segments are compared case-insensitively. */
  constructor(fields: string[]) {
    this.keys = new Set(fields.filter((f) => !f.includes('.')).map((f) => f.toLowerCase()));
    this.paths = fields.filter((f) => f.includes('.')).map((f) => f.toLowerCase().split('.'));
  }

  redact<T extends object>(entry: T): T {
    const rootMatchers: Matcher[] = this.paths.map((path) => [path, 0] as const);
    return this.visit(entry, rootMatchers, 0, new Map()) as T;
  }

  // `seen` holds only the objects on the current path (ancestors), so a reference
  // back to one of them stays a cycle in the copy (serialized as "[Circular]"). A
  // value reached twice through different keys is visited for each of them: the
  // paths that apply to it depend on where it is reached.
  private visit(
    value: unknown,
    matchers: Matcher[],
    depth: number,
    seen: Map<object, unknown>
  ): unknown {
    if (typeof value !== 'object' || value === null) return value;
    if (seen.has(value)) return seen.get(value);
    if (depth >= MAX_DEPTH) return '[Max Depth]';

    if (value instanceof Error) {
      // Serialize Errors so their own properties are redacted too; a reference back to
      // the Error from inside it becomes "[Circular]".
      seen.set(value, '[Circular]');
      try {
        return this.visit(this.errorSerializer.serialize(value), matchers, depth, seen);
      } finally {
        seen.delete(value);
      }
    }
    if (isLeaf(value)) return value;

    if (hasToJSON(value)) {
      // The output contains what toJSON() returns, so that is what gets redacted.
      let json: unknown;
      try {
        json = value.toJSON();
      } catch (err) {
        return '[toJSON threw: ' + (err instanceof Error ? err.message : String(err)) + ']';
      }
      seen.set(value, '[Circular]');
      try {
        return this.visit(json, matchers, depth + 1, seen);
      } finally {
        seen.delete(value);
      }
    }

    if (value instanceof Map) {
      // Map entries are serialized as object keys, so they are redacted like them.
      const out = new Map<unknown, unknown>();
      seen.set(value, out);
      try {
        for (const [key, child] of value as Map<unknown, unknown>) {
          out.set(
            key,
            this.visitProperty(String(key), () => child, matchers, depth, seen)
          );
        }
      } finally {
        seen.delete(value);
      }
      return out;
    }

    if (value instanceof Set) {
      // Set elements are serialized as array items.
      const out = new Set<unknown>();
      seen.set(value, out);
      try {
        let index = 0;
        for (const child of value as Set<unknown>) {
          out.add(this.visitProperty(String(index++), () => child, matchers, depth, seen));
        }
      } finally {
        seen.delete(value);
      }
      return out;
    }

    const isArray = Array.isArray(value);
    // Arrays are filled by index keys like objects
    const out = (isArray ? [] : {}) as Record<string, unknown>;

    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch {
      return value;
    }

    seen.set(value, out);
    try {
      for (const key of keys) {
        let child: unknown;
        try {
          child = this.visitProperty(
            key,
            () => (value as Record<string, unknown>)[key],
            matchers,
            depth,
            seen
          );
        } catch (err) {
          child = '[Getter threw: ' + (err instanceof Error ? err.message : String(err)) + ']';
        }
        setKey(out, key, child);
      }
    } finally {
      seen.delete(value);
    }
    return out;
  }

  /** Redacts or visits the value stored under `key`; `read` is only called when needed. */
  private visitProperty(
    key: string,
    read: () => unknown,
    matchers: Matcher[],
    depth: number,
    seen: Map<object, unknown>
  ): unknown {
    key = key.toLowerCase();
    if (this.keys.has(key)) return REDACTED;

    const next: Matcher[] = [];
    for (const [path, index] of matchers) {
      const segment = path[index];
      if (segment === key || segment === '*') {
        if (index + 1 === path.length) return REDACTED;
        next.push([path, index + 1]);
      }
    }
    return this.visit(read(), next, depth + 1, seen);
  }
}
