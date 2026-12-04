import {
  createReadStream,
  readFileSync,
  statSync,
  openSync,
  readSync,
  closeSync,
  watchFile,
  unwatchFile,
} from 'fs';
import { createInterface } from 'readline';
import { PrettyFormatter } from '../formatters/pretty';
import { CSVFormatter } from '../formatters/csv';
import { LogfmtFormatter } from '../formatters/logfmt';
import { escapeControlChars } from '../utils/sanitize';
import type { LogEntry } from '../core/types';

export interface CliIO {
  out: (line: string) => void;
  err: (line: string) => void;
  /** Colorize pretty output (default: false). */
  colors?: boolean;
  /** Stops `tail -f`. */
  signal?: AbortSignal;
  /** Polling interval for `tail -f` in ms (default 250). */
  pollInterval?: number;
}

const COMMANDS = {
  pretty: 'Pretty print JSON log files',
  tail: 'Show the last lines of a log file (-f to follow), optionally filtered',
  analyze: 'Analyze log patterns and statistics',
  convert: 'Convert JSON logs to csv, logfmt or json (--to)',
  merge: 'Merge multiple log files (--sort time)',
  extract: 'Extract logs by time range (--from, --to; a date-only --to includes that day)',
  perf: 'Performance analysis of "duration" fields (--slow ms)',
};

/** Options that take a value; everything else starting with '-' is a flag. */
const VALUE_OPTIONS = new Set([
  '--level',
  '--grep',
  '--lines',
  '--from',
  '--to',
  '--sort',
  '--slow',
  '-n',
]);

class CliError extends Error {}

interface ParsedArgs {
  command: string;
  positionals: string[];
  options: Map<string, string>;
  flags: Set<string>;
}

function parseArgs(argv: string[]): ParsedArgs {
  const [command = 'help', ...rest] = argv;
  const positionals: string[] = [];
  const options = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (VALUE_OPTIONS.has(arg)) {
      if (i + 1 >= rest.length) throw new CliError(`Option ${arg} requires a value`);
      options.set(arg, rest[++i]!);
    } else if (arg.startsWith('-') && arg !== '-') {
      flags.add(arg);
    } else {
      positionals.push(arg);
    }
  }
  return { command, positionals, options, flags };
}

function readVersion(): string {
  try {
    // dist/cli/index.js (and src/cli/cli.ts) -> package root
    return (
      JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
        version: string;
      }
    ).version;
  } catch {
    return 'unknown';
  }
}

function parseJSONLine(line: string): LogEntry | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as LogEntry)
      : undefined;
  } catch {
    return undefined;
  }
}

/** A calendar date without a time part, e.g. `2024-01-31` (parsed as midnight UTC). */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 24 * 60 * 60 * 1000;

function parseTime(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Date.parse(value);
  return NaN;
}

async function* readLines(filename: string): AsyncGenerator<string> {
  const rl = createInterface({ input: createReadStream(filename), crlfDelay: Infinity });
  for await (const line of rl) {
    yield line;
  }
}

export class LogCLI {
  private args: ParsedArgs = {
    command: 'help',
    positionals: [],
    options: new Map(),
    flags: new Set(),
  };
  private pretty: PrettyFormatter;

  constructor(
    private argv: string[],
    private io: CliIO
  ) {
    this.pretty = new PrettyFormatter({ colors: io.colors ?? false });
  }

  async run(): Promise<number> {
    try {
      this.args = parseArgs(this.argv);
      switch (this.args.command) {
        case 'pretty':
          await this.prettyCmd();
          break;
        case 'tail':
          await this.tail();
          break;
        case 'analyze':
          await this.analyze();
          break;
        case 'convert':
          await this.convert();
          break;
        case 'merge':
          await this.merge();
          break;
        case 'extract':
          await this.extract();
          break;
        case 'perf':
          await this.perf();
          break;
        case 'help':
        case '--help':
        case '-h':
          this.showHelp();
          break;
        case 'version':
        case '--version':
        case '-v':
          this.io.out(readVersion());
          break;
        default:
          this.io.err(`Unknown command: ${escapeControlChars(this.args.command)}`);
          this.showHelp();
          return 1;
      }
      return 0;
    } catch (error) {
      this.io.err('Error: ' + escapeControlChars((error as Error).message));
      return 1;
    }
  }

