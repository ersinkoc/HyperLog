export interface SafeStringifyOptions {
  /**
   * Objects nested deeper than this are replaced by `"[Max Depth]"`.
   * Prevents stack overflows on very deep structures. Default: 100.
   */
  maxDepth?: number;
  /**
   * Strings longer than this are truncated and suffixed with
   * `...[truncated N chars]`. Default: no limit.
   */
  maxStringLength?: number;
}

const DEFAULT_MAX_DEPTH = 100;

function defineKey(target: Record<string, unknown>, key: string, value: unknown): void {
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

function describeThrown(err: unknown): string {
  try {
    return err instanceof Error ? err.message : String(err);
  } catch {
    return 'unknown error';
  }
}

/**
 * JSON serialization that never throws and never loses a whole log line:
 * circular references become `"[Circular]"` (shared, non-circular references are
 * serialized normally), BigInts become strings, Errors keep `cause` chains and
 * custom properties, throwing getters / `toJSON` methods are reported in place,
 * and very deep objects are cut at `maxDepth`.
 */
export class SafeStringify {
  private maxDepth: number;
  private maxStringLength?: number;

  constructor(options: SafeStringifyOptions = {}) {
    this.maxDepth = options.maxDepth ?? DEFAULT_MAX_DEPTH;
    this.maxStringLength = options.maxStringLength;
  }

  stringify(
    obj: unknown,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 1.x public type, the same as JSON.stringify's replacer
    replacer?: (key: string, value: any) => any,
    space?: string | number
  ): string {
    try {
      const result = JSON.stringify(this.normalize(obj), replacer, space);
      // JSON.stringify returns undefined for e.g. a top-level undefined
      return result === undefined ? 'null' : result;
    } catch (err) {
      // Only reachable through a throwing user `replacer`; still emit valid JSON.
      return JSON.stringify({ error: '[Stringify Error: ' + describeThrown(err) + ']' });
    }
  }

  /**
   * Converts any value into a structure that `JSON.stringify` can serialize
   * without throwing. The input is never mutated.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 1.x public return type (any JSON-serializable value)
  normalize(value: unknown): any {
    return this.walk(value, [], 0);
  }

  private walk(value: unknown, ancestors: unknown[], depth: number): unknown {
    switch (typeof value) {
      case 'string':
        return this.truncate(value);
      case 'number':
      case 'boolean':
      case 'undefined':
        return value;
      case 'bigint':
        return value.toString();
      case 'function':
        return '[Function: ' + (value.name || 'anonymous') + ']';
      case 'symbol':
        return value.toString();
    }

    if (value === null) return null;

    if (ancestors.includes(value)) return '[Circular]';
    if (depth >= this.maxDepth) return '[Max Depth]';

    if (value instanceof Error) {
      return this.walkError(value, ancestors, depth);
    }
    if (value instanceof Date) {
      return Number.isNaN(value.getTime()) ? null : value.toISOString();
    }
    if (value instanceof RegExp) {
      return value.toString();
    }

    ancestors.push(value);
    try {
      if (typeof (value as { toJSON?: unknown }).toJSON === 'function') {
        let json: unknown;
        try {
          json = (value as { toJSON(): unknown }).toJSON();
        } catch (err) {
          return '[toJSON threw: ' + describeThrown(err) + ']';
        }
        return this.walk(json, ancestors, depth + 1);
      }

      if (Array.isArray(value)) {
        const out: unknown[] = new Array<unknown>(value.length);
        for (let i = 0; i < value.length; i++) {
          const item = this.walk(value[i], ancestors, depth + 1);
          out[i] = item === undefined ? null : item;
        }
        return out;
      }

      if (value instanceof Set) {
        return this.walk(Array.from(value), ancestors, depth + 1);
      }

      if (value instanceof Map) {
        const out: Record<string, unknown> = {};
        for (const [k, v] of value as Map<unknown, unknown>) {
          const item = this.walk(v, ancestors, depth + 1);
          if (item !== undefined) defineKey(out, String(k), item);
        }
        return out;
      }

      return this.walkObject(value as object, ancestors, depth, {});
    } finally {
      ancestors.pop();
    }
  }

  private walkObject(
    value: object,
    ancestors: unknown[],
    depth: number,
    out: Record<string, unknown>
  ): Record<string, unknown> {
    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch (err) {
      return { error: '[Unserializable: ' + describeThrown(err) + ']' };
    }
    for (const key of keys) {
      let item: unknown;
      try {
        item = (value as Record<string, unknown>)[key];
      } catch (err) {
        defineKey(out, key, '[Getter threw: ' + describeThrown(err) + ']');
        continue;
      }
      item = this.walk(item, ancestors, depth + 1);
      if (item !== undefined) defineKey(out, key, item);
    }
    return out;
  }

  private walkError(err: Error, ancestors: unknown[], depth: number): Record<string, unknown> {
    ancestors.push(err);
    try {
      const read = (key: string): unknown => {
        try {
          return (err as unknown as Record<string, unknown>)[key];
        } catch (e) {
          return '[Getter threw: ' + describeThrown(e) + ']';
        }
      };
      const out: Record<string, unknown> = {
        name: this.walk(read('name'), ancestors, depth + 1),
        message: this.walk(read('message'), ancestors, depth + 1),
        stack: this.walk(read('stack'), ancestors, depth + 1),
      };
      this.walkObject(err, ancestors, depth, out);
      const cause = read('cause');
      if (cause !== undefined && !('cause' in out)) {
        out.cause = this.walk(cause, ancestors, depth + 1);
      }
      const errors = read('errors');
      if (Array.isArray(errors) && !('errors' in out)) {
        out.errors = this.walk(errors, ancestors, depth + 1);
      }
      return out;
    } finally {
      ancestors.pop();
    }
  }

  private truncate(value: string): string {
    const max = this.maxStringLength;
    if (max === undefined || value.length <= max) return value;
    return value.slice(0, max) + `...[truncated ${value.length - max} chars]`;
  }
}

/** Shared instance with default limits. */
export const safeStringify = new SafeStringify();
