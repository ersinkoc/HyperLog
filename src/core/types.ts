import type { MetricsSnapshot } from '../utils/metrics-aggregator';

export type LogLevel = 'trace' | 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface LogEntry {
  level: LogLevel;
  /** Milliseconds since the epoch. Absent when the logger was created with `timestamp: false`. */
  time?: number;
  msg?: string;
  err?: Error;
  hostname?: string;
  pid?: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- user fields of any shape; 1.x public type
  [key: string]: any;
}

export interface LoggerOptions {
  level?: LogLevel;
  name?: string;
  pretty?: boolean;
  timestamp?: boolean;
  hostname?: boolean;
  pid?: boolean;
  transports?: Transport[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 1.x public type: Record<string, any> also accepts interface-typed objects
  context?: Record<string, any>;
  /**
   * Fields to replace with `"[REDACTED]"`. A plain name (`'password'`) matches that
   * key at any depth; a dotted path (`'user.credentials.token'`, `'users.*.email'`)
   * matches from the root of the entry, where `*` matches any key or array index.
   * The caller's objects are never modified.
   */
  redact?: string[];
  filter?: (entry: LogEntry) => boolean;
  sampling?: {
    enabled: boolean;
    rate: number;
    /** Adjust the rate automatically to keep roughly `targetPerSecond` logs/sec. */
    adaptive?: boolean;
    /** Target throughput for adaptive sampling (default 1000 logs/sec). */
    targetPerSecond?: number;
  };
  rateLimit?: {
    enabled: boolean;
    maxPerSecond: number;
    maxBurst?: number;
  };
  metrics?: {
    enabled: boolean;
    /** Interval (ms) at which `onReport` receives a snapshot. Default 60000. */
    interval?: number;
    /**
     * Called every `interval` ms with a snapshot of the metrics collected since the
     * previous snapshot. Without it no timer is started.
     */
    onReport?: (snapshot: MetricsSnapshot) => void;
  };
}

export interface Transport {
  type: string;
  level?: LogLevel;
  format?: 'json' | 'pretty' | 'logfmt' | 'csv' | ((entry: LogEntry) => string);
  write(entry: LogEntry): void | Promise<void>;
  /** Writes out anything the transport has buffered, waiting for it to be delivered. */
  flush?(): void | Promise<void>;
  /** Synchronously writes out buffered data; used on process exit. */
  flushSync?(): void;
  close?(): void | Promise<void>;
}

export interface Formatter {
  format(entry: LogEntry): string | Buffer;
}

export interface Timer {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 1.x public type: Record<string, any> also accepts interface-typed objects
  done(obj?: Record<string, any>, msg?: string): void;
}
