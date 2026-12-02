// Regression tests for the bugs fixed after 1.2.1. Each test failed against 1.2.1.
import { createServer, type IncomingHttpHeaders } from 'http';
import type { AddressInfo } from 'net';
import { describe, expect, it } from 'vitest';
import { HTTPTransport, Logger, SafeStringify, type LogEntry, type Transport } from '../src';

function capture(redact: string[]): { logger: Logger; lines: Record<string, unknown>[] } {
  const lines: Record<string, unknown>[] = [];
  const stringify = new SafeStringify();
  const transport: Transport = {
    type: 'memory',
    write(entry: LogEntry) {
      lines.push(JSON.parse(stringify.stringify(entry)) as Record<string, unknown>);
    },
  };
  return { logger: new Logger({ redact, transports: [transport], timestamp: false }), lines };
}

describe('redaction', () => {
  it('redacts what toJSON() returns', () => {
    const { logger, lines } = capture(['password']);
    const account = { id: 1, toJSON: () => ({ id: 1, password: 'secret' }) };
    logger.info({ account });
    expect(lines[0].account).toEqual({ id: 1, password: '[REDACTED]' });
  });

  it('reports a throwing toJSON() in place', () => {
    const { logger, lines } = capture(['password']);
    logger.info({
      broken: {
        toJSON() {
          throw new Error('nope');
        },
      },
    });
    expect(lines[0].broken).toBe('[toJSON threw: nope]');
  });

  it('matches keys and path segments regardless of case', () => {
    const { logger, lines } = capture(['authorization', 'user.apiKey']);
    logger.info({ headers: { Authorization: 'Bearer x' }, User: { APIKEY: 'k' } });
    expect(lines[0].headers).toEqual({ Authorization: '[REDACTED]' });
    expect(lines[0].User).toEqual({ APIKEY: '[REDACTED]' });
  });
});

describe('HTTPTransport', () => {
  async function listen(
    host: string
  ): Promise<{ port: number; headers: IncomingHttpHeaders[]; close(): Promise<void> }> {
    const headers: IncomingHttpHeaders[] = [];
    const server = createServer((req, res) => {
      headers.push(req.headers);
      req.resume();
      req.on('end', () => res.end('ok'));
    });
    await new Promise<void>((resolve) => server.listen(0, host, resolve));
    return {
      port: (server.address() as AddressInfo).port,
      headers,
      close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    };
  }

  async function send(url: string, headers?: Record<string, string>): Promise<void> {
    const transport = new HTTPTransport({ url, headers, retry: { attempts: 1, delay: 1 } });
    transport.write({ level: 'info', msg: 'x' });
    await transport.close();
  }

  it('reaches an IPv6 host', async () => {
    const server = await listen('::1');
    await send(`http://[::1]:${server.port}/`);
    await server.close();
    expect(server.headers).toHaveLength(1);
  });

  it('sends URL credentials as Basic auth', async () => {
    const server = await listen('127.0.0.1');
    await send(`http://us%40er:p%3Ass@127.0.0.1:${server.port}/`);
    await server.close();
    expect(server.headers[0].authorization).toBe(
      'Basic ' + Buffer.from('us@er:p:ss').toString('base64')
    );
  });

  it('keeps an explicit Authorization header and undecodable credentials as written', async () => {
    const server = await listen('127.0.0.1');
    await send(`http://u:p@127.0.0.1:${server.port}/`, { authorization: 'Bearer t' });
    await send(`http://%zz:x@127.0.0.1:${server.port}/`);
    await server.close();
    expect(server.headers.map((h) => h.authorization)).toEqual([
      'Bearer t',
      'Basic ' + Buffer.from('%zz:x').toString('base64'),
    ]);
  });
});
