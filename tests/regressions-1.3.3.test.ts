// Regression tests for the bugs fixed after 1.3.2. Each test failed against 1.3.2.
import { createSocket } from 'dgram';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { once } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ConsoleTransport,
  CSVFormatter,
  HTTPTransport,
  Logger,
  LogfmtFormatter,
  PrettyFormatter,
  SyslogTransport,
} from '../src';
import { runCli } from '../src/cli/cli';

describe('a non-Error `err` (thrown string or number)', () => {
  const entry = { level: 'error' as const, err: 'connection refused' };

  it('LogfmtFormatter writes it as `error=`', () => {
    expect(new LogfmtFormatter().format(entry as never)).toBe(
      'level=error error="connection refused"'
    );
    expect(new LogfmtFormatter().format({ level: 'error', err: 404 } as never)).toBe(
      'level=error error=404'
    );
  });

  it('CSVFormatter writes it in the err column', () => {
    const csv = new CSVFormatter({ fields: ['level', 'err'], includeHeader: false });
    expect(csv.format(entry as never)).toBe('error,connection refused');
  });

  it('SyslogTransport (RFC 5424 and RFC 3164) sends it as the message', async () => {
    const rx = createSocket('udp4');
    rx.bind(0, '127.0.0.1');
    await once(rx, 'listening');
    const port = rx.address().port;
    try {
      for (const rfc3164 of [false, true]) {
        const logger = new Logger({
          transports: [new SyslogTransport({ rfc3164, host: '127.0.0.1', port })],
        });
        const received = once(rx, 'message');
        logger.error({ err: 'connection refused' });
        const [msg] = (await received) as [Buffer];
        await logger.close();
        expect(msg.toString()).toMatch(/[\]:] connection refused$/);
        if (!rfc3164) expect(msg.toString()).toContain('message="connection refused"');
      }
    } finally {
      rx.close();
    }
  });

  describe('CLI', () => {
    let dir: string;
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    it('convert --to logfmt and analyze keep the value', async () => {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperlog-reg-'));
      const file = path.join(dir, 'app.log');
      fs.writeFileSync(file, JSON.stringify(entry) + '\n{"level":"info","msg":"after"}\n');
      const out: string[] = [];
      const io = { out: (l: string) => out.push(l), err: (l: string) => out.push(l) };
      expect(await runCli(['convert', file, '--to', 'logfmt'], io)).toBe(0);
      expect(out).toEqual(['level=error error="connection refused"', 'level=info msg=after']);
      out.length = 0;
      expect(await runCli(['analyze', file], io)).toBe(0);
      expect(out).toContain('  1x Error: connection refused');
    });
  });
});

describe('HTTPTransport retry.attempts', () => {
  it('sends a batch once when attempts is 0 or NaN (it was dropped unsent)', async () => {
    let requests = 0;
    const server = createServer((req, res) => {
      requests++;
      req.resume();
      req.on('end', () => res.end('ok'));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    try {
      for (const attempts of [0, NaN]) {
        const transport = new HTTPTransport({
          url: `http://127.0.0.1:${port}/`,
          retry: { attempts, delay: 0 },
        });
        transport.write({ level: 'info', msg: 'hello' });
        await transport.close();
      }
      expect(requests).toBe(2);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('hyperlog extract date-only bounds', () => {
  let dir: string;
  afterEach(() => {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  });

  async function extract(from: string, to: string): Promise<string[]> {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperlog-extract-'));
    const file = path.join(dir, 'app.log');
    const times = [
      '2023-12-31T23:59:59.999Z',
      '2024-01-01T00:00:00.000Z',
      '2024-01-31T00:00:00.000Z',
      '2024-01-31T12:00:00.000Z',
      '2024-01-31T23:59:59.999Z',
      '2024-02-01T00:00:00.000Z',
    ];
    fs.writeFileSync(file, times.map((time) => JSON.stringify({ time, msg: time })).join('\n'));
    const out: string[] = [];
    const code = await runCli(['extract', file, '--from', from, '--to', to], {
      out: (line) => out.push(line),
      err: () => {},
    });
    expect(code).toBe(0);
    return out.map((line) => (JSON.parse(line) as { msg: string }).msg);
  }

  it('a date-only --to includes that whole day (UTC); --from starts at midnight', async () => {
    expect(await extract('2024-01-01', '2024-01-31')).toEqual([
      '2024-01-01T00:00:00.000Z',
      '2024-01-31T00:00:00.000Z',
      '2024-01-31T12:00:00.000Z',
      '2024-01-31T23:59:59.999Z',
    ]);
  });

  it('bounds with a time part are used as given', async () => {
    expect(await extract('2024-01-01T00:00:00.000Z', '2024-01-31T12:00:00.000Z')).toEqual([
      '2024-01-01T00:00:00.000Z',
      '2024-01-31T00:00:00.000Z',
      '2024-01-31T12:00:00.000Z',
    ]);
  });
});

describe('formatter and transport options passed as undefined keep their defaults', () => {
  const entry = { level: 'info', time: 0, msg: 'hi', pid: 1, hostname: 'h' } as never;

  it('CSVFormatter: fields / includeHeader undefined', () => {
    expect(new CSVFormatter({ fields: undefined, includeHeader: undefined }).format(entry)).toBe(
      'time,level,name,hostname,pid,msg\n0,info,,h,1,hi'
    );
  });

  it('PrettyFormatter and ConsoleTransport: timestamp / colors undefined', () => {
    const expected = new PrettyFormatter().format(entry);
    expect(expected).toContain('1970-01-01T00:00:00.000Z');
    expect(new PrettyFormatter({ timestamp: undefined, colors: undefined }).format(entry)).toBe(
      expected
    );
    let out = '';
    const stream = { write: (s: string) => ((out += s), true) } as unknown as NodeJS.WriteStream;
    new ConsoleTransport({ pretty: true, stream, timestamp: undefined, colors: undefined }).write(
      entry
    );
    expect(out).toBe(expected + '\n');
  });

  it('SyslogTransport: host / port / tag / rfc3164 undefined send RFC 3164 to localhost:514', async () => {
    const transport = new SyslogTransport({
      host: undefined,
      port: undefined,
      tag: undefined,
      rfc3164: undefined,
    });
    const sent: { msg: string; port: unknown; host: unknown }[] = [];
    type Send = (buffer: Buffer, port: unknown, host: unknown) => void;
    const socket = (transport as unknown as { socket: { send: Send } }).socket;
    socket.send = (buffer, port, host) => {
      sent.push({ msg: buffer.toString(), port, host });
    };
    transport.write(entry);
    await transport.close();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ port: 514, host: 'localhost' });
    expect(sent[0]?.msg).toMatch(
      /^<\d+>[A-Z][a-z]{2} [ \d]\d \d\d:\d\d:\d\d \S+ hyperlog\[1\]: hi$/
    );
  });
});
