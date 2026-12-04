# @oxog/hyperlog

Fast, zero-dependency Node.js logger with advanced features for production use.

## Features

- **Fast**: 1M+ JSON logs/second on a modern machine ([benchmark](#performance))
- **Zero Dependencies**: Everything implemented from scratch
- **Multiple Transports**: Console, file, HTTP, streams, syslog
- **Structured Logging**: First-class JSON support
- **File Rotation**: Size-based and date-based with compression; buffered lines are flushed on exit
- **Child Loggers**: Hierarchical logging with inherited context
- **Safe Serialization**: Circular references, BigInt, Error causes, throwing getters and very deep objects never break a log line
- **Redaction**: By key name or path, without modifying your objects
- **Injection-safe text output**: Newlines and terminal escape sequences in pretty/logfmt/syslog output are escaped
- **TypeScript Support**: Full type definitions included
- **Framework Integration**: Express & Fastify middleware included
- **CLI Tools**: Log analysis, conversion, and manipulation utilities
- **Syslog Support**: RFC3164 and RFC5424 message formats over UDP
- **Log Sampling**: Reduce log volume with configurable sampling
- **Rate Limiting**: Prevent log flooding with token bucket algorithm
- **Metrics & Analytics**: Built-in metrics aggregation and reporting
- **Adaptive Sampling**: Automatically adjust sampling based on throughput

## Installation

```bash
npm install @oxog/hyperlog
```

## Quick Start

```typescript
import hyperlog from '@oxog/hyperlog';

const logger = hyperlog.create({
  level: 'info',
  pretty: true
});

logger.info('Hello World');
logger.error({ err: new Error('Oops!') }, 'Something went wrong');
```

## API

### Creating a Logger

```typescript
const logger = hyperlog.create({
  level: 'info',           // minimum log level
  pretty: true,            // pretty print for development
  timestamp: true,         // include timestamps
  hostname: true,          // include hostname
  pid: true,              // include process ID
  transports: [],         // custom transports
  redact: ['password'],   // fields to redact (see Redaction)
  filter: (entry) => true // custom filter function
});
```

An invalid `level` (e.g. `'INFO'` or `'verbose'`) throws instead of silently dropping
every log.

### Log Levels

- `trace`
- `debug`
- `info`
- `warn`
- `error`
- `fatal`

### Basic Logging

```typescript
// Simple messages
logger.info('User logged in');

// With metadata
logger.info({ userId: 123 }, 'User logged in');

// Error logging
logger.error({ err: error }, 'Failed to process');
```

### Child Loggers

```typescript
const requestLogger = logger.child({ requestId: 'abc-123' });
requestLogger.info('Processing request');
// Output includes requestId in all logs
```

Child loggers share the parent's transports, `withContext()` context, sampling, rate
limit and metrics.

### Redaction

```typescript
const logger = hyperlog.create({
  redact: [
    'password',            // this key at any depth
    'user.credentials',    // a path from the root of the entry
    'users.*.email'        // `*` matches any key or array index
  ]
});
```

Redacted values become `"[REDACTED]"` in the output; the objects you pass in are never
modified. Names and path segments are compared case-insensitively (`'authorization'` also
redacts `Authorization`), Map and Set contents are redacted like objects and arrays, and
objects with a `toJSON()` method are redacted in the form `toJSON()` returns.

### Context Management

```typescript
logger.withContext({ userId: 123 }, () => {
  logger.info('User action');
  // All logs in this scope include userId
});
```

### Performance Timing

```typescript
const timer = logger.startTimer();
// ... do work ...
timer.done({ operation: 'database-query' }, 'Query completed');
// Logs include duration automatically
```

## Transports

### Console Transport

```typescript
new ConsoleTransport({
  level: 'debug',
  pretty: true,
  colors: true,
  timestamp: 'ISO8601'
})
```

### File Transport

```typescript
new FileTransport({
  filename: 'app.log',
  maxSize: '100MB',         // rotate before the file exceeds 100 MB
  maxFiles: 10,             // keep 10 rotated files (or an age: '14d')
  compress: true,           // gzip rotated files
  datePattern: 'YYYY-MM-DD',// one file per day: app-2024-01-31.log
  onError: (err) => {}      // write/rotation errors (default: console.error)
})
```

Lines are buffered (4 KB or 1 s by default) and written synchronously, so they stay
in order and are written even when the process ends with `process.exit()` or an
uncaught exception. Errors opening the file (e.g. `EACCES`) are thrown by the
constructor.

### Shutting down

```typescript
process.on('SIGTERM', async () => {
  await logger.close(); // flushes every transport (file buffers, pending HTTP batches)
  process.exit(0);
});
```

File transports also flush automatically on exit. HTTP batches are sent when the event
loop empties, but not after `process.exit()`, so close the logger first.
`close()` closes every transport even when one of them fails, then rejects with the first error.

### HTTP Transport

```typescript
new HTTPTransport({
  url: 'https://logs.example.com',
  batchSize: 100,
  flushInterval: 5000,
  retry: { attempts: 3, delay: 1000 }
})
```

### Stream Transport

```typescript
new StreamTransport({
  stream: process.stdout,
  format: 'json'
})
```

The batch is posted as `{"logs": [...]}` with `Content-Type: application/json` (custom
`headers` are added to it). Credentials in the URL (`https://user:pass@logs.example.com`)
are sent as a Basic `Authorization` header unless `headers` sets one; IPv6 hosts are
written in brackets (`http://[::1]:8080/`).

## Multiple Transports

```typescript
const logger = hyperlog.create({
  transports: [
    new ConsoleTransport({ level: 'debug' }),
    new FileTransport({ level: 'info', filename: 'app.log' }),
    new FileTransport({ level: 'error', filename: 'error.log' }),
    new HTTPTransport({ level: 'warn', url: 'https://logs.example.com' })
  ]
});
```

Errors thrown by your callbacks: a transport whose `write()` throws or rejects is reported with
`console.error` and still receives the next entries, and the other transports are not affected.
A `customProps` (Express/Fastify) or metrics `onReport` callback that throws is reported with
`console.error` (prefix `hyperlog:`) and the request is still logged / the timer keeps running.
A `filter` that throws throws from the logging call.

### Syslog Transport

```typescript
new SyslogTransport({
  host: 'localhost',
  port: 514,
  protocol: 'udp4',
  facility: SYSLOG_FACILITY.LOCAL0,
  tag: 'myapp',
  rfc3164: true
})
```

Only UDP is implemented (`protocol: 'tcp'` falls back to UDP with a warning).

## Framework Integration

### Express Middleware

```typescript
app.use(hyperlog.expressLogger({
  logger,
  excludePaths: ['/health'],
  includeBody: true,
  includeQuery: true,
  includeHeaders: ['user-agent'],
  customProps: (req, res) => ({
    userId: (req as { user?: { id: string } }).user?.id // set by your auth middleware
  })
}));
```

### Fastify Plugin

```typescript
fastify.register(hyperlog.fastifyLogger({
  logger,
  excludePaths: ['/metrics'],
  includeBody: true
}));
```

## CLI Tools

```bash
# Pretty print logs
hyperlog pretty app.log

# Tail logs with filtering (-f follows the file, Ctrl+C to stop)
hyperlog tail -f app.log --level error --grep "database"

# Analyze log patterns
hyperlog analyze app.log

# Convert JSON logs to csv, logfmt or json
hyperlog convert app.log --to csv

# Merge files, sorted by time
hyperlog merge a.log b.log --sort time

# Extract time range (all of January, UTC)
hyperlog extract app.log --from "2024-01-01" --to "2024-01-31"

# Performance analysis
hyperlog perf app.log --slow 1000

hyperlog --help
hyperlog --version
```

`extract` keeps entries with `--from <= time <= --to`. A date-only value (`YYYY-MM-DD`) is
midnight UTC, except that a date-only `--to` includes that whole day: `--to 2024-01-31`
keeps entries up to `2024-01-31T23:59:59.999Z`. Bounds with a time part (for example
`2024-01-31T12:00:00Z`) are used as given.

Control characters in log content are escaped before printing, so a crafted log line
cannot inject terminal escape sequences.

## Advanced Features

### Log Sampling

Reduce log volume in high-throughput scenarios:

```typescript
const logger = hyperlog.create({
  sampling: {
    enabled: true,
    rate: 0.1, // Sample 10% of logs
    adaptive: true, // Automatically adjust rate...
    targetPerSecond: 1000 // ...to stay near 1000 logs/sec
  }
});
```

### Rate Limiting

Prevent log flooding:

```typescript
const logger = hyperlog.create({
  rateLimit: {
    enabled: true,
    maxPerSecond: 1000,
    maxBurst: 2000
  }
});
```

### Metrics & Analytics

Built-in metrics collection:

```typescript
const logger = hyperlog.create({
  metrics: {
    enabled: true,
    interval: 10000, // Report every 10 seconds...
    onReport: (snapshot) => console.log(snapshot.counts.total) // ...to this callback
  }
});

// Or poll: a snapshot of what was collected since the previous snapshot
const metrics = logger.getMetrics();
if (metrics) {
  console.log(metrics.counts.total); // Logs since the previous snapshot
  console.log(metrics.throughput.current); // Current logs/sec
  console.log(metrics.topErrors); // Most common errors
}
```

## Performance

`npm run bench` (1,000,000 logs per case, Node.js 24, Linux desktop; numbers vary by
machine):

| Case | ops/sec |
| --- | --- |
| String message, JSON formatted | ~1,800,000 |
| Object + message, JSON formatted | ~1,300,000 |
| Child logger | ~1,150,000 |
| Object + message to `FileTransport` (to disk) | ~1,000,000 |
| 10% sampling | ~12,000,000 |
| Below the level (`debug` at `info`) | ~95,000,000 |

Retained memory stays flat: the file transport writes its buffer every 4 KB.

## Production Best Practices

1. **Use sampling in high-throughput services**: Enable adaptive sampling to automatically adjust based on load
2. **Configure rate limiting**: Prevent runaway logging from impacting performance
3. **Use appropriate transports**: Console for development, file/HTTP for production
4. **Enable metrics**: Monitor logging performance and errors
5. **Set up log rotation**: Prevent disk space issues with automatic rotation and compression

## License

MIT © Ersin Koç