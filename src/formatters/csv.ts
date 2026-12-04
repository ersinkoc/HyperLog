import type { Formatter, LogEntry } from '../core/types';
import { safeStringify } from '../utils/safe-stringify';
import { definedOnly } from '../utils/defined';

export interface CSVFormatterOptions {
  fields?: string[];
  delimiter?: string;
  includeHeader?: boolean;
}

export class CSVFormatter implements Formatter {
  private options: Required<CSVFormatterOptions>;
  private headerWritten: boolean = false;

  constructor(options: CSVFormatterOptions = {}) {
    this.options = {
      fields: ['time', 'level', 'name', 'hostname', 'pid', 'msg'],
      delimiter: ',',
      includeHeader: true,
      ...definedOnly(options),
    };
  }

  format(entry: LogEntry): string {
    let result = '';

    // Write header if needed
    if (this.options.includeHeader && !this.headerWritten) {
      result = this.options.fields.join(this.options.delimiter) + '\n';
      this.headerWritten = true;
    }

    // Write data row
    const values = this.options.fields.map((field) => {
      const value = this.getFieldValue(entry, field);
      return this.escapeValue(value);
    });

    result += values.join(this.options.delimiter);
    return result;
  }

  private getFieldValue(entry: LogEntry, field: string): unknown {
    if (field === 'time' && entry.time) {
      const date = new Date(entry.time);
      return Number.isNaN(date.getTime()) ? entry.time : date.toISOString();
    }

    if (field === 'err' && entry.err) {
      if (typeof entry.err !== 'object') return entry.err;
      return entry.err.message || entry.err.name || 'Error';
    }

    return entry[field] ?? '';
  }

  private escapeValue(value: unknown): string {
    if (value === null || value === undefined) {
      return '';
    }

    const normalized: unknown = typeof value === 'object' ? safeStringify.normalize(value) : value;
    const str =
      typeof normalized === 'object' && normalized !== null
        ? JSON.stringify(normalized)
        : String(normalized);

    // Check if value needs escaping
    if (
      !str.includes(this.options.delimiter) &&
      !str.includes('"') &&
      !str.includes('\n') &&
      !str.includes('\r')
    ) {
      return str;
    }

    // Escape quotes and wrap in quotes
    return '"' + str.replace(/"/g, '""') + '"';
  }

  reset(): void {
    this.headerWritten = false;
  }
}
