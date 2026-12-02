import { closeSync, fstatSync, mkdirSync, openSync, writeSync } from 'fs';
import { dirname } from 'path';
import { type Transport, type LogEntry, type LogLevel } from '../core/types';
import { JSONFormatter } from '../formatters/json';
import { FileRotator } from '../rotation/file-rotator';
import { registerExitFlush, unregisterExitFlush } from '../utils/exit-hooks';

export interface FileTransportOptions {
  level?: LogLevel;
  filename: string;
  /** Rotate when the file would grow beyond this size, e.g. `'10MB'`, `'500KB'`. */
  maxSize?: string;
  /** Rotated files to keep (the active file is not counted), or an age such as `'14d'`. */
  maxFiles?: number | string;
  /** Gzip rotated files. */
  compress?: boolean;
  /** Characters to buffer in memory before writing to disk. Default 4096. */
  bufferSize?: number;
  /**
   * Milliseconds after which buffered lines are written even if `bufferSize` was not
   * reached. Default 1000; `0` disables the timer (lines are then written when the
   * buffer fills, on `flush()`/`close()` and on process exit).
   */
  flushInterval?: number;
  /** Daily/hourly files: `'YYYY-MM-DD'` writes to `app-2024-01-31.log`. Tokens: YYYY, MM, DD, HH. */
  datePattern?: string;
  /** `'json'` (default) or a function; returning `null`/`undefined` skips the entry. */
  format?: 'json' | ((entry: LogEntry) => string | null | undefined);
  /**
   * Receives write, rotation and compression errors (e.g. ENOSPC). Default: printed
   * with console.error. Errors opening the file are thrown by the constructor.
   */
  onError?: (err: Error) => void;
}

const DEFAULT_FLUSH_INTERVAL = 1000;

function parseSize(size: string): number {
  const match = String(size)
    .trim()
    .match(/^(\d+)\s*(k|m|g)?b?$/i);
  if (!match) throw new Error(`Invalid size format: ${size}`);

  const value = parseInt(match[1]!, 10);
  const unit = match[2]?.toLowerCase();

  switch (unit) {
    case 'k':
      return value * 1024;
    case 'm':
      return value * 1024 * 1024;
    case 'g':
      return value * 1024 * 1024 * 1024;
    default:
      return value;
  }
}

/**
 * Appends log lines to a file.
 *
 * Lines are buffered in memory and written with synchronous `fs.writeSync` calls when
 * the buffer fills, every `flushInterval` ms, on `flush()`/`close()` and on process
 * exit (including `process.exit()` and uncaught exceptions). Synchronous writes keep
 * lines in order, never split a line across rotated files, and guarantee that buffered
 * lines reach the file before the process exits. Rotation (`maxSize`, `datePattern`)
 * happens between two lines; compression and `maxFiles` cleanup run in the background.
 */
export class FileTransport implements Transport {
  type = 'file';
  level?: LogLevel;
  private options: FileTransportOptions;
  private formatter: JSONFormatter;
  private rotator: FileRotator;
  private fd: number | null = null;
  private activeFilename = '';
  private currentSize: number = 0;
  private buffer: string[] = [];
  private bufferedLength = 0;
  private bufferSize: number;
  private flushTimer?: NodeJS.Timeout;
  private closed: boolean = false;
  private closePromise?: Promise<void>;
  private maxSize?: number;
  private background = new Set<Promise<void>>();

  /**
   * @throws if `maxSize` is malformed or the log file cannot be opened (e.g. EACCES).
   */
  constructor(options: FileTransportOptions) {
    this.options = options;
    this.level = options.level;
    this.formatter = new JSONFormatter();
    this.bufferSize = options.bufferSize ?? 4096;
    this.rotator = new FileRotator(options);

    if (options.maxSize) {
      this.maxSize = parseSize(options.maxSize);
    }

    mkdirSync(dirname(options.filename), { recursive: true });
    this.open();

    const interval = options.flushInterval ?? DEFAULT_FLUSH_INTERVAL;
    if (interval > 0) {
      this.flushTimer = setInterval(() => this.flushSync(), interval);
      this.flushTimer.unref();
    }

    registerExitFlush(this);
  }

  /** Kept for compatibility: the file is opened synchronously by the constructor. */
  // eslint-disable-next-line @typescript-eslint/require-await -- 1.x public API returns a promise
  async waitForInit(): Promise<void> {
    return;
  }

