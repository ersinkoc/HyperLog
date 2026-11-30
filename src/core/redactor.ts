import { ErrorSerializer } from '../utils/error-serializer';

const REDACTED = '[REDACTED]';
const MAX_DEPTH = 100;

type Matcher = readonly [path: readonly string[], index: number];

function isLeaf(value: any): boolean {
  return (
    value instanceof Date ||
    value instanceof RegExp ||
    value instanceof Map ||
    value instanceof Set ||
    ArrayBuffer.isView(value) ||
    value instanceof ArrayBuffer ||
    (typeof value.toJSON === 'function' && !Array.isArray(value))
  );
}

function setKey(target: Record<string, any>, key: string, value: any): void {
  if (key === '__proto__') {
    Object.defineProperty(target, key, { value, enumerable: true, writable: true, configurable: true });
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

  constructor(fields: string[]) {
    this.keys = new Set(fields.filter(f => !f.includes('.')));
    this.paths = fields.filter(f => f.includes('.')).map(f => f.split('.'));
  }

  redact<T extends Record<string, any>>(entry: T): T {
    const rootMatchers: Matcher[] = this.paths.map(path => [path, 0] as const);
    return this.visit(entry, rootMatchers, 0, new Map()) as T;
  }

  private visit(value: any, matchers: Matcher[], depth: number, seen: Map<any, any>): any {
    if (typeof value !== 'object' || value === null) return value;
    if (seen.has(value)) return seen.get(value);
    if (depth >= MAX_DEPTH) return '[Max Depth]';

    if (value instanceof Error) {
      // Serialize Errors so their own properties are redacted too; a reference back to
      // the Error from inside it becomes "[Circular]".
      seen.set(value, '[Circular]');
      const result = this.visit(this.errorSerializer.serialize(value), matchers, depth, seen);
      seen.set(value, result);
      return result;
    }
    if (isLeaf(value)) return value;

    const isArray = Array.isArray(value);
    const out: any = isArray ? [] : {};
    seen.set(value, out);

    let keys: string[];
    try {
      keys = Object.keys(value);
    } catch {
      return value;
    }

    for (const key of keys) {
      if (this.keys.has(key)) {
        setKey(out, key, REDACTED);
        continue;
      }

      let redactHere = false;
      const next: Matcher[] = [];
      for (const [path, index] of matchers) {
        const segment = path[index];
        if (segment === key || segment === '*') {
          if (index + 1 === path.length) redactHere = true;
          else next.push([path, index + 1]);
        }
      }
      if (redactHere) {
        setKey(out, key, REDACTED);
        continue;
      }

      let child: any;
      try {
        child = value[key];
      } catch (err) {
        setKey(out, key, '[Getter threw: ' + (err instanceof Error ? err.message : String(err)) + ']');
        continue;
      }
      setKey(out, key, this.visit(child, next, depth + 1, seen));
    }
    return out;
  }
}
