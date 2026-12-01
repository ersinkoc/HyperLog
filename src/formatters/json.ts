import type { Formatter, LogEntry } from '../core/types';
import { SafeStringify, type SafeStringifyOptions } from '../utils/safe-stringify';

export type JSONFormatterOptions = SafeStringifyOptions;

export class JSONFormatter implements Formatter {
  private safeStringify: SafeStringify;

  constructor(options: JSONFormatterOptions = {}) {
    this.safeStringify = new SafeStringify(options);
  }

  format(entry: LogEntry): string {
    return this.safeStringify.stringify(entry);
  }
}
