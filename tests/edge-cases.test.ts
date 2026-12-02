// Edge cases of the transports and serializers (error paths, fallbacks).
import { Writable } from 'stream';
import { createServer } from 'http';
import {
  Logger,
  type LogEntry,
  StreamTransport,
  SyslogTransport,
  HTTPTransport,
  SafeStringify,
  AdaptiveSampler,
  MetricsAggregator,
  RingBuffer,
} from '../src';
import { Redactor } from '../src/core/redactor';
import { sanitizeBody } from '../src/middleware/sanitize-body';

const silence = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

describe('StreamTransport edge cases', () => {
  it('reports write callback errors and formatter errors without throwing', async () => {
    const spy = silence();
    const failing = new Writable({
      write(_c, _e, cb) {
        cb(new Error('disk full'));
      },
    });
    failing.on('error', () => undefined);
    const t = new StreamTransport({ stream: failing });
    t.write({ level: 'info', time: 1, msg: 'x' });
    const throwing = new StreamTransport({
      stream: new Writable({
        write(_c, _e, cb) {
          cb();
        },
      }),
      format: () => {
        throw new Error('format');
      },
    });
    throwing.write({ level: 'info', time: 1 });
    await new Promise((r) => setImmediate(r));
    expect(spy).toHaveBeenCalledWith('Stream write error:', expect.any(Error));
    spy.mockRestore();
  });

  it('close() resolves for destroyed streams, streams that error on end, and end-less streams', async () => {
    const destroyed = new Writable({
      write(_c, _e, cb) {
        cb();
      },
    });
    destroyed.destroy();
    await new StreamTransport({ stream: destroyed }).close();

    const spy = silence();
    const erroring = new Writable({
      write(_c, _e, cb) {
        cb();
      },
      final(cb) {
        cb(new Error('final failed'));
      },
    });
    await new StreamTransport({ stream: erroring }).close();
    expect(spy).toHaveBeenCalledWith('Stream write error:', expect.any(Error));
    spy.mockRestore();

    const minimal: any = { write: (_s: string, cb: () => void) => cb() };
    await new StreamTransport({ stream: minimal }).close();
  });
});

describe('SyslogTransport edge cases', () => {
  it('falls back from the unimplemented tcp protocol to udp with a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const t = new SyslogTransport({ protocol: 'tcp', port: 9 });
    expect(warn).toHaveBeenCalledWith('TCP syslog not implemented yet, falling back to UDP');
    expect((t as any).options.protocol).toBe('udp4');
    warn.mockRestore();
    await t.close();
  });

  it('stops writing after a socket error and reports send failures', async () => {
    const spy = silence();
    const t = new SyslogTransport({ host: '127.0.0.1', port: 9 });
    (t as any).socket.emit('error', new Error('socket broke'));
    expect(spy).toHaveBeenCalledWith('Syslog socket error:', expect.any(Error));
    t.write({ level: 'info', time: 1, msg: 'ignored' });
    await t.close();

    const bad = new SyslogTransport({ host: 'invalid.invalid', port: 9 });
    bad.write({ level: 'info', time: 1, msg: 'x' });
    await new Promise((r) => setTimeout(r, 300));
    await bad.close();
    spy.mockRestore();
  });

  it('formats messages without msg (error, metadata, nothing)', () => {
    const t = new SyslogTransport({ rfc3164: false, port: 9 });
    const fmt = (e: LogEntry) => (t as any).formatSyslogMessage(e) as string;
    expect(fmt({ level: 'info', time: 0 })).toMatch(/ info - Log entry$/);
    expect(fmt({ level: 'error', time: 0, err: { name: '', message: '' } as any })).toMatch(
      /Error: Unknown error$/
    );
    expect(fmt({ level: 'info', time: 0, a: 1 })).toMatch(/ \{"a":1\}$/);
    expect(fmt({ level: 'info', time: 0, '': 'x' })).toContain('_="x"');
    return t.close();
  });
});