  private showHelp(): void {
    const out = this.io.out;
    out('HyperLog CLI - Log file manipulation and analysis tool\n');
    out('Usage: hyperlog <command> [options]\n');
    out('Commands:');
    Object.entries(COMMANDS).forEach(([cmd, desc]) => {
      out(`  ${cmd.padEnd(10)} ${desc}`);
    });
    out('\nOptions:');
    out('  --help, -h      Show this help');
    out('  --version, -v   Show the version');
    out('\nExamples:');
    out('  hyperlog pretty app.log');
    out('  hyperlog tail -f app.log --level error --grep database');
    out('  hyperlog analyze app.log');
    out('  hyperlog convert app.log --to csv');
    out('  hyperlog extract app.log --from 2024-01-01 --to 2024-01-31');
    out('  hyperlog perf app.log --slow 1000');
  }

  private filename(): string {
    const filename = this.args.positionals[0];
    if (!filename) {
      throw new CliError('Filename required');
    }
    return filename;
  }

  /** Pretty-prints one line; non-JSON lines are printed with control characters escaped. */
  private formatLine(line: string): string {
    const entry = parseJSONLine(line);
    if (entry && typeof entry.level === 'string') {
      try {
        return this.pretty.format(entry);
      } catch {
        // fall through
      }
    }
    return escapeControlChars(line);
  }

  private async prettyCmd(): Promise<void> {
    for await (const line of readLines(this.filename())) {
      this.io.out(this.formatLine(line));
    }
  }

  private async tail(): Promise<void> {
    const filename = this.filename();
    const follow = this.args.flags.has('-f') || this.args.flags.has('--follow');
    const levelFilter = this.args.options.get('--level');
    const grepFilter = this.args.options.get('--grep');
    const linesOption = this.args.options.get('--lines') ?? this.args.options.get('-n') ?? '10';
    const lines = Number(linesOption);
    if (!Number.isInteger(lines) || lines < 0) {
      throw new CliError(`Invalid --lines value: ${linesOption}`);
    }

    const content = readFileSync(filename, 'utf-8');
    const allLines = content.split('\n').filter((l) => l);
    const lastLines = lines === 0 ? [] : allLines.slice(-lines);

    const emit = (line: string) => {
      if (this.matchesFilters(line, levelFilter, grepFilter)) {
        this.io.out(this.formatLine(line));
      }
    };
    lastLines.forEach(emit);

    if (follow) {
      await this.follow(filename, Buffer.byteLength(content), emit);
    }
  }

  /** Polls the file for appended data until the signal aborts (Ctrl+C in the bin). */
  private follow(
    filename: string,
    startOffset: number,
    emit: (line: string) => void
  ): Promise<void> {
    return new Promise((resolve) => {
      let offset = startOffset;
      let partial = '';
      const readNew = () => {
        let size: number;
        try {
          size = statSync(filename).size;
        } catch {
          return; // file temporarily missing (rotation)
        }
        if (size < offset) {
          // truncated or rotated: start from the beginning of the new file
          offset = 0;
          partial = '';
        }
        if (size === offset) return;
        const fd = openSync(filename, 'r');
        try {
          const buf = Buffer.alloc(size - offset);
          const read = readSync(fd, buf, 0, buf.length, offset);
          offset += read;
          const text = partial + buf.subarray(0, read).toString('utf8');
          const parts = text.split('\n');
          partial = parts.pop() ?? '';
          parts.filter(Boolean).forEach(emit);
        } finally {
          closeSync(fd);
        }
      };
      const listener = () => readNew();
      watchFile(filename, { interval: this.io.pollInterval ?? 250 }, listener);
      const stop = () => {
        unwatchFile(filename, listener);
        readNew();
        resolve();
      };
      if (this.io.signal?.aborted) stop();
      else this.io.signal?.addEventListener('abort', stop, { once: true });
    });
  }

