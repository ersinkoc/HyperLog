// Regression tests for the bugs fixed in 1.1.0. Each test failed against 1.0.0.
import { Writable } from 'stream';
import { createServer } from 'http';
import { createSocket } from 'dgram';
import Fastify from 'fastify';
import hyperlog, {
  Logger,
  type LogEntry,
  type Transport,
  StreamTransport,
  ConsoleTransport,
  HTTPTransport,
  SyslogTransport,
  SYSLOG_FACILITY,
  JSONFormatter,
  PrettyFormatter,
  LogfmtFormatter,
  CSVFormatter,
  SafeStringify,
  ErrorSerializer,
  FastJSON,
  Sampler,
  AdaptiveSampler,
  MetricsAggregator,
  AsyncWriteQueue,
  expressLogger,
  fastifyLogger,
  escapeControlChars,
  isValidLevel,
} from '../src';

class MemoryStream extends Writable {
  lines: string[] = [];
  override _write(chunk: any, _enc: string, cb: () => void): void {
    this.lines.push(chunk.toString());
    cb();
  }
}

function memoryTransport(): Transport & { entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  return {
    type: 'memory',
    entries,
    write: (e: LogEntry) => {
      entries.push(e);
    },
  };
}

function jsonLogger(options: Partial<ConstructorParameters<typeof Logger>[0]> = {}) {
  const stream = new MemoryStream();
  const logger = new Logger({ ...options, transports: [new StreamTransport({ stream })] });
  const last = () => JSON.parse(stream.lines[stream.lines.length - 1]);
  return { logger, stream, last };
}

