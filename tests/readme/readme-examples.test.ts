/**
 * README examples, verbatim. Every ```typescript block of README.md is
 * reproduced below between `README` markers (imports omitted: they are hoisted
 * to the top of this file and point at the package source) and run. Names the
 * examples take for granted (`logger`, `error`, `app`, `fastify`) are declared
 * just before each block; `logger` writes JSON lines to an in-memory stream.
 * Console output is captured, file transports write into a temporary
 * directory, and nothing is logged to the HTTP or syslog transports (no
 * network). The drift guard at the bottom fails when the README changes
 * without this file.
 */
/* eslint-disable @typescript-eslint/no-unused-vars -- README examples name callback parameters they do not use */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Writable } from 'node:stream';
import Fastify from 'fastify';
import hyperlog, {
  ConsoleTransport,
  FileTransport,
  HTTPTransport,
  StreamTransport,
  SyslogTransport,
  SYSLOG_FACILITY,
} from '../../src/index';
import type { Request, Response } from '../../src/types/express';

const root = process.cwd();

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  process.chdir(root);
});

/** A stream collecting the JSON lines written to it. */
function jsonSink() {
  const lines: Record<string, any>[] = [];
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(JSON.parse(String(chunk)));
      callback();
    },
  });
  return { stream, lines };
}

/** A logger like the one the examples use, writing JSON to `lines`. */
function testLogger(options: Parameters<typeof hyperlog.create>[0] = {}) {
  const { stream, lines } = jsonSink();
  const logger = hyperlog.create({
    ...options,
    transports: [new StreamTransport({ stream, format: 'json' })],
  });
  return { logger, lines };
}

/** Text written to process.stdout (where ConsoleTransport writes). */
function captureStdout(): string[] {
  const output: string[] = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
    output.push(String(chunk));
    return true;
  });
  return output;
}

