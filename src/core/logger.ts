import { AsyncLocalStorage } from 'async_hooks';
import { hostname } from 'os';
import type { LogLevel, LogEntry, LoggerOptions, Transport, Timer } from './types';
import { shouldLog, assertValidLevel } from './levels';
import { Redactor } from './redactor';
import { ConsoleTransport } from '../transports/console';
import { ErrorSerializer } from '../utils/error-serializer';
import { Sampler, AdaptiveSampler } from '../utils/sampler';
import { RateLimiter } from '../utils/rate-limiter';
import { MetricsAggregator, type MetricsSnapshot } from '../utils/metrics-aggregator';

/**
 * State shared by a logger and all of its child loggers: one transport list, one
 * async context, one sampler / rate limiter / metrics aggregator.
 */
interface SharedState {
  transports: Transport[];
  contextStorage: AsyncLocalStorage<Record<string, unknown>>;
  sampler?: Sampler;
  rateLimiter?: RateLimiter;
  metricsAggregator?: MetricsAggregator;
  metricsInterval?: NodeJS.Timeout;
  redactor?: Redactor;
}

type ResolvedOptions = Required<Omit<LoggerOptions, 'transports'>>;

function copyFields(target: Record<string, unknown>, source: Record<string, unknown>): void {
  let keys: string[];
  try {
    keys = Object.keys(source);
  } catch {
    return;
  }
  for (const key of keys) {
    let value: unknown;
    try {
      value = source[key];
    } catch (err) {
      value = '[Getter threw: ' + (err instanceof Error ? err.message : String(err)) + ']';
    }
    if (key === '__proto__') {
      // Plain assignment would replace the entry's prototype and drop the field.
      Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      });
    } else {
      target[key] = value;
    }
  }
}

const errorSerializer = new ErrorSerializer();

// Handed from child() to the constructor (synchronously) so that the public
// constructor signature stays `new Logger(options)`.
let sharedForChild: SharedState | undefined;

/**
 * High-performance logger with support for child loggers, context propagation,
 * and multiple transports.
 *
 * @example
 * ```typescript
 * const logger = new Logger({ level: 'info', pretty: true });
 * logger.info({ userId: 123 }, 'User logged in');
 * ```
 */
export class Logger {
  private options: ResolvedOptions;
  private shared: SharedState;
  private _hostname: string;
  private _pid: number;

  /**
   * @param options - Logger configuration. Throws if `level` (or a transport's
   *   `level`) is not one of trace, debug, info, warn, error, fatal.
   */
  constructor(options: LoggerOptions = {}) {
    const inherited = sharedForChild;
    sharedForChild = undefined;
    const level = options.level ?? 'info';
    assertValidLevel(level);
    const pretty = options.pretty ?? process.env.NODE_ENV === 'development';

    this.options = {
      level,
      name: options.name || '',
      pretty,
      timestamp: options.timestamp ?? true,
      hostname: options.hostname ?? false,
      pid: options.pid ?? false,
      context: options.context || {},
      redact: options.redact || [],
      filter: options.filter || (() => true),
      sampling: options.sampling || { enabled: false, rate: 1, adaptive: false },
      rateLimit: options.rateLimit || { enabled: false, maxPerSecond: 10000 },
      metrics: options.metrics || { enabled: false, interval: 60000 },
    };
    this._hostname = hostname();
    this._pid = process.pid;

    if (inherited) {
      this.shared = inherited;
      return;
    }

    const transports = options.transports || [new ConsoleTransport({ pretty })];
    transports.forEach((t) => this.validateTransport(t));

    this.shared = {
      transports,
      contextStorage: new AsyncLocalStorage(),
    };

    if (this.options.redact.length > 0) {
      this.shared.redactor = new Redactor(this.options.redact);
    }

    const sampling = this.options.sampling;
    if (sampling.enabled) {
      this.shared.sampler = sampling.adaptive
        ? new AdaptiveSampler({ rate: sampling.rate, targetRate: sampling.targetPerSecond })
        : new Sampler({ rate: sampling.rate });
    }

    if (this.options.rateLimit.enabled) {
      this.shared.rateLimiter = new RateLimiter({
        maxPerSecond: this.options.rateLimit.maxPerSecond,
        maxBurst: this.options.rateLimit.maxBurst,
      });
    }

    const metrics = this.options.metrics;
    if (metrics.enabled) {
      const aggregator = new MetricsAggregator();
      this.shared.metricsAggregator = aggregator;
      const onReport = metrics.onReport;
      if (onReport) {
        const reportError = (err: unknown): void => {
          console.error('hyperlog: metrics onReport callback threw:', err);
        };
        this.shared.metricsInterval = setInterval(() => {
          try {
            const result: unknown = onReport(aggregator.getSnapshot());
            // An async callback's rejection is reported like a synchronous throw
            if (result && typeof (result as PromiseLike<unknown>).then === 'function') {
              (result as PromiseLike<unknown>).then(undefined, reportError);
            }
          } catch (err) {
            reportError(err);
          }
        }, metrics.interval ?? 60000);
        this.shared.metricsInterval.unref();
      }
    }
  }

