import type { Formatter, LogEntry, LogLevel } from '../core/types';
import { safeStringify } from '../utils/safe-stringify';
import { escapeControlChars } from '../utils/sanitize';
import { definedOnly } from '../utils/defined';

export interface PrettyFormatterOptions {
  colors?: boolean;
  timestamp?: string | boolean;
}

export class PrettyFormatter implements Formatter {
  private options: PrettyFormatterOptions;
  private colors: Record<LogLevel, string>;
  private reset = '\x1b[0m';

  constructor(options: PrettyFormatterOptions = {}) {
    this.options = {
      colors: true,
      timestamp: 'ISO8601',
      ...definedOnly(options),
    };

    this.colors = {
      trace: '\x1b[90m', // gray
      debug: '\x1b[36m', // cyan
      info: '\x1b[32m', // green
      warn: '\x1b[33m', // yellow
      error: '\x1b[31m', // red
      fatal: '\x1b[35m', // magenta
    };
  }

  format(entry: LogEntry): string {
    const parts: string[] = [];

    // Timestamp
    if (this.options.timestamp && entry.time !== undefined) {
      const timestamp = this.formatTimestamp(entry.time);
      parts.push(this.colorize(timestamp, '\x1b[90m'));
    }

    // Level
    const level = escapeControlChars(String(entry.level).toUpperCase()).padEnd(5);
    parts.push(this.colorize(level, this.colors[entry.level] ?? ''));

    // Name
    if (entry.name) {
      parts.push(this.colorize(`[${escapeControlChars(String(entry.name))}]`, '\x1b[36m'));
    }

    // PID
    if (entry.pid) {
      parts.push(this.colorize(`(${escapeControlChars(String(entry.pid))})`, '\x1b[90m'));
    }

    // Message
    if (entry.msg) {
      parts.push(escapeControlChars(String(entry.msg)));
    }

    // Additional fields
    const additionalFields = this.getAdditionalFields(entry);
    if (Object.keys(additionalFields).length > 0) {
      const formatted = this.formatObject(additionalFields);
      parts.push(formatted);
    }

    // Error
    if (entry.err) {
      parts.push('\n' + this.formatError(entry.err));
    }

    return parts.join(' ');
  }

  private formatTimestamp(time: number): string {
    if (this.options.timestamp === 'ISO8601') {
      const date = new Date(time);
      if (!Number.isNaN(date.getTime())) return date.toISOString();
    }
    return escapeControlChars(String(time));
  }

  private colorize(text: string, color: string): string {
    if (!this.options.colors) {
      return text;
    }
    return color + text + this.reset;
  }

  private getAdditionalFields(entry: LogEntry): Record<string, unknown> {
    const {
      level: _,
      time: __,
      msg: ___,
      err: ____,
      name: _____,
      pid: ______,
      hostname: _______,
      ...rest
    } = entry;
    return rest;
  }

  private formatObject(obj: Record<string, unknown>): string {
    const pairs = Object.keys(obj).map((key) => {
      const value: unknown = safeStringify.normalize(obj[key]);
      const formattedValue =
        typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
      return `${escapeControlChars(key)}=${escapeControlChars(formattedValue)}`;
    });
    return pairs.join(' ');
  }

  private formatError(value: unknown): string {
    if (!value || typeof value !== 'object') {
      return String(value);
    }
    // An Error or a serialized one (plain object); any field may be missing
    const err = value as {
      name?: string;
      message?: string;
      code?: string | number;
      stack?: unknown;
    };

    const parts: string[] = [];

    if (err.name || err.message) {
      const errorLine = escapeControlChars(
        `${err.name || 'Error'}: ${err.message || 'Unknown error'}`
      );
      parts.push(this.colorize(errorLine, '\x1b[31m'));
    }

    if (err.code) {
      parts.push(this.colorize(`Code: ${escapeControlChars(String(err.code))}`, '\x1b[33m'));
    }

    if (typeof err.stack === 'string') {
      // Keep the stack's own line breaks, but neutralise control characters inside lines.
      const stack = err.stack
        .split('\n')
        .slice(1)
        .map((line: string) => escapeControlChars(line))
        .join('\n');
      parts.push(this.colorize(stack, '\x1b[90m'));
    }

    return parts.join('\n');
  }
}