  private async analyze(): Promise<void> {
    const stats = {
      total: 0,
      levels: {} as Record<string, number>,
      errors: {} as Record<string, number>,
      timing: [] as number[],
      hourly: {} as Record<string, number>,
    };

    for await (const line of readLines(this.filename())) {
      const entry = parseJSONLine(line);
      if (!entry) continue;
      stats.total++;

      const level = String(entry.level);
      stats.levels[level] = (stats.levels[level] || 0) + 1;

      if (entry.err) {
        // Parsed JSON: an object, or a string/number/boolean (e.g. a thrown string)
        const err = entry.err as object | string | number | boolean;
        const errorKey =
          typeof err === 'object'
            ? `${entry.err.name}: ${entry.err.message}`
            : `Error: ${String(err)}`;
        stats.errors[errorKey] = (stats.errors[errorKey] || 0) + 1;
      }

      if (typeof entry.duration === 'number') {
        stats.timing.push(entry.duration);
      }

      const time = parseTime(entry.time);
      if (!Number.isNaN(time)) {
        const hour = new Date(time).getHours();
        stats.hourly[hour] = (stats.hourly[hour] || 0) + 1;
      }
    }

    this.printAnalysis(stats);
  }

  private printAnalysis(stats: {
    total: number;
    levels: Record<string, number>;
    errors: Record<string, number>;
    timing: number[];
  }): void {
    const out = this.io.out;
    out('\n=== Log Analysis ===\n');
    out(`Total entries: ${stats.total}`);

    out('\nLevel distribution:');
    Object.entries(stats.levels).forEach(([level, count]) => {
      const percent = ((count / stats.total) * 100).toFixed(1);
      out(`  ${escapeControlChars(level)}: ${count} (${percent}%)`);
    });

    if (Object.keys(stats.errors).length > 0) {
      out('\nTop errors:');
      Object.entries(stats.errors)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 10)
        .forEach(([error, count]) => out(`  ${count}x ${escapeControlChars(error)}`));
    }

