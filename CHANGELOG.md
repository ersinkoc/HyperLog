# Changelog

All notable changes to @oxog/hyperlog will be documented in this file.

## [Unreleased]

### Fixed

- Express middleware: a `customProps` callback that threw escaped from the response's `finish`
  event as an uncaught exception, which stops the process, and the request was never logged.
  Fastify plugin: the `onResponse` hook rejected and the request was never logged. The error is
  now logged with `console.error` and the request is logged without the custom properties.
- `AsyncWriteQueue`: an `onError` callback that threw became an unhandled promise rejection
  (stops the process on Node 15 and later). It is now logged with `console.error`.
- `logger.close()`: a transport whose `close()` threw synchronously stopped the transports after
  it from being closed (file buffers not flushed), and a rejecting `close()` made `logger.close()`
  reject before the other transports had finished. Every transport is now closed, then
  `close()` rejects with the first error.

## [1.3.4] - 2026-12-04

### Fixed

- `metrics.onReport` errors were caught only when the callback threw synchronously; an async
  callback (for example one that sends the snapshot to a server) that rejected escaped as an
  unhandled promise rejection, which stops the process on Node 15 and later. The rejection is
  now logged like a thrown error.

## [1.3.3] - 2026-12-04

### Changed

- `hyperlog extract --to 2024-01-31` (a date without a time part) now includes the whole of
  Jan 31 (UTC). The date was used as midnight, so every entry from that day was left out.
  A date-only `--from` still starts at midnight UTC, and bounds with a time part are
  unchanged.

### Fixed

- `CSVFormatter`, `PrettyFormatter`, `ConsoleTransport` and `SyslogTransport`: an option passed
  as `undefined` (forwarded unset) replaced its default. `new CSVFormatter({ fields: undefined })`
  threw on the first entry and `includeHeader: undefined` dropped the header; `timestamp` /
  `colors: undefined` removed the timestamp and colors from pretty output; `SyslogTransport` with
  `port` / `host` / `tag` / `rfc3164: undefined` sent to an undefined port, tagged messages
  `undefined` and switched to RFC 5424. `undefined` options now keep their defaults.
- A non-Error `err` value, such as a thrown string (`logger.error({ err: 'connection refused' })`),
  made `LogfmtFormatter` and `SyslogTransport` with `rfc3164: false` throw, so the entry was
  lost and `hyperlog convert --to logfmt` stopped with an error. RFC 3164 syslog messages
  showed `Error: Unknown error`, the CSV `err` column `Error` and `hyperlog analyze`
  `undefined: undefined` instead of the value. The value is now written as the error
  message everywhere.
- `HTTPTransport`: `retry: { attempts: 0 }` (or `NaN`) never sent a batch; every log was
  dropped with `Failed to send logs after retries: undefined`. A batch is now always sent at
  least once.

## [1.3.2] - 2026-12-03

### Fixed

- `StreamTransport`: `close()` left the `'error'` listener the constructor adds on
  `process.stdout` / `process.stderr` (which are never ended), so every closed transport
  on stdout kept a listener and the eleventh triggered `MaxListenersExceededWarning`.
  `close()` now removes it.

## [1.3.1] - 2026-12-02

### Fixed

- `fastify.register(hyperlog.fastifyLogger(...))`, the README's Fastify example, did not compile against Fastify 5's types (TS2769): HyperLog's `FastifyReply.getHeader()` returned `string | undefined`, while Fastify's returns `string | number | string[] | undefined`. The type now matches Fastify's. Code in a `customProps` callback that reads `reply.getHeader()` may need to narrow the value, since header values can be numbers or arrays at runtime. The README example is now type-checked against the real Fastify types.

### Documentation