describe('safe serialization', () => {
  it('serializes shared (non-circular) references instead of marking them [Circular]', () => {
    const { logger, last } = jsonLogger();
    const shared = { a: 1 };
    logger.info({ x: shared, y: shared });
    expect(last()).toMatchObject({ x: { a: 1 }, y: { a: 1 } });
  });

  it('marks real circular references', () => {
    const { logger, last } = jsonLogger();
    const obj: any = { a: 1 };
    obj.self = obj;
    logger.info({ obj });
    expect(last().obj).toEqual({ a: 1, self: '[Circular]' });
  });

  it('keeps the line when a getter throws', () => {
    const { logger, last } = jsonLogger();
    const thrower = {
      ok: 1,
      get bad() {
        throw new Error('boom');
      },
    };
    logger.info({ thrower }, 'getter');
    expect(last()).toMatchObject({
      msg: 'getter',
      thrower: { ok: 1, bad: '[Getter threw: boom]' },
    });
  });

  it('keeps the line for top-level throwing getters and toJSON', () => {
    const { logger, last } = jsonLogger();
    const obj = {
      get bad() {
        throw new Error('top');
      },
    };
    logger.info(obj, 'top-level');
    expect(last()).toMatchObject({ msg: 'top-level', bad: '[Getter threw: top]' });
    logger.info(
      {
        v: {
          toJSON() {
            throw new Error('nope');
          },
        },
      },
      'tojson'
    );
    expect(last().v).toBe('[toJSON threw: nope]');
  });

  it('cuts very deep objects instead of losing the whole line', () => {
    const { logger, last } = jsonLogger();
    const root: any = {};
    let node = root;
    for (let i = 0; i < 20000; i++) {
      node.n = {};
      node = node.n;
    }
    logger.info({ root }, 'deep');
    expect(last().msg).toBe('deep');
    expect(JSON.stringify(last())).toContain('[Max Depth]');
  });

  it('serializes BigInt, Map, Set, Date, RegExp, functions and symbols', () => {
    const out = new SafeStringify().normalize({
      big: 10n,
      map: new Map([['k', 1]]),
      set: new Set([1, 2]),
      date: new Date(0),
      bad: new Date(NaN),
      re: /x/g,
      fn: function named() {
        return 1;
      },
      sym: Symbol('s'),
      arr: [undefined, 1],
    });
    expect(out).toEqual({
      big: '10',
      map: { k: 1 },
      set: [1, 2],
      date: '1970-01-01T00:00:00.000Z',
      bad: null,
      re: '/x/g',
      fn: '[Function: named]',
      sym: 'Symbol(s)',
      arr: [null, 1],
    });
  });

  it('keeps Error cause chains, custom properties and AggregateError errors', () => {
    const { logger, last } = jsonLogger();
    const cause = Object.assign(new Error('root cause'), { code: 'ECAUSE' });
    const err = new Error('top', { cause });
    logger.info({ err }, 'nested');
    expect(last().err.cause).toMatchObject({ message: 'root cause', code: 'ECAUSE' });
    logger.error(new Error('top-level', { cause }));
    expect(last().err.cause).toMatchObject({ message: 'root cause', code: 'ECAUSE' });
    const agg = new AggregateError([new Error('a')], 'many');
    expect(new SafeStringify().normalize(agg).errors[0].message).toBe('a');
  });

  it('does not overflow the stack on self-referencing causes', () => {
    const { logger, last } = jsonLogger();
    const self: any = new Error('self');
    self.cause = self;
    expect(() => logger.error(self, 'self-cause')).not.toThrow();
    expect(last().err.cause).toBe('[Circular]');
    expect(() => logger.info({ err: self })).not.toThrow();
  });

  it('ErrorSerializer limits cause depth and survives throwing getters', () => {
    let err: any = new Error('e0');
    for (let i = 1; i < 30; i++) err = new Error('e' + i, { cause: err });
    let depth = 0;
    let node = new ErrorSerializer().serialize(err);
    while (node && typeof node === 'object') {
      depth++;
      node = node.cause;
    }
    expect(depth).toBeLessThanOrEqual(10);
    const tricky = new Error('x');
    Object.defineProperty(tricky, 'code', {
      get() {
        throw new Error('getter');
      },
      enumerable: true,
    });
    expect(new ErrorSerializer().serialize(tricky).code).toBe('[Getter threw: getter]');
  });

  it('truncates huge strings only when maxStringLength is set', () => {
    const big = 'x'.repeat(1000);
    expect(JSON.parse(new JSONFormatter().format({ level: 'info', msg: big })).msg).toHaveLength(
      1000
    );
    const formatted = JSON.parse(
      new JSONFormatter({ maxStringLength: 10 }).format({ level: 'info', msg: big })
    );
    expect(formatted.msg).toBe('xxxxxxxxxx...[truncated 990 chars]');
  });

  it('always returns valid JSON, even for a throwing replacer or top-level undefined', () => {
    const s = new SafeStringify();
    expect(s.stringify(undefined)).toBe('null');
    const out = s.stringify({ a: 1 }, () => {
      throw new Error('replacer');
    });
    expect(JSON.parse(out).error).toContain('replacer');
  });

  it('keeps a "__proto__" field as data without changing the entry prototype', () => {
    const transport = memoryTransport();
    const logger = new Logger({ transports: [transport] });
    logger.info(JSON.parse('{"__proto__": {"isAdmin": true}, "user": "a"}'));
    const entry = transport.entries[0];
    expect(Object.getPrototypeOf(entry)).toBe(Object.prototype);
    expect((entry as any).isAdmin).toBeUndefined();
    expect(new JSONFormatter().format(entry)).toContain('"__proto__":{"isAdmin":true}');
    expect(({} as any).isAdmin).toBeUndefined();
  });

  it('is fast on large flat objects (no quadratic behaviour)', () => {
    const big: Record<string, number> = {};
    for (let i = 0; i < 50000; i++) big['k' + i] = i;
    const start = Date.now();
    new JSONFormatter().format({ level: 'info', big });
    expect(Date.now() - start).toBeLessThan(1000);
  });
});

describe('FastJSON', () => {
  it('always produces valid JSON', () => {
    const f = new FastJSON();
    for (const value of [
      { msg: 'x\ny' },
      { msg: 'bell\u0007' },
      { 'we"ird': 1 },
      ['a\u0000b'],
      { d: new Date(NaN) },
    ]) {
      expect(() => JSON.parse(f.stringify(value))).not.toThrow();
    }
    expect(JSON.parse(f.stringify({ msg: 'x\ny' })).msg).toBe('x\ny');
    expect(f.stringify(10n)).toBe('"10"');
  });

  it('handles circular references', () => {
    const o: any = { a: 1 };
    o.self = o;
    expect(JSON.parse(new FastJSON().stringify(o))).toEqual({ a: 1, self: '[Circular]' });
  });
});