describe('HTTPTransport edge cases', () => {
  it('retries with backoff after server errors and gives up with a message', async () => {
    let calls = 0;
    const server = createServer((_req, res) => {
      calls++;
      res.statusCode = calls < 2 ? 500 : 200;
      res.end('nope');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as any).port;
    const t = new HTTPTransport({
      url: `http://127.0.0.1:${port}/x?y=1`,
      method: 'PUT',
      retry: { attempts: 3, delay: 1, backoff: 2 },
    });
    t.write({ level: 'info', time: 1, msg: 'x' });
    await t.close();
    expect(calls).toBe(2);

    const spy = silence();
    const failing = new HTTPTransport({
      url: `http://127.0.0.1:${port}/`,
      retry: { attempts: 1, delay: 1 },
    });
    server.removeAllListeners('request');
    server.on('request', (_req, res) => {
      res.statusCode = 503;
      res.end('down');
    });
    failing.write({ level: 'info', time: 1, msg: 'x' });
    await failing.close();
    expect(spy).toHaveBeenCalledWith(
      'Failed to send logs after retries:',
      expect.objectContaining({ message: 'HTTP 503: down' })
    );
    spy.mockRestore();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('times out slow servers and supports https URLs', async () => {
    const server = createServer(() => {
      /* never responds */
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as any).port;
    const spy = silence();
    const t = new HTTPTransport({
      url: `http://127.0.0.1:${port}/`,
      timeout: 50,
      retry: { attempts: 1, delay: 1 },
    });
    t.write({ level: 'info', time: 1, msg: 'x' });
    await t.close();
    expect(spy).toHaveBeenCalledWith(
      'Failed to send logs after retries:',
      expect.objectContaining({ message: 'Request timeout' })
    );
    const https = new HTTPTransport({
      url: `https://127.0.0.1:${port}/`,
      timeout: 200,
      retry: { attempts: 1, delay: 1 },
    });
    https.write({ level: 'info', time: 1, msg: 'x' });
    await https.close();
    spy.mockRestore();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('drops writes after close', async () => {
    const t = new HTTPTransport({ url: 'http://127.0.0.1:9/' });
    await t.close();
    t.write({ level: 'info', time: 1 });
    expect((t as any).batch).toHaveLength(0);
  });
});

describe('serializer edge cases', () => {
  it('handles proxies whose keys cannot be listed and non-Error throws', () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          // eslint-disable-next-line @typescript-eslint/only-throw-error -- covers values thrown that are not Errors
          throw 'no keys';
        },
      }
    );
    const s = new SafeStringify();
    expect(s.normalize({ hostile })).toEqual({ hostile: { error: '[Unserializable: no keys]' } });
    const getter = {
      get x() {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- covers values thrown that are not Errors
        throw 42;
      },
    };
    expect(s.normalize(getter)).toEqual({ x: '[Getter threw: 42]' });
    const unprintable = {
      get x() {
        throw Object.create(null);
      },
    };
    expect(s.normalize(unprintable)).toEqual({ x: '[Getter threw: unknown error]' });
  });

  it('serializes Errors with throwing getters, own cause properties and __proto__ keys', () => {
    const err: any = new Error('m');
    Object.defineProperty(err, 'message', {
      get() {
        throw new Error('msg getter');
      },
    });
    err.cause = 'plain cause';
    const out = new SafeStringify().normalize(err);
    expect(out.message).toBe('[Getter threw: msg getter]');
    expect(out.cause).toBe('plain cause');
    const map = new Map<any, any>([
      ['__proto__', 1],
      ['u', undefined],
    ]);
    expect(JSON.stringify(new SafeStringify().normalize(map))).toBe('{"__proto__":1}');
    expect(new SafeStringify({ maxDepth: 1 }).normalize({ a: { b: 1 } })).toEqual({
      a: '[Max Depth]',
    });
  });

  it('redactor keeps leaves, unlistable objects and __proto__ keys intact', () => {
    const r = new Redactor(['secret', 'a.b']);
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error('x');
        },
      }
    );
    const buf = Buffer.from('x');
    const out = r.redact({
      buf,
      hostile,
      json: { toJSON: () => 'j' },
      ['__proto__' as string]: { secret: 1 },
      a: { b: 1, c: 2 },
      get g() {
        // eslint-disable-next-line @typescript-eslint/only-throw-error -- covers values thrown that are not Errors
        throw 'str';
      },
    } as any);
    expect(out.buf).toBe(buf);
    expect(out.hostile).toBe(hostile);
    expect(Object.getOwnPropertyDescriptor(out, '__proto__')!.value).toEqual({
      secret: '[REDACTED]',
    });
    expect(Object.getPrototypeOf(out)).toBe(Object.prototype);
    expect(out.a).toEqual({ b: '[REDACTED]', c: 2 });
    expect(out.g).toBe('[Getter threw: str]');
  });

  it('sanitizeBody passes primitives through and stops at depth/getters', () => {
    expect(sanitizeBody('raw')).toBe('raw');
    expect(sanitizeBody(null)).toBeNull();
    let deep: any = { v: 1 };
    for (let i = 0; i < 30; i++) deep = { deep };
    expect(JSON.stringify(sanitizeBody(deep))).toContain('[Max Depth]');
    const date = new Date(0);
    const body: any = sanitizeBody({
      date,
      get bad() {
        throw new Error('x');
      },
      ['__proto__' as string]: { password: 'p' },
    });
    expect(body.date).toBe(date);
    expect(body.bad).toBe('[Getter threw]');
    expect(JSON.stringify(body)).toContain('"__proto__":{"password":"[REDACTED]"}');
  });
});

