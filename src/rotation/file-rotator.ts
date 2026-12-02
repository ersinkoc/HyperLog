import { promises as fs, existsSync, renameSync } from 'fs';
import { dirname, basename, extname, join } from 'path';
import { createGzip } from 'zlib';
import { createReadStream, createWriteStream } from 'fs';
import { pipeline } from 'stream/promises';

export interface FileRotatorOptions {
  filename: string;
  maxSize?: string;
  /**
   * How many rotated files to keep (the active file is not counted), or an age such
   * as `'14d'` after which rotated files are deleted.
   */
  maxFiles?: number | string;
  compress?: boolean;
  datePattern?: string;
  compressionLevel?: number;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function splitName(filename: string): { dir: string; name: string; ext: string } {
  const base = basename(filename);
  const ext = extname(base);
  return { dir: dirname(filename), name: ext ? base.slice(0, -ext.length) : base, ext };
}

export class FileRotator {
  private options: FileRotatorOptions;
  private currentDate?: string;

  constructor(options: FileRotatorOptions) {
    this.options = options;
    this.updateCurrentDate();
  }

  /** The file logs should currently go to (includes the date when `datePattern` is set). */
  getFilename(): string {
    if (this.options.datePattern) {
      return this.getDateBasedFilename();
    }
    return this.options.filename;
  }

  private getDateBasedFilename(): string {
    const date = this.formatDate(new Date(), this.options.datePattern!);
    const { dir, name, ext } = splitName(this.options.filename);
    return join(dir, `${name}-${date}${ext}`);
  }

  private formatDate(date: Date, pattern: string): string {
    if (!pattern) return '';

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hour = String(date.getHours()).padStart(2, '0');

    return pattern
      .replace('YYYY', String(year))
      .replace('MM', month)
      .replace('DD', day)
      .replace('HH', hour);
  }

  /**
   * Renames `filename` (default: the current file) to the next free numbered name,
   * e.g. `app.log` -> `app.1.log`. Returns the new name, or null if the file does
   * not exist. Synchronous so that no log line can be written in between.
   */
  rotateSync(filename: string = this.getFilename()): string | null {
    if (!existsSync(filename)) {
      return null;
    }
    const rotatedName = this.getRotatedFilename(filename);
    renameSync(filename, rotatedName);
    return rotatedName;
  }

  /** Compresses a rotated file (when `compress` is set) and applies `maxFiles`. */
  async compressAndCleanup(
    rotatedName: string | null,
    activeFilename: string = this.getFilename()
  ): Promise<void> {
    if (rotatedName && this.options.compress) {
      await this.compressFile(rotatedName);
      await fs.unlink(rotatedName);
    }
    await this.cleanup(activeFilename);
  }

  /** Rotates the current file, compresses it and applies `maxFiles`. Rejects on I/O errors. */
  async rotate(): Promise<void> {
    const active = this.getFilename();
    const rotatedName = this.rotateSync(active);
    if (rotatedName) {
      await this.compressAndCleanup(rotatedName, active);
    }
  }

  private getRotatedFilename(filename: string): string {
    const { dir, name, ext } = splitName(filename);

    let counter = 1;
    let rotatedName: string;

    do {
      rotatedName = join(dir, `${name}.${counter}${ext}`);
      counter++;
    } while (existsSync(rotatedName) || existsSync(rotatedName + '.gz'));

    return rotatedName;
  }

  private async compressFile(filename: string): Promise<void> {
    const gzip = createGzip({ level: this.options.compressionLevel || 6 });
    const source = createReadStream(filename);
    const destination = createWriteStream(filename + '.gz');

    await pipeline(source, gzip, destination);
  }

  /**
   * Matches the files this rotator produces (and nothing else): `app.1.log`,
   * `app.1.log.gz` and, with a date pattern, `app-2024-01-31.log`, `app-2024-01-31.1.log`.
   */
  private ownFilePattern(): RegExp {
    const { name, ext } = splitName(this.options.filename);
    const counter = '(?:\\.\\d+)';
    const gz = '(?:\\.gz)?';
    if (this.options.datePattern) {
      const date = escapeRegExp(this.options.datePattern)
        .replace('YYYY', '\\d{4}')
        .replace('MM', '\\d{2}')
        .replace('DD', '\\d{2}')
        .replace('HH', '\\d{2}');
      return new RegExp(`^${escapeRegExp(name)}-${date}${counter}?${escapeRegExp(ext)}${gz}$`);
    }
    return new RegExp(`^${escapeRegExp(name)}${counter}${escapeRegExp(ext)}${gz}$`);
  }

  private async cleanup(activeFilename: string = this.getFilename()): Promise<void> {
    if (this.options.maxFiles === undefined || this.options.maxFiles === null) return;

    const dir = dirname(this.options.filename);
    const active = basename(activeFilename);
    const pattern = this.ownFilePattern();

    const files = await fs.readdir(dir);
    const logFiles = files.filter((f) => f !== active && pattern.test(f)).map((f) => join(dir, f));

    const fileStats = await Promise.all(
      logFiles.map(async (f) => ({
        path: f,
        mtime: (await fs.stat(f)).mtime,
      }))
    );

    fileStats.sort((a, b) => b.mtime.getTime() - a.mtime.getTime());

    // Check if maxFiles is a days string (e.g., '2d')
    if (typeof this.options.maxFiles === 'string') {
      const match = this.options.maxFiles.match(/^(\d+)d$/);
      if (match) {
        const days = parseInt(match[1]!, 10);
        const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
        const filesToDelete = fileStats.filter((f) => f.mtime.getTime() < cutoff);
        await Promise.all(filesToDelete.map((f) => fs.unlink(f.path)));
        return;
      }
    }

    // Otherwise use numeric maxFiles as count
    const maxFiles = this.parseMaxFiles(this.options.maxFiles);
    const filesToDelete = fileStats.slice(maxFiles);
    await Promise.all(filesToDelete.map((f) => fs.unlink(f.path)));
  }

  private parseMaxFiles(maxFiles: number | string): number {
    if (typeof maxFiles === 'number') {
      return Math.max(0, maxFiles);
    }

    const parsed = parseInt(maxFiles, 10);
    return Number.isNaN(parsed) ? 10 : Math.max(0, parsed);
  }

  private updateCurrentDate(): void {
    if (this.options.datePattern) {
      this.currentDate = this.formatDate(new Date(), this.options.datePattern);
    }
  }

  /** True (once) when the date-based filename changed since the last check. */
  needsRotation(): boolean {
    if (!this.options.datePattern) return false;

    const newDate = this.formatDate(new Date(), this.options.datePattern);
    if (newDate !== this.currentDate) {
      this.currentDate = newDate;
      return true;
    }

    return false;
  }
}