describe('redaction', () => {
  it('never mutates the caller object', () => {
    const { logger, last } = jsonLogger({ redact: ['password'] });
    const user = { name: 'a', creds: { password: 'hunter2' }, list: [{ password: 'p' }] };
    logger.info({ user }, 'login');
    expect(user.creds.password).toBe('hunter2');
    expect(user.list[0].password).toBe('p');
    expect(last().user).toEqual({
      name: 'a',
      creds: { password: '[REDACTED]' },
      list: [{ password: '[REDACTED]' }],
    });
  });

  it('handles circular objects', () => {
    const { logger, last } = jsonLogger({ redact: ['password'] });
    const circ: any = { password: 'x', inner: {} };
    circ.inner.parent = circ;
    expect(() => logger.info({ circ })).not.toThrow();
    expect(last().circ.password).toBe('[REDACTED]');
    expect(last().circ.inner.parent).toBe('[Circular]');
  });

  it('supports dotted paths and wildcards', () => {
    const { logger, last } = jsonLogger({
      redact: ['user.password', 'users.*.email', 'headers.authorization'],
    });
    logger.info({
      user: { password: 'secret', name: 'n' },
      password: 'top-level is not matched by a path',
      users: [
        { email: 'a@x', id: 1 },
        { email: 'b@x', id: 2 },
      ],
      headers: { authorization: 'Bearer t' },
    });
    const out = last();
    expect(out.user).toEqual({ password: '[REDACTED]', name: 'n' });
    expect(out.password).toBe('top-level is not matched by a path');
    expect(out.users).toEqual([
      { email: '[REDACTED]', id: 1 },
      { email: '[REDACTED]', id: 2 },
    ]);
    expect(out.headers.authorization).toBe('[REDACTED]');
  });

  it('redacts fields inside nested Errors, child bindings and async context', () => {
    const { logger, last } = jsonLogger({ redact: ['token'] });
    const err = Object.assign(new Error('x'), { token: 't1' });
    logger.info({ wrapped: err });
    expect(last().wrapped.token).toBe('[REDACTED]');
    expect(err.token).toBe('t1');
    logger.child({ token: 't2' }).info('child');
    expect(last().token).toBe('[REDACTED]');
    logger.withContext({ token: 't3' }, () => logger.info('ctx'));
    expect(last().token).toBe('[REDACTED]');
  });

  it('copes with throwing getters, Dates and deep nesting', () => {
    const { logger, last } = jsonLogger({ redact: ['password'] });
    const root: any = {};
    let node = root;
    for (let i = 0; i < 300; i++) {
      node.n = {};
      node = node.n;
    }
    logger.info({
      when: new Date(0),
      get bad() {
        throw new Error('g');
      },
      root,
    });
    expect(last().when).toBe('1970-01-01T00:00:00.000Z');
    expect(last().bad).toBe('[Getter threw: g]');
  });
});

