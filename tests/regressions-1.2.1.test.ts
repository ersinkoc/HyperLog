// Regression tests for the bugs fixed after 1.2.0. Each test failed against 1.2.0.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Logger, RateLimiter, SafeStringify, type LogEntry, type Transport } from '../src';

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
  it('redacts keys inside Map values and Set elements', () => {
    const { logger, lines } = capture(['authorization', 'users.*.email']);
    logger.info({
      headers: new Map([
        ['authorization', 'Bearer secret'],
        ['accept', 'json'],
      ]),
      users: new Set([{ email: 'a@example.com', id: 1 }]),
    });
    expect(lines[0].headers).toEqual({ authorization: '[REDACTED]', accept: 'json' });
    expect(lines[0].users).toEqual([{ email: '[REDACTED]', id: 1 }]);
  });

  it('applies a path to an object that was already seen under another key', () => {
    const { logger, lines } = capture(['a.secret']);
    const shared = { secret: 'S' };
    logger.info({ b: shared, a: shared });
    expect(lines[0].a).toEqual({ secret: '[REDACTED]' });
    expect(lines[0].b).toEqual({ secret: 'S' });
  });
});

describe('RateLimiter', () => {
  afterEach(() => vi.restoreAllMocks());

  it('refills at maxPerSecond when a token takes less than a millisecond', () => {
    let now = 1_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    for (const maxPerSecond of [700, 1500, 2500]) {
      const limiter = new RateLimiter({ maxPerSecond });
      while (limiter.tryAcquire()) {
        // drain the initial burst
      }
      let granted = 0;
      for (let ms = 0; ms < 1000; ms++) {
        now++;
        for (let i = 0; i < 10; i++) if (limiter.tryAcquire()) granted++;
      }
      expect(Math.abs(granted - maxPerSecond)).toBeLessThanOrEqual(1);
    }
  });
});
