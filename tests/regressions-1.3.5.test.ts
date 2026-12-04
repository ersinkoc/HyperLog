// Regression tests for errors thrown by user callbacks (fixed after 1.3.4). Each test failed against 1.3.4.
import { EventEmitter } from 'events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AsyncWriteQueue, Logger } from '../src';
import { expressLogger } from '../src/middleware/express';
import { fastifyLogger } from '../src/middleware/fastify';
import type { LogEntry } from '../src/core/types';

afterEach(() => {
  vi.restoreAllMocks();
});

function memoryLogger(): { logger: Logger; entries: LogEntry[] } {
  const entries: LogEntry[] = [];
  const logger = new Logger({
    transports: [{ type: 'memory', write: (e) => void entries.push(e) }],
  });
  return { logger, entries };
}

describe('customProps that throws', () => {
  const customProps = (): Record<string, unknown> => {
    throw new Error('props failed');
  };

  it('express: is reported and the request is still logged (no throw from the finish event)', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { logger, entries } = memoryLogger();
    const res = Object.assign(new EventEmitter(), { statusCode: 200, get: () => undefined });
    const req = {
      method: 'GET',
      url: '/x',
      path: '/x',
      ip: '1',
      headers: {},
      query: {},
      socket: {},
    };
    expressLogger({ logger, customProps })(req, res as never, () => undefined);

    expect(() => res.emit('finish')).not.toThrow();
    expect(entries.map((e) => e.msg)).toEqual(['Incoming request', 'Request completed']);
    expect(consoleError).toHaveBeenCalledWith(
      'hyperlog: customProps callback threw:',
      expect.objectContaining({ message: 'props failed' })
    );
  });

  it('fastify: is reported and the request is still logged (onResponse does not reject)', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { logger, entries } = memoryLogger();
    const hooks: Record<string, (...args: unknown[]) => Promise<void>> = {};
    await fastifyLogger({ logger, customProps })({
      addHook: (name: string, hook: (...args: unknown[]) => Promise<void>) => {
        hooks[name] = hook;
      },
    } as never);
    const request = { headers: {}, method: 'GET', url: '/x', ip: '1', hostname: 'h' };
    const reply = { statusCode: 200, header: () => undefined, getHeader: () => undefined };
    await hooks.onRequest(request, reply);
    await hooks.preHandler(request, reply);

    await expect(hooks.onResponse(request, reply)).resolves.toBeUndefined();
    expect(entries.map((e) => e.msg)).toEqual(['Incoming request', 'Request completed']);
    expect(consoleError).toHaveBeenCalledWith(
      'hyperlog: customProps callback threw:',
      expect.objectContaining({ message: 'props failed' })
    );
  });
});

describe('AsyncWriteQueue onError that throws', () => {
  it('is logged instead of becoming an unhandled rejection', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const unhandled: unknown[] = [];
    const probe = (reason: unknown): void => void unhandled.push(reason);
    process.on('unhandledRejection', probe);
    try {
      const queue = new AsyncWriteQueue({
        onError: () => {
          throw new Error('onError broke');
        },
      });
      queue.enqueue({ data: 'a', size: 1 });
      await queue.process(() => Promise.reject(new Error('write failed')));
      await new Promise((resolve) => setImmediate(resolve));
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
      expect(consoleError).toHaveBeenCalledWith(
        'hyperlog: AsyncWriteQueue onError callback threw:',
        expect.objectContaining({ message: 'onError broke' })
      );
    } finally {
      process.off('unhandledRejection', probe);
    }
  });
});

describe('Logger.close() with a failing transport', () => {
  it('closes the other transports, then rejects with the first error', async () => {
    const closed: string[] = [];
    const logger = new Logger({
      transports: [
        {
          type: 'broken',
          write: () => undefined,
          close: () => {
            throw new Error('close failed');
          },
        },
        { type: 'file', write: () => undefined, close: async () => void closed.push('file') },
      ],
    });

    await expect(logger.close()).rejects.toThrow('close failed');
    expect(closed).toEqual(['file']);
  });
});