describe('log injection', () => {
  it('pretty output keeps one entry on one line and strips terminal escapes', () => {
    const stream = new MemoryStream();
    const logger = new Logger({
      transports: [new ConsoleTransport({ pretty: true, colors: false, stream: stream as any })],
    });
    logger.info(
      { 'key\nx': 'v\r\nINFO forged', n: 1 },
      'user input\n2026-01-01T00:00:00.000Z INFO  admin logged in \x1b[2J'
    );
    const out = stream.lines.join('');
    expect(out.split('\n').filter(Boolean)).toHaveLength(1);
    expect(out).not.toContain('\x1b');
    expect(out).toContain('user input\\n2026');
  });

  it('pretty formatter tolerates BigInt and circular fields', () => {
    const circ: any = {};
    circ.self = circ;
    const out = new PrettyFormatter({ colors: false }).format({
      level: 'info',
      time: 0,
      msg: 'm',
      id: 10n,
      circ,
    });
    expect(out).toContain('id=10');
    expect(out).toContain('circ={"self":"[Circular]"}');
  });

  it('pretty formatter escapes error messages but keeps stack lines', () => {
    const err = {
      name: 'Error',
      message: 'bad\nFAKE LINE',
      stack: 'Error: bad\n    at a (x.js:1:1)\n    at b (y.js:2:2)',
      code: 'E\n1',
    };
    const out = new PrettyFormatter({ colors: false }).format({
      level: 'error',
      time: 0,
      err: err,
    });
    expect(out).toContain('Error: bad\\nFAKE LINE');
    expect(out).toContain('Code: E\\n1');
    expect(out.split('\n')).toHaveLength(5);
  });

  it('pretty formatter works without a timestamp', () => {
    const out = new PrettyFormatter({ colors: false }).format({ level: 'info', msg: 'no time' });
    expect(out).toBe('INFO  no time');
    expect(
      new PrettyFormatter({ colors: false, timestamp: 'epoch' }).format({ level: 'info', time: 5 })
    ).toBe('5 INFO ');
  });

  it('logfmt escapes newlines, quotes and backslashes in values and sanitizes keys', () => {
    const f = new LogfmtFormatter();
    const line = f.format({
      level: 'info',
      time: 0,
      msg: 'a\nlevel=fatal msg=forged',
      'bad key=': 'x',
      path: 'C:\\dir',
      empty: '',
    });
    expect(line).not.toContain('\n');
    expect(line).toContain('msg="a\\nlevel=fatal msg=forged"');
    expect(line).toContain('bad_key_=x');
    expect(line).toContain('path="C:\\\\dir"');
    expect(line).toContain('empty=""');
  });

  it('logfmt and csv serialize objects safely', () => {
    const circ: any = { big: 1n };
    circ.self = circ;
    expect(new LogfmtFormatter().format({ level: 'info', time: 0, circ })).toContain(
      'circ="{\\"big\\":\\"1\\",\\"self\\":\\"[Circular]\\"}"'
    );
    const csv = new CSVFormatter({ fields: ['level', 'obj', 'time'], includeHeader: false });
    expect(csv.format({ level: 'info', time: NaN, obj: circ } as any)).toContain('"{""big"":""1""');
  });

  it('escapeControlChars escapes C0/C1 controls but keeps tabs and plain text', () => {
    expect(escapeControlChars('plain\ttext')).toBe('plain\ttext');
    expect(escapeControlChars('a\nb\rc\x1b[31m\x7f\u0085\v\f\b\x00')).toBe(
      'a\\nb\\rc\\u001b[31m\\u007f\\u0085\\v\\f\\b\\u0000'
    );
  });
});

describe('levels and entry fields', () => {
  it('rejects invalid levels instead of silently dropping every log', () => {
    expect(() => new Logger({ level: 'INFO' as any, transports: [] })).toThrow(
      'Invalid log level: INFO'
    );
    expect(() => new Logger({ transports: [] }).setLevel('toString' as any)).toThrow(
      'Invalid log level'
    );
    expect(
      () => new Logger({ transports: [{ type: 't', level: 'verbose' as any, write() {} }] })
    ).toThrow('Invalid level for t');
    expect(() =>
      new Logger({ transports: [] }).addTransport({ type: 'x', level: 'nope' as any, write() {} })
    ).toThrow();
    expect(isValidLevel('constructor')).toBe(false);
    expect(isValidLevel(30)).toBe(false);
  });

  it('a user field named "level" or "time" cannot override the core fields', () => {
    const transport = memoryTransport();
    const logger = new Logger({ transports: [transport] });
    logger.info({ level: 7, time: 'later' }, 'game level up');
    expect(transport.entries).toHaveLength(1);
    expect(transport.entries[0].level).toBe('info');
    expect(typeof transport.entries[0].time).toBe('number');
  });

  it('timestamp: false omits the time field and formatters cope', () => {
    const { logger, last } = jsonLogger({ timestamp: false });
    logger.info('x');
    expect(last()).toEqual({ level: 'info', msg: 'x' });
  });

  it('keeps empty-string messages and non-string primitives', () => {
    const transport = memoryTransport();
    const logger = new Logger({ transports: [transport] });
    logger.info({ a: 1 }, '');
    logger.info(42);
    logger.info(null, 'with msg');
    expect(transport.entries.map((e) => e.msg)).toEqual(['', '42', 'with msg']);
  });

  it('isLevelEnabled / getLevel reflect setLevel', () => {
    const logger = new Logger({ level: 'warn', transports: [] });
    expect(logger.isLevelEnabled('info')).toBe(false);
    logger.setLevel('debug');
    expect(logger.getLevel()).toBe('debug');
    expect(logger.isLevelEnabled('debug')).toBe(true);
  });

  it('pretty: NODE_ENV=development applies to the default console transport', () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'development';
    try {
      const logger = new Logger();
      const transport = (logger as any).shared.transports[0];
      expect(transport.formatter).toBeInstanceOf(PrettyFormatter);
    } finally {
      process.env.NODE_ENV = previous;
    }
  });
});