  trace(obj: unknown, msg?: string): void {
    this.log('trace', obj, msg);
  }

  debug(obj: unknown, msg?: string): void {
    this.log('debug', obj, msg);
  }

  info(obj: unknown, msg?: string): void {
    this.log('info', obj, msg);
  }

  warn(obj: unknown, msg?: string): void {
    this.log('warn', obj, msg);
  }

  error(obj: unknown, msg?: string): void {
    this.log('error', obj, msg);
  }

  fatal(obj: unknown, msg?: string): void {
    this.log('fatal', obj, msg);
  }

  /** Returns true when a message at `level` would pass this logger's level filter. */
  isLevelEnabled(level: LogLevel): boolean {
    return shouldLog(level, this.options.level);
  }

  private log(level: LogLevel, obj: unknown, msg?: string): void {
    if (!shouldLog(level, this.options.level)) {
      return;
    }

    const shared = this.shared;

    // Check sampling
    if (shared.sampler && !shared.sampler.shouldSample()) {
      shared.metricsAggregator?.recordDropped();
      return;
    }

    // Check rate limiting
    if (shared.rateLimiter && !shared.rateLimiter.tryAcquire()) {
      shared.metricsAggregator?.recordDropped();
      return;
    }

    const entry = this.createLogEntry(level, obj, msg);

    if (!this.options.filter(entry)) {
      return;
    }

    shared.metricsAggregator?.recordLog(entry);

    this.write(entry);
  }

  private createLogEntry(level: LogLevel, obj: unknown, msg?: string): LogEntry {
    let entry: LogEntry = { level };
    const time = this.options.timestamp ? Date.now() : undefined;
    if (time !== undefined) {
      entry.time = time;
    }

    if (this.options.hostname) {
      entry.hostname = this._hostname;
    }

    if (this.options.pid) {
      entry.pid = this._pid;
    }

    if (this.options.name) {
      entry.name = this.options.name;
    }

    const context = this.shared.contextStorage.getStore();
    if (context) {
      copyFields(entry, context);
    }

    copyFields(entry, this.options.context);

    if (typeof obj === 'string' && msg === undefined) {
      entry.msg = obj;
    } else if (obj instanceof Error) {
      entry.err = obj;
      if (msg !== undefined) entry.msg = msg;
    } else if (typeof obj === 'object' && obj !== null) {
      copyFields(entry, obj as Record<string, unknown>);
      if (msg !== undefined) entry.msg = msg;
    } else {
      entry.msg = msg !== undefined ? msg : String(obj);
    }

    // Core fields cannot be overwritten by user data: a user field named `level`
    // would otherwise make transports drop the entry.
    entry.level = level;
    if (time !== undefined) {
      entry.time = time;
    }

    if (entry.err instanceof Error) {
      entry.err = errorSerializer.serialize(entry.err) as Error;
    }

    if (this.shared.redactor) {
      entry = this.shared.redactor.redact(entry);
    }

    return entry;
  }