describe('sliding windows compact old entries', () => {
  afterEach(() => vi.restoreAllMocks());

  it('AdaptiveSampler and MetricsAggregator drop entries older than one second', () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const sampler = new AdaptiveSampler({ rate: 1, targetRate: 1e9 });
    const metrics = new MetricsAggregator();
    for (let i = 0; i < 3000; i++) {
      sampler.shouldSample();
      metrics.recordLog({ level: 'info', time: now });
    }
    now += 2000;
    sampler.shouldSample();
    metrics.recordLog({ level: 'info', time: now });
    expect(sampler.getCurrentThroughput()).toBe(1);
    expect((sampler as any).window.length).toBe(1);
    const snapshot = metrics.getSnapshot();
    expect(snapshot.throughput.current).toBe(1);
    expect(snapshot.throughput.max).toBe(3000);
  });
});

describe('misc', () => {
  it('Logger tolerates objects whose keys cannot be listed', () => {
    const entries: LogEntry[] = [];
    const logger = new Logger({
      transports: [
        {
          type: 'm',
          write: (e) => {
            entries.push(e);
          },
        },
      ],
    });
    logger.info(
      new Proxy(
        {},
        {
          ownKeys() {
            throw new Error('x');
          },
        }
      ),
      'proxy'
    );
    expect(entries[0].msg).toBe('proxy');
  });

  it('async transport rejections are reported', async () => {
    const spy = silence();
    const logger = new Logger({
      transports: [{ type: 'a', write: () => Promise.reject(new Error('async fail')) }],
    });
    logger.info('x');
    await new Promise((r) => setImmediate(r));
    expect(spy).toHaveBeenCalledWith('Transport write error:', expect.any(Error));
    spy.mockRestore();
  });

  it('RingBuffer rejects data larger than the buffer', () => {
    expect(new RingBuffer(2).write(Buffer.from('abc'))).toBe(false);
  });
});

describe('remaining paths', () => {
  it('every named export of the package entry is defined', async () => {
    const entry: Record<string, unknown> = await import('../src');
    for (const key of Object.keys(entry)) expect(entry[key]).toBeDefined();
  });

  it('logfmt escapes C1 control characters', async () => {
    const { LogfmtFormatter } = await import('../src');
    expect(new LogfmtFormatter().format({ level: 'info', msg: 'a\u0085b' })).toBe(
      'level=info msg="a\\u0085b"'
    );
  });

  it('background compression errors reach onError', async () => {
    const { FileTransport } = await import('../src');
    const os = await import('os');
    const fs = await import('fs');
    const path = await import('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperlog-bg-'));
    const errors: Error[] = [];
    const t = new FileTransport({
      filename: path.join(dir, 'a.log'),
      maxSize: '50B',
      bufferSize: 1,
      compress: true,
      onError: (e: Error) => errors.push(e),
    });
    vi.spyOn((t as any).rotator, 'compressAndCleanup').mockRejectedValue(new Error('gzip failed'));
    for (let i = 0; i < 3; i++) t.write({ level: 'info', time: 1, msg: 'x'.repeat(30) });
    await t.close();
    expect(errors.map((e) => e.message)).toContain('gzip failed');
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('AsyncWriteQueue defaults to console.error for handler errors', async () => {
    const spy = silence();
    const { AsyncWriteQueue } = await import('../src');
    const queue = new AsyncWriteQueue();
    queue.enqueue({ data: 'x', size: 1 });
    await queue.process(async () => {
      throw new Error('h');
    });
    expect(spy).toHaveBeenCalledWith('Queue processing error:', expect.any(Error));
    spy.mockRestore();
  });

  it('beforeExit flush failures are swallowed (nothing left to report to)', async () => {
    const hooks = await import('../src/utils/exit-hooks');
    const target = { flush: () => Promise.reject(new Error('late')) };
    hooks.registerBeforeExitFlush(target);
    process.emit('beforeExit', 0);
    hooks.unregisterBeforeExitFlush(target);
    await new Promise((r) => setImmediate(r));
  });
});