describe('child loggers share state with their parent', () => {
  it('see the parent withContext() context', () => {
    const { logger, last } = jsonLogger();
    const child = logger.child({ c: 1 });
    logger.withContext({ reqId: 'r1' }, () => child.info('in ctx'));
    expect(last()).toMatchObject({ reqId: 'r1', c: 1 });
  });

  it('share the rate limit (per-request children cannot bypass it)', () => {
    const transport = memoryTransport();
    const logger = new Logger({
      rateLimit: { enabled: true, maxPerSecond: 10 },
      transports: [transport],
    });
    for (let r = 0; r < 100; r++) logger.child({ r }).info('x');
    expect(transport.entries.length).toBeLessThanOrEqual(10);
  });

  it('share metrics and do not start a timer per child', () => {
    const transport = memoryTransport();
    const logger = new Logger({ metrics: { enabled: true }, transports: [transport] });
    const before = (process as any)
      .getActiveResourcesInfo()
      .filter((r: string) => r === 'Timeout').length;
    for (let r = 0; r < 5; r++) logger.child({ r }).info('x');
    logger.info('y');
    const after = (process as any)
      .getActiveResourcesInfo()
      .filter((r: string) => r === 'Timeout').length;
    expect(after).toBe(before);
    expect(logger.getMetrics()!.counts.total).toBe(6);
  });

  it('share the sampler', () => {
    const transport = memoryTransport();
    const logger = new Logger({ sampling: { enabled: true, rate: 0.5 }, transports: [transport] });
    for (let r = 0; r < 100; r++) logger.child({ r }).info('x');
    expect(transport.entries).toHaveLength(50);
  });

  it('keep their own level', () => {
    const transport = memoryTransport();
    const logger = new Logger({ level: 'info', transports: [transport] });
    const child = logger.child({});
    child.setLevel('error');
    child.info('dropped');
    logger.info('kept');
    expect(transport.entries.map((e) => e.msg)).toEqual(['kept']);
  });
});

