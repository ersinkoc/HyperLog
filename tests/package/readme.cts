// README examples must type-check for CommonJS TypeScript consumers (NodeNext).
import hyperlog = require('@oxog/hyperlog');
const {
  ConsoleTransport,
  FileTransport,
  HTTPTransport,
  StreamTransport,
  SyslogTransport,
  SYSLOG_FACILITY,
} = hyperlog;
type LogEntry = hyperlog.LogEntry;

const logger = hyperlog.create({
  level: 'info',
  pretty: true,
  timestamp: true,
  hostname: true,
  pid: true,
  transports: [],
  redact: ['password', 'user.token', 'users.*.email'],
  filter: (entry: LogEntry) => entry.level !== 'trace',
  sampling: { enabled: true, rate: 0.1, adaptive: true },
  rateLimit: { enabled: true, maxPerSecond: 1000, maxBurst: 2000 },
  metrics: {
    enabled: true,
    interval: 10000,
    onReport: (snapshot) => console.log(snapshot.counts.total),
  },
});

logger.info('Hello World');
logger.error({ err: new Error('Oops!') }, 'Something went wrong');
const requestLogger = logger.child({ requestId: 'abc-123' });
requestLogger.info('Processing request');
logger.withContext({ userId: 123 }, () => logger.info('User action'));
const timer = logger.startTimer();
timer.done({ operation: 'database-query' }, 'Query completed');
const metrics = logger.getMetrics();
if (metrics) console.log(metrics.counts.total, metrics.throughput.current, metrics.topErrors);

new ConsoleTransport({ level: 'debug', pretty: true, colors: true, timestamp: 'ISO8601' });
new FileTransport({
  filename: 'app.log',
  maxSize: '100MB',
  maxFiles: 10,
  compress: true,
  datePattern: 'YYYY-MM-DD',
  onError: (err) => console.error(err),
});
new HTTPTransport({
  url: 'https://logs.example.com',
  batchSize: 100,
  flushInterval: 5000,
  retry: { attempts: 3, delay: 1000 },
});
new StreamTransport({ stream: process.stdout, format: 'json' });
new SyslogTransport({
  host: 'localhost',
  port: 514,
  protocol: 'udp4',
  facility: SYSLOG_FACILITY.LOCAL0,
  tag: 'myapp',
  rfc3164: true,
});

const express = hyperlog.expressLogger({
  logger,
  excludePaths: ['/health'],
  includeBody: true,
  includeQuery: true,
  includeHeaders: ['user-agent'],
  customProps: (req) => ({ userId: (req as { user?: { id: string } }).user?.id }),
});
const fastify = hyperlog.fastifyLogger({ logger, excludePaths: ['/metrics'], includeBody: true });
void express;
void fastify;
void logger.close();
