import { request as httpRequest } from 'http';
import { request as httpsRequest } from 'https';
import { URL } from 'url';
import { type Transport, type LogEntry, type LogLevel } from '../core/types';
import { safeStringify } from '../utils/safe-stringify';
import { registerBeforeExitFlush, unregisterBeforeExitFlush } from '../utils/exit-hooks';

export interface HTTPTransportOptions {
  level?: LogLevel;
  url: string;
  method?: 'POST' | 'PUT';
  headers?: Record<string, string>;
  batchSize?: number;
  flushInterval?: number;
  timeout?: number;
  retry?: {
    /** Attempts per batch, including the first one. Values below 1 (or NaN) mean 1. */
    attempts: number;
    delay: number;
    backoff?: number;
  };
}

/** Percent-decodes a URL component, keeping it as-is when it is not valid encoding. */
function decodeComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export class HTTPTransport implements Transport {
  type = 'http';
  level?: LogLevel;
  private options: HTTPTransportOptions;
  private batch: string[] = [];
  private flushTimer?: NodeJS.Timeout;
  private closed: boolean = false;
  private inFlight = new Set<Promise<void>>();

  /**
   * Batches entries and POSTs them as `{"logs": [...]}`.
   *
   * Pending batches are sent when the batch is full, every `flushInterval` ms, on
   * `flush()`/`close()` and when the process is about to exit naturally (event loop
   * empty). They cannot be sent after `process.exit()` or an uncaught exception:
   * `await logger.close()` before exiting explicitly.
   *
   * @throws if `url` is not a valid http(s) URL.
   */
  constructor(options: HTTPTransportOptions) {
    const url = new URL(options.url);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      throw new Error(`HTTPTransport url must use http or https: ${options.url}`);
    }
    this.level = options.level;
    // Credentials in the URL (https://user:pass@host/) become Basic auth, as in a
    // browser or curl, unless an Authorization header is given explicitly.
    const credentials: Record<string, string> = {};
    const hasAuthorization = Object.keys(options.headers ?? {}).some(
      (name) => name.toLowerCase() === 'authorization'
    );
    if ((url.username || url.password) && !hasAuthorization) {
      const user = decodeComponent(url.username);
      const password = decodeComponent(url.password);
      credentials.Authorization = 'Basic ' + Buffer.from(`${user}:${password}`).toString('base64');
    }
    this.options = {
      method: 'POST',
      batchSize: 100,
      flushInterval: 5000,
      timeout: 30000,
      retry: { attempts: 3, delay: 1000, backoff: 2 },
      ...options,
      // User headers are added to (not substituted for) the JSON content type.
      headers: { 'Content-Type': 'application/json', ...credentials, ...options.headers },
    };

    this.startFlushTimer();
    registerBeforeExitFlush(this);
  }

  write(entry: LogEntry): void {
    if (this.closed) return;

    // Serialize now so later mutations of logged objects do not change the entry.
    this.batch.push(safeStringify.stringify(entry));

    if (this.batch.length >= (this.options.batchSize || 100)) {
      // flush() never rejects: sendWithRetry reports failures itself
      void this.flush();
    }
  }

  private startFlushTimer(): void {
    this.flushTimer = setInterval(() => {
      void this.flush();
    }, this.options.flushInterval || 5000);
    // A pending batch is still sent on natural exit (beforeExit), so the timer
    // itself must not keep the process alive.
    this.flushTimer.unref();
  }

  /** Sends the pending batch and waits for every request still in flight. */
  async flush(): Promise<void> {
    if (this.batch.length > 0) {
      const logs = this.batch.splice(0, this.batch.length);
      const sending = this.sendWithRetry(logs).finally(() => {
        this.inFlight.delete(sending);
      });
      this.inFlight.add(sending);
    }
    while (this.inFlight.size > 0) {
      await Promise.all(Array.from(this.inFlight));
    }
  }

  private async sendWithRetry(logs: string[]): Promise<void> {
    const retry = this.options.retry || { attempts: 3, delay: 1000 };
    // A batch is always sent at least once: attempts 0 (or NaN) used to drop it unsent.
    const attempts = retry.attempts >= 1 ? Math.floor(retry.attempts) : 1;
    let lastError: Error | undefined;

    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        await this.send(logs);
        return;
      } catch (err) {
        lastError = err as Error;

        if (attempt < attempts - 1) {
          const delay = retry.delay * Math.pow(retry.backoff || 1, attempt);
          await this.sleep(delay);
        }
      }
    }

    console.error('Failed to send logs after retries:', lastError);
  }

  private async send(logs: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const url = new URL(this.options.url);
      const isHttps = url.protocol === 'https:';
      const request = isHttps ? httpsRequest : httpRequest;

      const data = '{"logs":[' + logs.join(',') + ']}';

      const reqOptions = {
        // URL keeps IPv6 literals in brackets ("[::1]"); http.request wants the bare address.
        hostname: url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: this.options.method || 'POST',
        headers: {
          ...this.options.headers,
          'Content-Length': Buffer.byteLength(data),
        },
        timeout: this.options.timeout || 30000,
      };

      const req = request(reqOptions, (res) => {
        let responseData = '';

        res.on('data', (chunk) => {
          if (responseData.length < 1024) responseData += chunk;
        });

        res.on('end', () => {
          if (res.statusCode && res.statusCode >= 200 && res.statusCode < 300) {
            resolve();
          } else {
            reject(new Error(`HTTP ${res.statusCode}: ${responseData}`));
          }
        });
      });

      req.on('error', reject);
      req.on('timeout', () => {
        req.destroy();
        reject(new Error('Request timeout'));
      });

      req.write(data);
      req.end();
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  async close(): Promise<void> {
    this.closed = true;

    if (this.flushTimer) {
      clearInterval(this.flushTimer);
    }

    await this.flush();
    unregisterBeforeExitFlush(this);
  }
}