describe('metrics', () => {
  it('does not discard counters on a timer; onReport receives snapshots', async () => {
    const reports: any[] = [];
    const logger = new Logger({
      metrics: { enabled: true, interval: 20, onReport: (s) => reports.push(s) },
      transports: [memoryTransport()],
    });
    logger.info('a');
    await new Promise((r) => setTimeout(r, 60));
    logger.info('b');
    await logger.close();
    expect(
      reports.reduce((n, s) => n + s.counts.total, 0) + logger.getMetrics()!.counts.total
    ).toBe(2);
  });

  it('without onReport, getMetrics() returns everything logged so far', async () => {
    const logger = new Logger({
      metrics: { enabled: true, interval: 10 },
      transports: [memoryTransport()],
    });
    logger.info('a');
    await new Promise((r) => setTimeout(r, 40));
    expect(logger.getMetrics()!.counts.total).toBe(1);
  });

  it('a throwing onReport does not crash the process', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const logger = new Logger({
      metrics: {
        enabled: true,
        interval: 5,
        onReport: () => {
          throw new Error('report');
        },
      },
      transports: [],
    });
    await new Promise((r) => setTimeout(r, 30));
    await logger.close();
    expect(spy).toHaveBeenCalledWith(
      'hyperlog: metrics onReport callback threw:',
      expect.any(Error)
    );
    spy.mockRestore();
  });

  it('a rejecting async onReport is logged, not left as an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const probe = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', probe);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const failure = new Error('report failed');
      let reported!: () => void;
      const called = new Promise<void>((resolve) => {
        reported = resolve;
      });
      const logger = new Logger({
        metrics: {
          enabled: true,
          interval: 5,
          // eslint-disable-next-line @typescript-eslint/no-misused-promises -- an async callback is what this test covers
          onReport: async () => {
            reported();
            throw failure;
          },
        },
        transports: [],
      });
      await called;
      await logger.close();
      await new Promise((r) => setTimeout(r, 10));
      expect(spy).toHaveBeenCalledWith('hyperlog: metrics onReport callback threw:', failure);
      expect(unhandled).toEqual([]);
    } finally {
      spy.mockRestore();
      process.off('unhandledRejection', probe);
    }
  });

  it('recordLog is O(1): 200k logs within the same second stay fast', () => {
    const m = new MetricsAggregator();
    const start = Date.now();
    for (let i = 0; i < 200000; i++) m.recordLog({ level: 'info', time: 0, duration: i % 100 });
    expect(Date.now() - start).toBeLessThan(2000);
    const snapshot = m.getSnapshot();
    expect(snapshot.counts.total).toBe(200000);
    expect(snapshot.performance.maxDuration).toBe(99);
    expect(snapshot.performance.avgDuration).toBeCloseTo(49.5);
  });

  it('bounds memory for durations and distinct error messages', () => {
    const m = new MetricsAggregator();
    for (let i = 0; i < 20000; i++) {
      m.recordLog({ level: 'error', time: 0, duration: i, err: { name: 'E', message: 'id ' + i } });
    }
    expect((m as any).durations.length).toBe(10000);
    expect((m as any).errorMessages.size).toBe(1000);
    expect(m.toPrometheus()).toContain('hyperlog_duration_milliseconds_count 20000');
  });
});

describe('Sampler', () => {
  it.each([0.1, 0.3, 0.5, 0.7, 0.9])('keeps the configured share of logs (rate %p)', (rate) => {
    const s = new Sampler({ rate });
    let kept = 0;
    for (let i = 0; i < 10000; i++) if (s.shouldSample()) kept++;
    expect(Math.abs(kept - rate * 10000)).toBeLessThanOrEqual(1);
  });

  it('validates the rate', () => {
    expect(() => new Sampler({ rate: NaN })).toThrow();
    expect(() => new Sampler({ rate: 0.5 }).setRate(2)).toThrow();
    const seeded = new Sampler({ rate: 0.5, seed: 0.5 });
    expect(seeded.shouldSample()).toBe(true);
    seeded.reset();
    expect(seeded.shouldSample()).toBe(false);
  });

  it('adaptive sampling is wired into the logger and lowers the rate under load', () => {
    const transport = memoryTransport();
    const logger = new Logger({
      sampling: { enabled: true, rate: 1, adaptive: true, targetPerSecond: 100 },
      transports: [transport],
    });
    const sampler = (logger as any).shared.sampler as AdaptiveSampler;
    expect(sampler).toBeInstanceOf(AdaptiveSampler);
    for (let i = 0; i < 5000; i++) logger.info('x');
    expect(sampler.getRate()).toBeLessThan(0.5);
    expect(transport.entries.length).toBeLessThan(5000);
    expect(sampler.getCurrentThroughput()).toBeGreaterThan(0);
  });

  it('adaptive sampler window stays fast for large bursts', () => {
    const s = new AdaptiveSampler({ rate: 1, targetRate: 1e9 });
    const start = Date.now();
    for (let i = 0; i < 300000; i++) s.shouldSample();
    expect(Date.now() - start).toBeLessThan(2000);
  });
});

