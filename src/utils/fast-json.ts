export class FastJSON {
  private static readonly stringCache = new Map<string, string>();
  private static readonly cacheSize = 1000;

  private ancestors: unknown[] = [];

  stringify(obj: unknown): string {
    if (obj === null) return 'null';
    if (obj === undefined) return 'null';
    
    switch (typeof obj) {
      case 'string':
        return this.stringifyString(obj);
      case 'number':
        return this.stringifyNumber(obj);
      case 'boolean':
        return obj ? 'true' : 'false';
      case 'object': {
        if (obj instanceof Date) {
          return Number.isNaN(obj.getTime()) ? 'null' : `"${obj.toISOString()}"`;
        }
        if (this.ancestors.includes(obj)) {
          return '"[Circular]"';
        }
        this.ancestors.push(obj);
        try {
          return Array.isArray(obj) ? this.stringifyArray(obj) : this.stringifyObject(obj as Record<string, unknown>);
        } finally {
          this.ancestors.pop();
        }
      }
      default:
        // eslint-disable-next-line @typescript-eslint/no-base-to-string -- only bigint, symbol and function values get here
        return JSON.stringify(String(obj));
    }
  }

  private stringifyString(str: string): string {
    const cached = FastJSON.stringCache.get(str);
    if (cached !== undefined) return cached;

    // Native escaping handles quotes, backslashes and every control character.
    const result = JSON.stringify(str);
    this.addToCache(str, result);
    return result;
  }

  private stringifyNumber(num: number): string {
    if (Number.isFinite(num)) {
      return String(num);
    }
    return 'null';
  }

  private stringifyArray(arr: unknown[]): string {
    if (arr.length === 0) return '[]';
    
    let result = '[';
    for (let i = 0; i < arr.length; i++) {
      if (i > 0) result += ',';
      result += this.stringify(arr[i]);
    }
    result += ']';
    
    return result;
  }

  private stringifyObject(obj: Record<string, unknown>): string {
    const keys = Object.keys(obj);
    if (keys.length === 0) return '{}';
    
    let result = '{';
    let first = true;
    
    // Common log fields first for better performance
    const priorityFields = ['level', 'time', 'msg', 'name', 'hostname', 'pid'];
    
    for (const field of priorityFields) {
      if (Object.prototype.hasOwnProperty.call(obj, field) && obj[field] !== undefined) {
        const val = obj[field];
        // Skip functions and symbols
        if (typeof val === 'function' || typeof val === 'symbol') {
          continue;
        }
        if (!first) result += ',';
        result += `${JSON.stringify(field)}:${this.stringify(val)}`;
        first = false;
      }
    }
    
    // Then other fields
    for (const key of keys) {
      if (!priorityFields.includes(key) && obj[key] !== undefined) {
        const val = obj[key];
        // Skip functions and symbols
        if (typeof val === 'function' || typeof val === 'symbol') {
          continue;
        }
        if (!first) result += ',';
        result += `${JSON.stringify(key)}:${this.stringify(val)}`;
        first = false;
      }
    }
    
    result += '}';
    return result;
  }

  private addToCache(key: string, value: string): void {
    if (FastJSON.stringCache.size >= FastJSON.cacheSize) {
      // Simple LRU: clear half the cache when full
      const toDelete = Math.floor(FastJSON.cacheSize / 2);
      const keys = Array.from(FastJSON.stringCache.keys());
      for (let i = 0; i < toDelete; i++) {
        FastJSON.stringCache.delete(keys[i]!);
      }
    }
    FastJSON.stringCache.set(key, value);
  }

  static clearCache(): void {
    FastJSON.stringCache.clear();
  }
}