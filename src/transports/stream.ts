import { type Writable } from 'stream';
import { type Transport, type LogEntry, type LogLevel } from '../core/types';
import { JSONFormatter } from '../formatters/json';

export interface StreamTransportOptions {
  level?: LogLevel;
  stream: NodeJS.WritableStream | Writable;
  format?: 'json' | ((entry: LogEntry) => string);
}

export class StreamTransport implements Transport {
  type = 'stream';
  level?: LogLevel;
  private stream: NodeJS.WritableStream | Writable;
  private formatter: JSONFormatter;
  private formatFunc?: (entry: LogEntry) => string;
  private onStreamError = (err: Error): void => {
    console.error('Stream write error:', err);
  };

  constructor(options: StreamTransportOptions) {
    this.level = options.level;
    this.stream = options.stream;

    if (typeof options.format === 'function') {
      this.formatFunc = options.format;
    }

    this.formatter = new JSONFormatter();

    // Handle stream errors
    if (this.stream && typeof this.stream.on === 'function') {
      this.stream.on('error', this.onStreamError);
    }
  }

  write(entry: LogEntry): void {
    try {
      const formatted = this.formatFunc ? this.formatFunc(entry) : this.formatter.format(entry);

      this.stream.write(formatted + '\n', (err) => {
        if (err) {
          console.error('Stream write error:', err);
        }
      });
    } catch (err) {
      console.error('Stream write error:', err);
    }
  }

  /**
   * Ends the stream and waits until it has finished. `process.stdout` and
   * `process.stderr` are never ended (Node.js does not allow closing them).
   */
  close(): Promise<void> {
    return new Promise((resolve) => {
      const stream = this.stream as Writable;
      if (stream === (process.stdout as unknown) || stream === (process.stderr as unknown)) {
        // The stream outlives the transport: drop the listener the constructor added.
        stream.removeListener('error', this.onStreamError);
        resolve();
      } else if (stream.writableFinished || stream.destroyed) {
        resolve();
      } else if (typeof stream.end === 'function') {
        stream.once('error', () => resolve());
        stream.end(() => resolve());
      } else {
        resolve();
      }
    });
  }
}