describe('AsyncWriteQueue', () => {
  it('processes items enqueued during processing and drains', async () => {
    const queue = new AsyncWriteQueue();
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) queue.enqueue({ data: String(i), size: 1 });
    const done = queue.process(async (item) => {
      seen.push(item.data);
      if (item.data === '0') queue.enqueue({ data: 'late', size: 1 });
    });
    await expect(
      Promise.race([
        done.then(() => 'drained'),
        new Promise((r) => setTimeout(() => r('hung'), 1000)),
      ])
    ).resolves.toBe('drained');
    expect(seen).toEqual(['0', '1', '2', '3', '4', 'late']);
    await expect(queue.drain()).resolves.toBeUndefined();
  });

  it('reports handler errors and keeps going', async () => {
    const errors: unknown[] = [];
    const queue = new AsyncWriteQueue({ onError: (e) => errors.push(e), concurrency: 2 });
    for (let i = 0; i < 4; i++) queue.enqueue({ data: String(i), size: 1 });
    await queue.process(async (item) => {
      if (item.data === '1') throw new Error('bad');
    });
    expect(errors).toHaveLength(1);
    expect(queue.size()).toBe(0);
  });

  it('clear() releases waiters', async () => {
    const queue = new AsyncWriteQueue();
    queue.enqueue({ data: 'x', size: 1 });
    const waiting = queue.drain();
    queue.clear();
    await expect(waiting).resolves.toBeUndefined();
  });
});

describe('middleware', () => {
  it('express: logging the body does not modify req.body', () => {
    const transport = memoryTransport();
    const logger = new Logger({ transports: [transport] });
    const mw = expressLogger({ logger, includeBody: true });
    const body: any = { user: { name: 'a', password: 'hunter2', tokens: ['t'] }, apiKey: 'k' };
    body.user.self = body;
    const req: any = {
      method: 'POST',
      url: '/login',
      path: '/login',
      headers: {},
      query: {},
      socket: {},
      body,
    };
    const res: any = {
      statusCode: 200,
      on() {},
      get() {
        return undefined;
      },
    };
    let seen: any;
    mw(req, res, () => {
      seen = req.body;
    });
    expect(seen.user.password).toBe('hunter2');
    expect(seen.apiKey).toBe('k');
    const logged = transport.entries[0].body;
    expect(logged.user.password).toBe('[REDACTED]');
    expect(logged.apiKey).toBe('[REDACTED]');
    expect(logged.user.self).toBe('[Circular]');
  });

  it('fastify: hooks apply to routes registered on the application (real Fastify)', async () => {
    const transport = memoryTransport();
    const logger = new Logger({ transports: [transport] });
    const app = Fastify();
    app.register(fastifyLogger({ logger, includeBody: true }));
    app.post('/hello', async () => ({ ok: true }));
    app.get('/boom', async () => {
      throw new Error('kaboom');
    });
    await app.inject({ method: 'POST', url: '/hello', payload: { password: 'p', a: 1 } });
    await app.inject({ method: 'GET', url: '/boom' });
    await app.close();
    const msgs = transport.entries.map((e) => e.msg);
    expect(msgs).toEqual([
      'Incoming request',
      'Request completed',
      'Incoming request',
      'Request error',
      'Request completed',
    ]);
    expect(transport.entries[0].body).toEqual({ password: '[REDACTED]', a: 1 });
    expect(transport.entries[3].err!.message).toBe('kaboom');
  });
});