/** Run `fn` with a temporary directory as the working directory. */
async function inTempDir(fn: (dir: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'hyperlog-readme-'));
  process.chdir(dir);
  try {
    await fn(dir);
  } finally {
    process.chdir(root);
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('README examples', () => {
  it('Quick Start', async () => {
    const output = captureStdout();
    // README:begin
    const logger = hyperlog.create({
      level: 'info',
      pretty: true
    });

    logger.info('Hello World');
    logger.error({ err: new Error('Oops!') }, 'Something went wrong');
    // README:end
    const text = output.join('');
    expect(text).toMatch(/INFO.*Hello World/);
    expect(text).toMatch(/ERROR.*Something went wrong/);
    expect(text).toContain('Error: Oops!');
    await logger.close();
  });

  it('Creating a Logger', async () => {
    const output = captureStdout();
    // README:begin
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
    // README:end
    const { stream, lines } = jsonSink();
    logger.addTransport(new StreamTransport({ stream, format: 'json' }));
    logger.debug('below the level');
    logger.info({ password: 'hunter2' }, 'Signed in');
    expect(lines).toEqual([
      expect.objectContaining({
        level: 'info',
        msg: 'Signed in',
        password: '[REDACTED]',
        time: expect.anything(),
        hostname: expect.any(String),
        pid: process.pid,
      }),
    ]);
    expect(output).toEqual([]); // `transports: []`: no console transport
    expect(() => hyperlog.create({ level: 'INFO' as never })).toThrow();
    await logger.close();
  });

  it('Basic Logging', () => {
    const { logger, lines } = testLogger();
    const error = new Error('disk full');
    // README:begin
    // Simple messages
    logger.info('User logged in');

    // With metadata
    logger.info({ userId: 123 }, 'User logged in');

    // Error logging
    logger.error({ err: error }, 'Failed to process');
    // README:end
    expect(lines).toEqual([
      expect.objectContaining({ level: 'info', msg: 'User logged in' }),
      expect.objectContaining({ level: 'info', msg: 'User logged in', userId: 123 }),
      expect.objectContaining({
        level: 'error',
        msg: 'Failed to process',
        err: expect.objectContaining({ message: 'disk full', stack: expect.any(String) }),
      }),
    ]);
  });

  it('Child Loggers', () => {
    const { logger, lines } = testLogger();
    // README:begin
    const requestLogger = logger.child({ requestId: 'abc-123' });
    requestLogger.info('Processing request');
    // Output includes requestId in all logs
    // README:end
    requestLogger.warn('Still processing');
    expect(lines).toEqual([
      expect.objectContaining({ msg: 'Processing request', requestId: 'abc-123' }),
      expect.objectContaining({ msg: 'Still processing', requestId: 'abc-123' }),
    ]);
  });

  it('Redaction', async () => {
    const output = captureStdout();
    // README:begin
    const logger = hyperlog.create({
      redact: [
        'password',            // this key at any depth
        'user.credentials',    // a path from the root of the entry
        'users.*.email'        // `*` matches any key or array index
      ]
    });
    // README:end
    const { stream, lines } = jsonSink();
    logger.addTransport(new StreamTransport({ stream, format: 'json' }));
    const data = {
      Password: 'a',
      nested: { password: 'b' },
      user: { name: 'Ada', credentials: 'c' },
      users: [{ email: 'd', name: 'Grace' }],
    };
    logger.info(data, 'redacted');
    expect(lines[0]).toMatchObject({
      Password: '[REDACTED]',
      nested: { password: '[REDACTED]' },
      user: { name: 'Ada', credentials: '[REDACTED]' },
      users: [{ email: '[REDACTED]', name: 'Grace' }],
    });
    // The objects passed in are never modified
    expect(data.nested.password).toBe('b');
    expect(data.users[0].email).toBe('d');
    // The default console transport gets the same redacted entry
    expect(JSON.parse(output.join(''))).toEqual(lines[0]);
    await logger.close();
  });

  it('Context Management', () => {
    const { logger, lines } = testLogger();
    // README:begin
    logger.withContext({ userId: 123 }, () => {
      logger.info('User action');
      // All logs in this scope include userId
    });
    // README:end
    logger.info('Outside');
    expect(lines[0]).toMatchObject({ msg: 'User action', userId: 123 });
    expect(lines[1]).not.toHaveProperty('userId');
  });

  it('Performance Timing', () => {
    const { logger, lines } = testLogger();
    // README:begin
    const timer = logger.startTimer();
    // ... do work ...
    timer.done({ operation: 'database-query' }, 'Query completed');
    // Logs include duration automatically
    // README:end
    expect(lines).toEqual([
      expect.objectContaining({
        msg: 'Query completed',
        operation: 'database-query',
        duration: expect.any(Number),
      }),
    ]);
  });

  it('Console Transport', () => {
    const output = captureStdout();
    const transport =
      // README:begin
      new ConsoleTransport({
        level: 'debug',
        pretty: true,
        colors: true,
        timestamp: 'ISO8601'
      })
      // README:end
      ;
    const logger = hyperlog.create({ level: 'debug', transports: [transport] });
    logger.debug('Debugging');
    expect(output.join('')).toMatch(/DEBUG.*Debugging/);
  });

  it('File Transport', async () => {
    await inTempDir(async (dir) => {
      const transport =
        // README:begin
        new FileTransport({
          filename: 'app.log',
          maxSize: '100MB',         // rotate before the file exceeds 100 MB
          maxFiles: 10,             // keep 10 rotated files (or an age: '14d')
          compress: true,           // gzip rotated files
          datePattern: 'YYYY-MM-DD',// one file per day: app-2024-01-31.log
          onError: (err) => {}      // write/rotation errors (default: console.error)
        })
        // README:end
        ;
      const logger = hyperlog.create({ transports: [transport] });
      logger.info('Written to disk');
      await logger.close();
      const files = readdirSync(dir);
      expect(files).toEqual([expect.stringMatching(/^app-\d{4}-\d{2}-\d{2}\.log$/)]);
      expect(JSON.parse(readFileSync(join(dir, files[0]), 'utf8'))).toMatchObject({
        msg: 'Written to disk',
      });
    });
  });

  it('Shutting down', async () => {
    const { logger } = testLogger();
    const close = vi.spyOn(logger, 'close');
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    const before = process.listeners('SIGTERM');
    // README:begin
    process.on('SIGTERM', async () => {
      await logger.close(); // flushes every transport (file buffers, pending HTTP batches)
      process.exit(0);
    });
    // README:end
    const handler = process.listeners('SIGTERM').find((l) => !before.includes(l))!;
    process.removeListener('SIGTERM', handler);
    await (handler as () => Promise<void>)();
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it('HTTP Transport', async () => {
    const transport =
      // README:begin
      new HTTPTransport({
        url: 'https://logs.example.com',
        batchSize: 100,
        flushInterval: 5000,
        retry: { attempts: 3, delay: 1000 }
      })
      // README:end
      ;
    expect(transport.type).toBe('http');
    await transport.close(); // nothing batched: nothing is sent
  });

  it('Stream Transport', () => {
    const output = captureStdout();
    const transport =
      // README:begin
      new StreamTransport({
        stream: process.stdout,
        format: 'json'
      })
      // README:end
      ;
    hyperlog.create({ transports: [transport] }).info('To stdout');
    expect(JSON.parse(output.join(''))).toMatchObject({ level: 'info', msg: 'To stdout' });
  });

  it('Multiple Transports', async () => {
    const output = captureStdout();
    await inTempDir(async (dir) => {
      // README:begin
      const logger = hyperlog.create({
        transports: [
          new ConsoleTransport({ level: 'debug' }),
          new FileTransport({ level: 'info', filename: 'app.log' }),
          new FileTransport({ level: 'error', filename: 'error.log' }),
          new HTTPTransport({ level: 'warn', url: 'https://logs.example.com' })
        ]
      });
      // README:end
      logger.info('Started');
      await logger.close();
      expect(output.join('')).toContain('Started');
      expect(readFileSync(join(dir, 'app.log'), 'utf8')).toContain('"msg":"Started"');
      expect(readFileSync(join(dir, 'error.log'), 'utf8')).toBe('');
    });
  });

  it('Syslog Transport', async () => {
    const transport =
      // README:begin
      new SyslogTransport({
        host: 'localhost',
        port: 514,
        protocol: 'udp4',
        facility: SYSLOG_FACILITY.LOCAL0,
        tag: 'myapp',
        rfc3164: true
      })
      // README:end
      ;
    expect(transport.type).toBe('syslog');
    await transport.close();
  });

  it('Express Middleware', () => {
    const { logger, lines } = testLogger();
    const middlewares: ((req: Request, res: Response, next: () => void) => void)[] = [];
    const app = { use: (middleware: (typeof middlewares)[number]) => middlewares.push(middleware) };
    // README:begin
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
    // README:end
    const request = (path: string) => {
      const res = Object.assign(new EventEmitter(), {
        statusCode: 200,
        get: () => undefined,
        send: () => res,
        json: () => res,
      });
      const req = {
        method: 'POST',
        url: path + '?page=2',
        path,
        query: { page: '2' },
        body: { name: 'Ada' },
        headers: { 'user-agent': 'readme-test' },
        socket: {},
        user: { id: 'u1' },
      };
      const next = vi.fn();
      middlewares[0](req, res, next);
      res.emit('finish');
      expect(next).toHaveBeenCalledTimes(1);
    };
    request('/health');
    expect(lines).toEqual([]);
    request('/users');
    expect(lines).toEqual([
      expect.objectContaining({
        msg: 'Incoming request',
        path: '/users',
        query: { page: '2' },
        body: { name: 'Ada' },
        headers: { 'user-agent': 'readme-test' },
      }),
      expect.objectContaining({ msg: 'Request completed', statusCode: 200, userId: 'u1' }),
    ]);
  });

  it('Fastify Plugin', async () => {
    const { logger, lines } = testLogger();
    const app = Fastify();
    // Typed loosely: with Fastify 5's own types, `register(hyperlog.fastifyLogger(...))`
    // does not compile (HyperLog's FastifyReply.getHeader returns `string | undefined`,
    // Fastify's returns `string | number | string[] | undefined`). It runs fine.
    const fastify = app as unknown as {
      register(plugin: ReturnType<typeof hyperlog.fastifyLogger>): unknown;
    };
    // README:begin
    fastify.register(hyperlog.fastifyLogger({
      logger,
      excludePaths: ['/metrics'],
      includeBody: true
    }));
    // README:end
    app.post('/users', () => ({ ok: true }));
    app.get('/metrics', () => 'up');
    await app.inject({ method: 'GET', url: '/metrics' });
    expect(lines).toEqual([]);
    await app.inject({ method: 'POST', url: '/users', payload: { name: 'Ada' } });
    expect(lines).toEqual([
      expect.objectContaining({ msg: 'Incoming request', url: '/users', body: { name: 'Ada' } }),
      expect.objectContaining({ msg: 'Request completed', statusCode: 200 }),
    ]);
    await app.close();
  });

  it('Log Sampling', async () => {
    const output = captureStdout();
    // README:begin
    const logger = hyperlog.create({
      sampling: {
        enabled: true,
        rate: 0.1, // Sample 10% of logs
        adaptive: true, // Automatically adjust rate...
        targetPerSecond: 1000 // ...to stay near 1000 logs/sec
      }
    });
    // README:end
    for (let i = 0; i < 2000; i++) logger.info(`line ${i}`);
    await logger.close();
    expect(output.length).toBeGreaterThan(0);
    expect(output.length).toBeLessThan(1000);
  });

  it('Rate Limiting', async () => {
    const output = captureStdout();
    // README:begin
    const logger = hyperlog.create({
      rateLimit: {
        enabled: true,
        maxPerSecond: 1000,
        maxBurst: 2000
      }
    });
    // README:end
    for (let i = 0; i < 5000; i++) logger.info(`line ${i}`);
    await logger.close();
    expect(output.length).toBeGreaterThanOrEqual(2000);
    expect(output.length).toBeLessThan(3000); // the burst plus the tokens refilled meanwhile
  });

  it('Metrics & Analytics', async () => {
    vi.useFakeTimers();
    captureStdout();
    const logs: unknown[][] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      logs.push(args);
    });
    // README:begin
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
    // README:end
    expect(logs).toEqual([[0], [expect.any(Number)], [[]]]);
    logs.length = 0;
    logger.info('one');
    logger.error({ err: new Error('db down') }, 'two');
    vi.advanceTimersByTime(10000);
    expect(logs).toEqual([[2]]);
    logger.error({ err: new Error('db down') }, 'three');
    const next = logger.getMetrics()!;
    expect(next.counts.total).toBe(1);
    expect(next.topErrors).toEqual([expect.objectContaining({ count: 1 })]);
    await logger.close();
  });
});

describe('README drift guard', () => {
  it('every README example is reproduced verbatim in this file', () => {
    const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
    const source = readFileSync(resolve(root, 'tests/readme/readme-examples.test.ts'), 'utf8');
    const normalize = (text: string) =>
      text
        .split('\n')
        .filter((line) => !line.startsWith('import '))
        .join('\n')
        .replace(/\s+/g, ' ')
        .trim();
    const reproduced = [...source.matchAll(/\/\/ README:begin\n([\s\S]*?)\/\/ README:end/g)].map(
      (m) => normalize(m[1])
    );
    const blocks = [
      ...readme.matchAll(/```(?:typescript|ts|tsx|js|javascript)\n([\s\S]*?)```/g),
    ].map((m) => normalize(m[1]));
    for (const code of blocks) {
      expect(reproduced, code.slice(0, 60)).toContain(code);
    }
    expect(blocks).toHaveLength(19);
    expect(reproduced).toHaveLength(19);
  });
});
