import { Logger } from './core/logger';
import type { LoggerOptions } from './core/types';
import { ConsoleTransport } from './transports/console';
import { FileTransport } from './transports/file';
import { StreamTransport } from './transports/stream';
import { HTTPTransport } from './transports/http';
import { SyslogTransport, SYSLOG_FACILITY } from './transports/syslog';
import { JSONFormatter } from './formatters/json';
import { PrettyFormatter } from './formatters/pretty';
import { LogfmtFormatter } from './formatters/logfmt';
import { CSVFormatter } from './formatters/csv';
import { expressLogger, fastifyLogger } from './middleware';

// Core exports
export { Logger } from './core/logger';
export * from './core/types';
export * from './core/levels';

// Transport exports
export { ConsoleTransport, type ConsoleTransportOptions } from './transports/console';
export { FileTransport, type FileTransportOptions } from './transports/file';
export { StreamTransport, type StreamTransportOptions } from './transports/stream';
export { HTTPTransport, type HTTPTransportOptions } from './transports/http';
export { SyslogTransport, type SyslogTransportOptions, SYSLOG_FACILITY } from './transports/syslog';

// Formatter exports
export { JSONFormatter, type JSONFormatterOptions } from './formatters/json';
export { PrettyFormatter, type PrettyFormatterOptions } from './formatters/pretty';
export { LogfmtFormatter } from './formatters/logfmt';
export { CSVFormatter, type CSVFormatterOptions } from './formatters/csv';

// Utility exports
export { SafeStringify, type SafeStringifyOptions } from './utils/safe-stringify';
export { ErrorSerializer } from './utils/error-serializer';
export { escapeControlChars } from './utils/sanitize';
export { RingBuffer } from './utils/ring-buffer';
export { ObjectPool, PoolableLogEntry } from './utils/object-pool';
export { FastJSON } from './utils/fast-json';
export { AsyncWriteQueue } from './utils/async-write-queue';
export { Sampler, AdaptiveSampler } from './utils/sampler';
export { RateLimiter, SlidingWindowRateLimiter } from './utils/rate-limiter';
export { MetricsAggregator, type MetricsSnapshot } from './utils/metrics-aggregator';

// Rotation exports
export { FileRotator, type FileRotatorOptions } from './rotation/file-rotator';

// Middleware exports
export {
  expressLogger,
  fastifyLogger,
  type ExpressLoggerOptions,
  type FastifyLoggerOptions,
} from './middleware';

/**
 * Creates a new HyperLog logger instance with the specified options.
 *
 * @param options - Logger configuration options
 * @returns A new Logger instance
 *
 * @example
 * ```typescript
 * const logger = hyperlog.create({
 *   level: 'info',
 *   pretty: true,
 *   transports: [
 *     new ConsoleTransport(),
 *     new FileTransport({ filename: 'app.log' })
 *   ]
 * });
 * ```
 */
export function create(options?: LoggerOptions): Logger {
  return new Logger(options);
}

// Default export: everything the README uses as `hyperlog.<name>`.
const hyperlog = {
  create,
  Logger,
  ConsoleTransport,
  FileTransport,
  StreamTransport,
  HTTPTransport,
  SyslogTransport,
  SYSLOG_FACILITY,
  JSONFormatter,
  PrettyFormatter,
  LogfmtFormatter,
  CSVFormatter,
  expressLogger,
  fastifyLogger,
};

export default hyperlog;