    if (stats.timing.length > 0) {
      const sorted = stats.timing.sort((a, b) => a - b);
      out('\nPerformance timing:');
      out(`  Min: ${sorted[0]}ms`);
      out(`  Max: ${sorted[sorted.length - 1]}ms`);
      out(`  Avg: ${(sorted.reduce((a, b) => a + b, 0) / sorted.length).toFixed(1)}ms`);
      out(`  P50: ${sorted[Math.floor(sorted.length * 0.5)]}ms`);
      out(`  P95: ${sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))]}ms`);
      out(`  P99: ${sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99))]}ms`);
    }
  }

  private async convert(): Promise<void> {
    const filename = this.filename();
    const to = this.args.options.get('--to') || 'csv';
    let format: (entry: LogEntry) => string;
    if (to === 'csv') {
      const csv = new CSVFormatter();
      format = (entry) => csv.format(entry);
    } else if (to === 'logfmt') {
      const logfmt = new LogfmtFormatter();
      format = (entry) => logfmt.format(entry);
    } else if (to === 'json') {
      format = (entry) => JSON.stringify(entry);
    } else {
      throw new CliError(`Unsupported --to format: ${to} (use csv, logfmt or json)`);
    }

    for await (const line of readLines(filename)) {
      const entry = parseJSONLine(line);
      if (entry) this.io.out(format(entry));
    }
  }

  private async merge(): Promise<void> {
    const files = this.args.positionals;
    const sort = this.args.options.get('--sort') === 'time';

    if (files.length < 2) {
      throw new CliError('At least 2 files required');
    }

    const entries: LogEntry[] = [];
    for (const file of files) {
      for await (const line of readLines(file)) {
        const entry = parseJSONLine(line);
        if (entry) entries.push(entry);
      }
    }

    if (sort) {
      const key = (e: LogEntry) => {
        const t = parseTime(e.time);
        return Number.isNaN(t) ? 0 : t;
      };
      entries.sort((a, b) => key(a) - key(b));
    }

    entries.forEach((entry) => this.io.out(JSON.stringify(entry)));
  }

  private async extract(): Promise<void> {
    const filename = this.filename();
    const from = this.args.options.get('--from');
    const to = this.args.options.get('--to');

    if (!from || !to) {
      throw new CliError('--from and --to dates required');
    }

    const fromTime = Date.parse(from);
    const toTime = Date.parse(to);
    if (Number.isNaN(fromTime) || Number.isNaN(toTime)) {
      throw new CliError(`Invalid date in --from/--to: ${from} / ${to}`);
    }

    // A date-only --to (YYYY-MM-DD) includes that whole day (UTC): entries before the next
    // midnight match. Bounds with a time part (and --from) are used as given.
    const toEnd = DATE_ONLY.test(to) ? toTime + DAY_MS : undefined;

    for await (const line of readLines(filename)) {
      const entry = parseJSONLine(line);
      if (!entry) continue;
      const time = parseTime(entry.time);
      if (time >= fromTime && (toEnd === undefined ? time <= toTime : time < toEnd)) {
        this.io.out(line);
      }
    }
  }

  private async perf(): Promise<void> {
    const slowOption = this.args.options.get('--slow') || '1000';
    const slowThreshold = Number(slowOption);
    if (!Number.isFinite(slowThreshold)) {
      throw new CliError(`Invalid --slow value: ${slowOption}`);
    }
    const slowQueries: LogEntry[] = [];
    const responseTimes: number[] = [];

    for await (const line of readLines(this.filename())) {
      const entry = parseJSONLine(line);
      if (entry && typeof entry.duration === 'number') {
        responseTimes.push(entry.duration);
        if (entry.duration > slowThreshold) {
          slowQueries.push(entry);
        }
      }
    }

    const out = this.io.out;
    out('\n=== Performance Analysis ===\n');

    if (slowQueries.length > 0) {
      out(`Slow operations (>${slowThreshold}ms): ${slowQueries.length}`);
      slowQueries.slice(0, 10).forEach((entry) => {
        out(`  ${entry.duration}ms - ${escapeControlChars(String(entry.msg || 'No message'))}`);
      });
    }

    if (responseTimes.length > 0) {
      out('\nResponse time distribution:');
      this.createHistogram(responseTimes).forEach(({ range, count, bar }) => {
        out(`  ${range.padEnd(10)} ${bar} ${count}`);
      });
    }
  }

  private createHistogram(values: number[]): Array<{ range: string; count: number; bar: string }> {
    const buckets = [0, 10, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
    const counts: Record<string, number> = {};

    values.forEach((value) => {
      for (let i = buckets.length - 1; i >= 0; i--) {
        if (value >= buckets[i]!) {
          const range =
            i === buckets.length - 1 ? `${buckets[i]}+ms` : `${buckets[i]}-${buckets[i + 1]}ms`;
          counts[range] = (counts[range] || 0) + 1;
          break;
        }
      }
    });

    const countValues = Object.values(counts);
    const maxCount = countValues.length > 0 ? Math.max(...countValues) : 1;
    const barWidth = 40;

    return Object.entries(counts).map(([range, count]) => ({
      range,
      count,
      bar: '█'.repeat(Math.ceil((count / maxCount) * barWidth)),
    }));
  }

  private matchesFilters(line: string, level?: string, grep?: string): boolean {
    if (level) {
      const entry = parseJSONLine(line);
      if (!entry || entry.level !== level) return false;
    }

    if (grep && !line.includes(grep)) {
      return false;
    }

    return true;
  }
}

/** Runs the CLI with `argv` (without the node/script prefix) and returns the exit code. */
export function runCli(argv: string[], io: CliIO): Promise<number> {
  return new LogCLI(argv, io).run();
}