describe('transports', () => {
  it('HTTP: custom headers keep Content-Type, circular entries are delivered, timer does not hold the process', async () => {
    const received: any[] = [];
    const server = createServer((req, res) => {
      let body = '';
      req.on('data', (c) => {
        body += c;
      });
      req.on('end', () => {
        received.push({ headers: req.headers, body: JSON.parse(body) });
        res.end();
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as any).port;
    const transport = new HTTPTransport({
      url: `http://127.0.0.1:${port}/`,
      headers: { Authorization: 'Bearer x' },
      flushInterval: 60000,
    });
    expect((transport as any).flushTimer.hasRef()).toBe(false);
    const circ: any = { a: 1 };
    circ.self = circ;
    const entry: any = { level: 'info', time: 1, msg: 'x', circ };
    transport.write(entry);
    entry.msg = 'mutated later';
    await transport.close();
    await new Promise<void>((r) => server.close(() => r()));
    expect(received).toHaveLength(1);
    expect(received[0].headers['content-type']).toBe('application/json');
    expect(received[0].headers.authorization).toBe('Bearer x');
    expect(received[0].body.logs[0]).toEqual({
      level: 'info',
      time: 1,
      msg: 'x',
      circ: { a: 1, self: '[Circular]' },
    });
  });

  it('HTTP: close() waits for requests already in flight', async () => {
    let requests = 0;
    const server = createServer((_req, res) => {
      setTimeout(() => {
        requests++;
        res.end();
      }, 50);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as any).port;
    const transport = new HTTPTransport({ url: `http://127.0.0.1:${port}/`, batchSize: 1 });
    transport.write({ level: 'info', time: 1, msg: 'x' });
    await transport.close();
    expect(requests).toBe(1);
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('HTTP: rejects invalid URLs up front', () => {
    expect(() => new HTTPTransport({ url: 'not a url' })).toThrow();
    expect(() => new HTTPTransport({ url: 'ftp://example.com/' })).toThrow('http or https');
  });

  it('HTTP: a pending batch is sent on beforeExit', async () => {
    let got = 0;
    const server = createServer((_req, res) => {
      got++;
      res.end();
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const transport = new HTTPTransport({
      url: `http://127.0.0.1:${(server.address() as any).port}/`,
    });
    transport.write({ level: 'info', time: 1, msg: 'x' });
    process.emit('beforeExit', 0);
    await transport.flush();
    expect(got).toBe(1);
    await transport.close();
    await new Promise<void>((r) => server.close(() => r()));
  });

  it('Syslog: socket does not hold the process, facility 0 is honoured, messages stay on one line', async () => {
    const server = createSocket('udp4');
    const messages: string[] = [];
    server.on('message', (m) => messages.push(m.toString()));
    await new Promise<void>((r) => server.bind(0, '127.0.0.1', r));
    const port = server.address().port;
    const t3164 = new SyslogTransport({
      host: '127.0.0.1',
      port,
      facility: SYSLOG_FACILITY.KERN,
      tag: 't',
    });
    expect((t3164 as any).socket.hasRef?.() ?? false).toBe(false);
    t3164.write({ level: 'error', time: 0, msg: 'line1\nFAKE line2' });
    const t5424 = new SyslogTransport({ host: '127.0.0.1', port, rfc3164: false, tag: 't' });
    const circ: any = { n: 1 };
    circ.self = circ;
    t5424.write({
      level: 'info',
      msg: 'm',
      'bad key]': 'v"]',
      circ,
      err: { name: 'E', message: 'x\ny', code: 'C' } as any,
    });
    await new Promise((r) => setTimeout(r, 100));
    await t3164.close();
    await t5424.close();
    server.close();
    expect(messages[0].startsWith('<3>')).toBe(true); // KERN(0) * 8 + error(3)
    expect(messages[0]).toContain('line1\\nFAKE line2');
    expect(messages[1]).toContain('bad_key_="v\\"\\]"');
    expect(messages[1]).toContain('circ="{\\"n\\":1,\\"self\\":\\"[Circular\\]\\"}"');
    expect(messages[1]).toContain('message="x\\ny"');
  });

  it('Stream: close() does not end process.stdout / process.stderr', async () => {
    const t = new StreamTransport({ stream: process.stdout });
    await t.close();
    expect(process.stdout.writableEnded).toBe(false);
    const ended = new MemoryStream();
    ended.end();
    await new StreamTransport({ stream: ended }).close();
  });

  it('Logger.flush/flushSync delegate to transports', async () => {
    const calls: string[] = [];
    const logger = new Logger({
      transports: [
        {
          type: 'a',
          write() {},
          flush: async () => {
            calls.push('flush');
          },
          flushSync: () => {
            calls.push('sync');
          },
        },
        {
          type: 'b',
          write() {},
          flushSync: () => {
            throw new Error('x');
          },
        },
      ],
    });
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logger.flushSync();
    await logger.flush();
    spy.mockRestore();
    expect(calls).toEqual(['sync', 'flush']);
  });
});

describe('default export', () => {
  it('exposes what the README uses as hyperlog.<name>', () => {
    for (const name of [
      'create',
      'Logger',
      'expressLogger',
      'fastifyLogger',
      'ConsoleTransport',
      'FileTransport',
      'HTTPTransport',
      'StreamTransport',
      'SyslogTransport',
      'SYSLOG_FACILITY',
    ]) {
      expect((hyperlog as any)[name]).toBeDefined();
    }
    expect(hyperlog.create({ transports: [] })).toBeInstanceOf(Logger);
  });
});