  write(entry: LogEntry): void {
    if (this.closed) return;

    let line = this.formatEntry(entry);
    if (line === null || line === undefined) return;
    line = String(line);
    if (!line.endsWith('\n')) line += '\n';
    this.buffer.push(line);
    this.bufferedLength += line.length;

    if (this.bufferedLength >= this.bufferSize) {
      this.flushSync();
    }
  }

  private formatEntry(entry: LogEntry): string | null | undefined {
    if (typeof this.options.format === 'function') {
      return this.options.format(entry);
    }
    return this.formatter.format(entry);
  }

  /** Synchronously writes all buffered lines to the file. */
  flushSync(): void {
    if (this.buffer.length === 0) return;

    const lines = this.buffer;
    this.buffer = [];
    this.bufferedLength = 0;

    try {
      if (this.fd === null) {
        // A previous reopen failed (e.g. permissions changed); try again.
        this.open();
      }
      this.writeLines(lines);
    } catch (err) {
      this.reportError(err);
    }
  }

  /** Writes buffered lines and waits for background compression/cleanup. */
  async flush(): Promise<void> {
    this.flushSync();
    await this.settleBackground();
  }

  private writeLines(lines: string[]): void {
    if (this.rotator.needsRotation()) {
      this.switchToNewDateFile();
    }

    if (!this.maxSize) {
      const data = lines.length === 1 ? lines[0]! : lines.join('');
      this.writeAll(data);
      this.currentSize += Buffer.byteLength(data);
      return;
    }

    let chunk = '';
    let chunkBytes = 0;
    for (const line of lines) {
      const bytes = Buffer.byteLength(line);
      const sizeSoFar = this.currentSize + chunkBytes;
      if (sizeSoFar > 0 && sizeSoFar + bytes > this.maxSize) {
        if (chunk) {
          this.writeAll(chunk);
          this.currentSize += chunkBytes;
          chunk = '';
          chunkBytes = 0;
        }
        this.rotateBySize();
      }
      chunk += line;
      chunkBytes += bytes;
    }
    if (chunk) {
      this.writeAll(chunk);
      this.currentSize += chunkBytes;
    }
  }

  private writeAll(data: string): void {
    const buf = Buffer.from(data, 'utf8');
    let offset = 0;
    while (offset < buf.length) {
      offset += writeSync(this.fd!, buf, offset, buf.length - offset);
    }
  }

  private open(): void {
    this.activeFilename = this.rotator.getFilename();
    this.fd = openSync(this.activeFilename, 'a');
    this.currentSize = fstatSync(this.fd).size;
  }

  private closeFd(): void {
    if (this.fd !== null) {
      const fd = this.fd;
      this.fd = null;
      closeSync(fd);
    }
  }

  private rotateBySize(): void {
    const previous = this.activeFilename;
    this.closeFd();
    let rotated: string | null = null;
    try {
      rotated = this.rotator.rotateSync(previous);
    } catch (err) {
      // Keep appending to the same file rather than losing lines.
      this.reportError(err);
    }
    this.open();
    if (rotated) {
      this.runInBackground(this.rotator.compressAndCleanup(rotated, this.activeFilename));
    }
  }

  private switchToNewDateFile(): void {
    const previous = this.activeFilename;
    this.closeFd();
    this.open();
    if (previous !== this.activeFilename) {
      this.runInBackground(
        this.rotator.compressAndCleanup(
          this.options.compress ? previous : null,
          this.activeFilename
        )
      );
    }
  }

  private runInBackground(task: Promise<void>): void {
    const tracked = task
      .catch((err) => this.reportError(err))
      .finally(() => {
        this.background.delete(tracked);
      });
    this.background.add(tracked);
  }

  private async settleBackground(): Promise<void> {
    while (this.background.size > 0) {
      await Promise.all(Array.from(this.background));
    }
  }

  private reportError(err: unknown): void {
    const error = err instanceof Error ? err : new Error(String(err));
    if (this.options.onError) {
      this.options.onError(error);
    } else {
      console.error('hyperlog FileTransport error:', error);
    }
  }

  /** Writes buffered lines, waits for background work and closes the file. Idempotent. */
  close(): Promise<void> {
    if (!this.closePromise) {
      this.closePromise = this.doClose();
    }
    return this.closePromise;
  }

  private async doClose(): Promise<void> {
    this.flushSync();
    this.closed = true;
    if (this.flushTimer) {
      clearInterval(this.flushTimer);
      this.flushTimer = undefined;
    }
    unregisterExitFlush(this);
    await this.settleBackground();
    try {
      this.closeFd();
    } catch (err) {
      this.reportError(err);
    }
  }
}
