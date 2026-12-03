import type { Formatter, LogEntry } from '../core/types';
import { safeStringify } from '../utils/safe-stringify';

export class LogfmtFormatter implements Formatter {
  format(entry: LogEntry): string {
    const pairs: string[] = [];

    // Add standard fields in consistent order
    if (entry.time) {
      pairs.push(`time=${this.formatValue(new Date(entry.time).toISOString())}`);
    }

    if (entry.level) {
      pairs.push(`level=${this.formatValue(entry.level)}`);
    }

    if (entry.name) {
      pairs.push(`name=${this.formatValue(entry.name)}`);
    }

    if (entry.hostname) {
      pairs.push(`hostname=${this.formatValue(entry.hostname)}`);
    }

    if (entry.pid) {
      pairs.push(`pid=${this.formatValue(entry.pid)}`);
    }

    if (entry.msg) {
      pairs.push(`msg=${this.formatValue(entry.msg)}`);
    }

    // Add error fields
    if (entry.err && typeof entry.err !== 'object') {
      // A thrown string or number: the value itself is the message.
      pairs.push(`error=${this.formatValue(entry.err)}`);
    } else if (entry.err) {
      const err = entry.err;
      if (err.message) {
        pairs.push(`error=${this.formatValue(err.message)}`);
      }
      if (err.name) {
        pairs.push(`errorName=${this.formatValue(err.name)}`);
      }
      if ('code' in err && err.code) {
        pairs.push(`errorCode=${this.formatValue(err.code)}`);
      }
      if (err.stack) {
        pairs.push(`errorStack=${this.formatValue(err.stack)}`);
      }
    }

    // Add remaining fields
    for (const [key, value] of Object.entries(entry)) {
      if (['time', 'level', 'name', 'hostname', 'pid', 'msg', 'err'].includes(key)) {
        continue;
      }

      const formattedValue = this.formatValue(value);
      if (formattedValue !== null) {
        pairs.push(`${this.formatKey(key)}=${formattedValue}`);
      }
    }

    return pairs.join(' ');
  }

  private formatValue(value: unknown): string | null {
    if (value === null) return 'null';
    if (value === undefined) return null;

    switch (typeof value) {
      case 'string':
        return this.escapeString(value);
      case 'number':
      case 'boolean':
        return String(value);
      case 'object': {
        const normalized: unknown = safeStringify.normalize(value);
        return this.escapeString(
          typeof normalized === 'string' ? normalized : JSON.stringify(normalized)
        );
      }
      default:
        // eslint-disable-next-line @typescript-eslint/no-base-to-string -- only bigint, symbol and function values get here
        return this.escapeString(String(value));
    }
  }

  private formatKey(key: string): string {
    // logfmt keys cannot contain spaces, quotes, '=' or control characters
    // eslint-disable-next-line no-control-regex -- matching control characters is the point
    const safe = key.replace(/[\s"=\u0000-\u001f\u007f-\u009f]/g, '_');
    return safe === '' ? '_' : safe;
  }

  private escapeString(str: string): string {
    // Check if string needs quoting (whitespace, quotes, '=', backslashes, control chars)
    // eslint-disable-next-line no-control-regex -- matching control characters is the point
    if (str !== '' && !/[\s"=\\\u0000-\u001f\u007f-\u009f]/.test(str)) {
      return str;
    }

    // JSON string escaping: quotes, backslashes, newlines and other control characters
    // are escaped, so a value can never start a new log line.
    return JSON.stringify(str).replace(
      /[\u007f-\u009f]/g,
      (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')
    );
  }
}
