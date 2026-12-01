const MAX_CAUSE_DEPTH = 10;

function read(obj: object, key: string): unknown {
  try {
    return (obj as Record<string, unknown>)[key];
  } catch (err) {
    return '[Getter threw: ' + (err instanceof Error ? err.message : String(err)) + ']';
  }
}

export class ErrorSerializer {
  /**
   * Converts an Error into a plain object (name, message, stack, Node.js error
   * properties, own enumerable properties and the `cause` chain). Self-referencing
   * cause chains become `"[Circular]"` and throwing getters are reported in place.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public 1.x return type: a plain object, or the input itself when it is not an object
  serialize(err: unknown, seen: Set<unknown> = new Set()): any {
    if (!err) {
      return err;
    }
    
    if (typeof err !== 'object') {
      return err;
    }

    if (seen.has(err)) {
      return '[Circular]';
    }
    if (seen.size >= MAX_CAUSE_DEPTH) {
      return '[Max Depth]';
    }
    seen.add(err);

    const serialized: Record<string, unknown> = {
      message: read(err, 'message') || 'Unknown error',
      name: read(err, 'name') || 'Error',
      stack: read(err, 'stack')
    };

    if ('code' in err) {
      serialized.code = read(err, 'code');
    }

    if ('errno' in err) {
      serialized.errno = read(err, 'errno');
    }

    if ('syscall' in err) {
      serialized.syscall = read(err, 'syscall');
    }

    if ('path' in err) {
      serialized.path = read(err, 'path');
    }

    if ('address' in err) {
      serialized.address = read(err, 'address');
    }

    if ('port' in err) {
      serialized.port = read(err, 'port');
    }

    for (const key of Object.keys(err)) {
      if (!(key in serialized) && key !== 'constructor' && key !== '__proto__') {
        const value = read(err, key);
        if (value !== undefined) {
          serialized[key] = value;
        }
      }
    }

    const cause = read(err, 'cause');
    if (cause !== undefined && cause !== null) {
      serialized.cause = typeof cause === 'object' ? this.serialize(cause, seen) : cause;
    }

    return serialized;
  }

  enhanceStack(stack: string): string {
    if (!stack) return stack;

    const lines = stack.split('\n');
    const enhanced = lines.map(line => {
      if (line.includes('node_modules')) {
        return `\x1b[90m${line}\x1b[0m`;
      }
      if (line.includes('at ')) {
        return `\x1b[33m${line}\x1b[0m`;
      }
      return line;
    });

    return enhanced.join('\n');
  }
}