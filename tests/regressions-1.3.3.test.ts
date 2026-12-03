// Regression tests for the bugs fixed after 1.3.2. Each test failed against 1.3.2.
import { createSocket } from 'dgram';
import { createServer } from 'http';
import type { AddressInfo } from 'net';
import { once } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { CSVFormatter, HTTPTransport, Logger, LogfmtFormatter, SyslogTransport } from '../src';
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