- README, Express middleware: the `customProps` example read `req.user?.id`, which does not
  compile in TypeScript (the middleware's `Request` type has no `user`). The example now
  reads it through a cast.

### Internal

- Every TypeScript example of the README runs as a test (`tests/readme/`), with a drift
  guard that fails when a README example changes without the test.

## [1.3.0] - 2026-12-02

### Fixed

- Redaction: objects with a `toJSON()` method (class instances, ORM records, ...) were
  passed through unredacted, so the fields their `toJSON()` returns were written as-is.
  The value `toJSON()` returns is now redacted; a `toJSON()` that throws is written as
  `"[toJSON threw: ...]"`, as the serializer already did.
- Redaction compared field names and path segments case-sensitively, so
  `redact: ['authorization']` did not redact an `Authorization` header. Matching now
  ignores case (documented in the README).
- `HTTPTransport`: an IPv6 URL such as `http://[::1]:8080/` failed with
  `getaddrinfo ENOTFOUND [::1]`, and credentials in the URL (`https://user:pass@host/`)
  were dropped. The brackets are removed for the connection, and URL credentials are sent
  as a Basic `Authorization` header unless `headers` sets one.

## [1.2.1] - 2026-12-02

### Fixed

- Redaction: keys inside `Map` values and `Set` elements were not redacted, so
  `logger.info({ headers: new Map([['authorization', token]]) })` with
  `redact: ['authorization']` wrote the token. Maps and Sets are now redacted like objects
  and arrays (and still serialize as before).
- Redaction: an object logged under two keys was redacted only as seen at the first key,
  so with `redact: ['a.secret']`, `logger.info({ b: obj, a: obj })` wrote `a.secret`. Each
  occurrence is now redacted for its own path.
- `RateLimiter` (and `rateLimit` in the logger) let far more than `maxPerSecond` through
  whenever a token takes less than 1 ms to refill or its refill time is not a whole number
  of milliseconds: 1500/s allowed about 6500 logs a second and 2500/s did not limit at
  all. Tokens now refill continuously at exactly `maxPerSecond`.

## [1.2.0] - 2026-12-02

### Changed

- The package is now `"type": "module"` and is built with tsup into one bundled file per
  format: `dist/index.js` (ESM) with `dist/index.d.ts`, and `dist/index.cjs` (CommonJS)
  with `dist/index.d.cts`. `require('@oxog/hyperlog')` returns the same exports (including
  `.default`) as before, and ESM named imports are unchanged. `main` is now
  `./dist/index.cjs`, `module` `./dist/index.js`, `types` `./dist/index.d.cts`.
- ESM default import: `import hyperlog from '@oxog/hyperlog'` now gives the documented
  default object (`create`, `Logger`, the transports, formatters, `SYSLOG_FACILITY`,
  `expressLogger`, `fastifyLogger`), as the type declarations always said. Before, Node
  handed ESM code the whole CommonJS exports object, so untyped code could also reach the
  utility classes (`RingBuffer`, `Sampler`, `SafeStringify`, ...) and level helpers through
  the default import; import those by name instead.
- The per-module files under `dist/` (`dist/core/*.js`, `dist/utils/*.js`, ...) are no
  longer shipped; the `exports` map never allowed importing them.
- The `hyperlog` bin is still `dist/cli/index.js`, now an ES module.
- `"sideEffects": false` is declared, so bundlers can drop unused exports.
- Types: parameters that were `any` and accept any value are now `unknown`
  (`Logger#trace`…`fatal` first argument, `SafeStringify#stringify`/`normalize`,
  `ErrorSerializer#serialize`, `FastJSON#stringify`); callers are unaffected. Return types
  and the user-data types (`LogEntry`, `context`, middleware request/response types) keep `any`.

### Internal

- Tooling: adopted oxog-standard. Tests run on vitest 4 instead of jest (coverage thresholds
  unchanged); lint is ESLint 10 with typescript-eslint recommended-type-checked; TypeScript
  5.9 with the shared strict base config; managed CI and Trusted Publishing release
  workflows; packed-archive checks with publint and Are The Types Wrong.
- The CommonJS examples and the benchmark were renamed to `.cjs` and load `dist/index.cjs`.

## [1.1.0] - 2026-11-30

First release since 1.0.0. Every fix below has a regression test (`tests/hardening.test.ts`,
`tests/file-transport.test.ts`, `tests/cli.test.ts`, `tests/package/`).

### Fixed

- **File transport lost logs.** Buffered lines were only written once 4 KB accumulated, so
  short-lived processes, `process.exit()` and uncaught exceptions lost them; `close()`
  never resolved (and wrote only part of the data) once more than one chunk was queued;
  its flush timer kept the process alive. Lines are now written with synchronous
  `fs.writeSync` (buffered, every 4 KB / 1 s by default) and flushed on process exit.
- **File rotation** – `maxFiles` cleanup deleted *any* file starting with the log name
  (`application.log`, `app-audit.log`, ...); `datePattern` never switched to the next
  day's file; a line could be split across files; filenames without an extension broke
  date-based names. Rotation now happens between lines, cleanup only touches files the
  transport created, and day/hour changes open the new file (compressing the old one with
  `compress: true`).
- **Errors are surfaced**: the file transport throws when the log file cannot be opened
  (e.g. `EACCES`) instead of printing and dropping every line, and reports later write /
  rotation / compression errors to the new `onError` option (default: `console.error`).
  `FileRotator.rotate()` now rejects on errors instead of only printing them.
- **Serialization** – shared (non-circular) references were replaced by `"[Circular]"`; a
  throwing getter or `toJSON`, or a very deep object, turned the whole line into the
  non-JSON text `[Stringify Error: ...]`; nested `err` values lost `cause` and custom
  properties; an Error whose `cause` chain was circular made `logger.error()` throw a
  `RangeError`; the pretty formatter threw on BigInt/circular fields (line lost).
- **Redaction** mutated the caller's nested objects (a logged `{ user: { password } }` had
  its password replaced in the application's own object) and threw `RangeError` on
  circular objects.
- **Express middleware** with `includeBody: true` replaced nested sensitive fields in
  `req.body` itself, so route handlers received `"[REDACTED]"` instead of the real value.
- **Fastify plugin** was encapsulated by Fastify, so routes registered on the application
  were never logged; it now behaves like a `fastify-plugin`-wrapped plugin.
- **Log injection** – newlines and ANSI escape sequences in messages/fields were written
  raw by the pretty formatter, logfmt formatter, syslog transport and the CLI, allowing
  forged log lines and terminal control sequences. They are now escaped (`\n`, `\u001b`).
- **Levels** – an invalid level (`'INFO'`, `'verbose'`) silently dropped every log and
  `setLevel('toString')` was accepted; a user field named `level` (e.g. `{ level: 7 }`)
  made the entry disappear. Invalid levels now throw and core fields cannot be overwritten.
- `timestamp: false` was ignored.
- **Child loggers** did not see the parent's `withContext()` context, got their own rate
  limiter and sampler (per-request children bypassed `rateLimit`), and each started its
  own metrics timer.
- **Metrics**: the metrics timer called `getSnapshot()` and discarded the result, which
  reset the counters every `interval`; throughput tracking was quadratic (≈18k logs/s with
  metrics enabled); durations and error messages grew without bound.
- `Sampler` kept 100% of logs for any rate above 0.5; `sampling.adaptive` was ignored.
- HTTP transport: its timer kept the process alive; custom `headers` dropped
  `Content-Type: application/json`; a circular reference in an entry failed the whole
  batch; `close()` did not wait for requests in flight.
- Syslog transport: its UDP socket kept the process alive; `facility: 0` (KERN) was
  replaced by LOCAL0; RFC 5424 structured-data names were not sanitized.
- `StreamTransport.close()` ended `process.stdout`, breaking later output (EPIPE).
- `FastJSON` produced invalid JSON for strings containing newlines or control characters
  and for keys containing quotes, and overflowed the stack on circular objects.
- `RingBuffer` had test-specific special cases (a full buffer of `A` bytes read back empty).
- `AsyncWriteQueue.process()` handled only one item per call and `drain()` could hang.
- CLI: `hyperlog tail -f app.log` (README form) treated `-f` as the filename and `-f` was
  not implemented; `--version` did not exist; `convert --to` other than csv printed nothing.
- TypeScript: the published declarations imported `../types/express` / `../types/fastify`,
  which were not shipped; `logger.getMetrics()` was typed as possibly undefined;
  `hyperlog.expressLogger` / `hyperlog.fastifyLogger` (README) did not exist on the
  default export.

### Added

- Redaction by path: `redact: ['user.password', 'users.*.email']`.
- `logger.flush()`, `logger.flushSync()`, `logger.isLevelEnabled()`, `logger.getLevel()`.
- `metrics.onReport` callback (the `interval` timer only runs when it is set).
- `sampling.targetPerSecond` for adaptive sampling.
- FileTransport `onError` option; a `format` function may return `null` to skip an entry.
- `JSONFormatter` / `SafeStringify` options `maxDepth` (default 100) and `maxStringLength`.
- CLI: `tail -f` follows the file, `--version`, `convert --to logfmt|json`.
- `escapeControlChars` export; option interfaces are exported.

### Changed

- FileTransport writes synchronously (buffered) instead of through a write stream; default
  `flushInterval` is 1000 ms (`0` disables the timer). `maxFiles` counts rotated files
  (the active file is not counted).
- `getMetrics()` returns `MetricsSnapshot | null`; each call (and each `onReport`) resets
  the counters, as before.
- `LogEntry.time` is optional (absent with `timestamp: false`).
- Pretty CLI output is colored only on a TTY (and not with `NO_COLOR`).
- `engines.node` is `>=18` (1.0.0 declared `>=14` but required `stream/promises`).
- Package: `exports` map (with `./package.json`), no source maps, repository URLs fixed;
  the default export now also carries the transports, formatters and middleware.
- README performance numbers come from `npm run bench` (the previous figures could not be
  reproduced: the old benchmark measured ~0.5–0.7M ops/s and retained ~1 GB).

### Deprecated

- `SyslogTransport` `protocol: 'tcp'` is not implemented; it falls back to UDP with a
  warning (as in 1.0.0) and is now documented as such.

## [1.0.0] - 2025-07-18

### Features

- **Core Logger**: High-performance logger with zero dependencies
- **Log Levels**: Support for trace, debug, info, warn, error, and fatal levels
- **Multiple Transports**: 
  - Console transport with pretty printing
  - File transport with rotation and compression
  - Stream transport for custom outputs
  - HTTP transport with batching and retries
  - Syslog transport (RFC3164/RFC5424 compliant)
- **Child Loggers**: Hierarchical logging with context inheritance
- **Context Management**: AsyncLocalStorage-based context propagation
- **Performance Timing**: Built-in timer utility for measuring operations
- **Error Serialization**: Comprehensive error object handling
- **Sensitive Data Redaction**: Automatic redaction of configured fields
- **Multiple Formatters**:
  - JSON formatter with circular reference handling
  - Pretty formatter with colors
  - Logfmt formatter
  - CSV formatter with custom fields
- **File Rotation**: Size-based and time-based rotation with compression
- **Framework Integration**:
  - Express.js middleware
  - Fastify plugin
- **CLI Tools**: 
  - Pretty print JSON logs
  - Tail logs with filtering
  - Analyze log patterns
  - Convert between formats
  - Extract by time range
  - Performance analysis
- **Advanced Features**:
  - Log sampling (fixed and adaptive)
  - Rate limiting (token bucket and sliding window)
  - Metrics aggregation and reporting
  - Prometheus metrics export
- **Performance Optimizations**:
  - Ring buffer for zero-allocation logging
  - Object pooling for log entries
  - Fast JSON stringifier
  - Async write queue with backpressure

### Performance
- 1M+ logs/second for simple strings
- 700K+ logs/second for objects
- Memory usage < 6MB for 1M logs
- 10M+ logs/second with 10% sampling

### Development
- Full TypeScript support
- 100% type coverage
- Comprehensive test suite
- Performance benchmarks
- Zero runtime dependencies