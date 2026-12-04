import type { Logger } from '../core/logger';
import { sanitizeBody } from './sanitize-body';
import type { FastifyRequest, FastifyReply, FastifyInstance } from '../types/fastify';

/** What the hooks attach to the request and reply. */
type LoggedRequest = FastifyRequest & { requestId?: string; log?: Logger };
type LoggedReply = FastifyReply & { startTime?: number; logger?: Logger };

export interface FastifyLoggerOptions {
  logger?: Logger;
  excludePaths?: string[];
  includeBody?: boolean;
  includeQuery?: boolean;
  includeHeaders?: string[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 1.x public type: Record<string, any> also accepts interface-typed objects
  customProps?: (req: FastifyRequest, reply: FastifyReply) => Record<string, any>;
}

export function fastifyLogger(options: FastifyLoggerOptions = {}) {
  const {
    logger,
    excludePaths = [],
    includeBody = false,
    includeQuery = true,
    includeHeaders = [],
    customProps,
  } = options;

  if (!logger) {
    throw new Error('Logger instance required');
  }

  // eslint-disable-next-line @typescript-eslint/require-await -- Fastify treats a non-async plugin as callback-style (it would wait for a `done` argument)
  const plugin = async function hyperlogFastify(fastify: FastifyInstance) {
    // Add request ID generation
    // eslint-disable-next-line @typescript-eslint/require-await -- Fastify treats a non-async hook as callback-style (it would wait for a `done` argument)
    fastify.addHook('onRequest', async (request, reply) => {
      const requestId =
        (request.headers['x-request-id'] as string) ||
        (request.headers['x-correlation-id'] as string) ||
        generateRequestId();

      (request as LoggedRequest).requestId = requestId;
      reply.header('x-request-id', requestId);
    });

    // Main logging hook
    // eslint-disable-next-line @typescript-eslint/require-await -- Fastify treats a non-async hook as callback-style (it would wait for a `done` argument)
    fastify.addHook('preHandler', async (request, reply) => {
      // Skip excluded paths
      if (excludePaths.some((path) => request.url.startsWith(path))) {
        return;
      }

      const startTime = Date.now();
      const requestId = (request as LoggedRequest).requestId;

      // Create request logger with context
      const requestLogger = logger.child({
        requestId,
        method: request.method,
        url: request.url,
        ip: request.ip,
        hostname: request.hostname,
        userAgent: request.headers['user-agent'],
      });

      // Attach logger to request
      (request as LoggedRequest).log = requestLogger;

      // Log request
      const requestData: Record<string, unknown> = {
        method: request.method,
        url: request.url,
        ip: request.ip,
      };

      if (includeQuery && request.query && Object.keys(request.query as object).length > 0) {
        requestData.query = request.query;
      }

      if (includeBody && request.body) {
        requestData.body = sanitizeBody(request.body);
      }

      if (includeHeaders.length > 0) {
        requestData.headers = {};
        includeHeaders.forEach((header) => {
          const value = request.headers[header.toLowerCase()];
          if (value) {
            (requestData.headers as Record<string, string | string[]>)[header] = value;
          }
        });
      }

      requestLogger.info(requestData, 'Incoming request');

      // Store start time and logger for response hook
      (reply as LoggedReply).startTime = startTime;
      (reply as LoggedReply).logger = requestLogger;
    });

    // Response logging hook
    // eslint-disable-next-line @typescript-eslint/require-await -- Fastify treats a non-async hook as callback-style (it would wait for a `done` argument)
    fastify.addHook('onResponse', async (request, reply) => {
      const requestLogger = (reply as LoggedReply).logger;
      const startTime = (reply as LoggedReply).startTime;

      if (!requestLogger || !startTime) {
        return;
      }

      const duration = Date.now() - startTime;
      const responseData: Record<string, unknown> = {
        statusCode: reply.statusCode,
        duration,
      };

      const contentLength = reply.getHeader('content-length');
      if (contentLength) {
        responseData.contentLength = contentLength;
      }

      if (customProps) {
        // Nobody awaits this hook: a failing customProps is reported and the
        // request is still logged, without the custom properties.
        try {
          Object.assign(responseData, customProps(request, reply));
        } catch (err) {
          console.error('hyperlog: customProps callback threw:', err);
        }
      }

      const level = reply.statusCode >= 500 ? 'error' : reply.statusCode >= 400 ? 'warn' : 'info';

      requestLogger[level](responseData, 'Request completed');
    });

    // Error handling
    // eslint-disable-next-line @typescript-eslint/require-await -- Fastify treats a non-async hook as callback-style (it would wait for a `done` argument)
    fastify.addHook('onError', async (request, reply, error) => {
      // Fastify always sets request.log to its own logger, so use the one stored by
      // the preHandler hook (absent when the error happened before it ran).
      const requestLogger = (reply as LoggedReply).logger || logger;
      requestLogger.error(
        {
          err: error,
          statusCode: reply.statusCode,
        },
        'Request error'
      );
    });
  };

  // Equivalent of wrapping with `fastify-plugin`: without this, Fastify encapsulates
  // the hooks inside the plugin's own context and routes registered on the
  // application are never logged.
  (plugin as unknown as Record<symbol, unknown>)[Symbol.for('skip-override')] = true;
  (plugin as unknown as Record<symbol, unknown>)[Symbol.for('fastify.display-name')] =
    '@oxog/hyperlog';
  return plugin;
}

function generateRequestId(): string {
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 11)}`;
}