  private write(entry: LogEntry): void {
    for (const transport of this.shared.transports) {
      if (shouldLog(entry.level, transport.level || this.options.level)) {
        try {
          const result = transport.write(entry);
          if (result instanceof Promise) {
            result.catch((err) => {
              console.error('Transport write error:', err);
            });
          }
        } catch (err) {
          console.error('Transport write error:', err);
        }
      }
    }
  }

  private validateTransport(transport: Transport): void {
    if (transport.level !== undefined) {
      assertValidLevel(transport.level, `level for ${transport.type || 'transport'}`);
    }
  }

  /**
   * Creates a child logger whose entries include `context`. The child shares the
   * parent's transports, async context (`withContext`), sampler, rate limiter and
   * metrics; its level starts at the parent's level and can be changed independently.
   */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public 1.x signature: Record<string, any> also accepts interface-typed objects
  child(context: Record<string, any>): Logger {
    const childOptions: LoggerOptions = {
      ...this.options,
      context: { ...this.options.context, ...context },
    };
    sharedForChild = this.shared;
    try {
      return new Logger(childOptions);
    } finally {
      sharedForChild = undefined;
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- public 1.x signature: Record<string, any> also accepts interface-typed objects
  withContext<T>(context: Record<string, any>, fn: () => T): T {
    return this.shared.contextStorage.run(context, fn);
  }

  startTimer(): Timer {
    const start = Date.now();
    return {
      done: (obj?: Record<string, unknown>, msg?: string) => {
        const duration = Date.now() - start;
        const data = { ...obj, duration };
        this.info(data, msg);
      },
    };
  }

  setLevel(level: LogLevel): void {
    assertValidLevel(level);
    this.options.level = level;
  }

  getLevel(): LogLevel {
    return this.options.level;
  }

  addTransport(transport: Transport): void {
    this.validateTransport(transport);
    this.shared.transports.push(transport);
  }

  removeTransport(transport: Transport): void {
    const index = this.shared.transports.indexOf(transport);
    if (index !== -1) {
      this.shared.transports.splice(index, 1);
    }
  }

  /** Waits until every transport has written out what it has buffered. */
  async flush(): Promise<void> {
    // eslint-disable-next-line @typescript-eslint/await-thenable -- transports may flush synchronously; Promise.all takes plain values too
    await Promise.all(this.shared.transports.map((t) => (t.flush ? t.flush() : undefined)));
  }

  /**
   * Synchronously writes out buffered data of transports that support it (the file
   * transport). Useful in signal handlers right before `process.exit()`.
   */
  flushSync(): void {
    for (const transport of this.shared.transports) {
      if (transport.flushSync) {
        try {
          transport.flushSync();
        } catch (err) {
          console.error('Transport flush error:', err);
        }
      }
    }
  }

  /**
   * Flushes and closes every transport (shared with child loggers) and stops the
   * metrics timer.
   */
  async close(): Promise<void> {
    if (this.shared.metricsInterval) {
      clearInterval(this.shared.metricsInterval);
      this.shared.metricsInterval = undefined;
    }

    // Every transport is closed even when one fails (synchronously or not);
    // then close() rejects with the first failure.
    const results = await Promise.allSettled(
      this.shared.transports.map(async (transport) => {
        if (transport.close) await transport.close();
      })
    );
    const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
  }

  /**
   * Returns the metrics collected since the previous snapshot (each call resets the
   * counters), or `null` when metrics are not enabled.
   */
  getMetrics(): MetricsSnapshot | null {
    if (this.shared.metricsAggregator) {
      return this.shared.metricsAggregator.getSnapshot();
    }
    return null;
  }
}
