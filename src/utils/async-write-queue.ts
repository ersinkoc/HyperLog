export interface QueueItem {
  data: string;
  size: number;
}

export interface AsyncWriteQueueOptions {
  highWaterMark?: number;
  concurrency?: number;
  /** Receives errors thrown by the `process()` handler. Default: console.error. */
  onError?: (err: unknown) => void;
}

export class AsyncWriteQueue {
  private queue: QueueItem[] = [];
  private processing: boolean = false;
  private highWaterMark: number;
  private concurrency: number;
  private activeCount: number = 0;
  private drainCallbacks: (() => void)[] = [];
  private onError: (err: unknown) => void;

  constructor(options: AsyncWriteQueueOptions = {}) {
    this.highWaterMark = options.highWaterMark || 1000;
    this.concurrency = options.concurrency || 1;
    this.onError = options.onError || ((err) => console.error('Queue processing error:', err));
  }

  enqueue(item: QueueItem): boolean {
    this.queue.push(item);
    return this.queue.length < this.highWaterMark;
  }

  /**
   * Processes queued items with `handler` (at most `concurrency` at a time) until the
   * queue is empty, including items enqueued while processing. Resolves when the
   * queue has drained. Handler errors are reported to `onError` (default:
   * console.error) and do not stop processing.
   */
  async process(handler: (item: QueueItem) => Promise<void>): Promise<void> {
    if (!this.processing) {
      this.processing = true;
      this.pump(handler);
    }
    await this.drain();
  }

  private pump(handler: (item: QueueItem) => Promise<void>): void {
    while (this.queue.length > 0 && this.activeCount < this.concurrency) {
      const item = this.queue.shift()!;
      this.activeCount++;
      Promise.resolve()
        .then(() => handler(item))
        .catch((err) => this.reportError(err))
        .finally(() => {
          this.activeCount--;
          if (this.queue.length > 0) {
            this.pump(handler);
          } else if (this.activeCount === 0) {
            this.processing = false;
            this.notifyDrain();
          }
        });
    }
    if (this.queue.length === 0 && this.activeCount === 0) {
      this.processing = false;
      this.notifyDrain();
    }
  }

  /** Passes a handler error to onError; an onError that throws is logged, never left unhandled. */
  private reportError(err: unknown): void {
    try {
      this.onError(err);
    } catch (onErrorFailure) {
      console.error('hyperlog: AsyncWriteQueue onError callback threw:', onErrorFailure);
    }
  }

  async drain(): Promise<void> {
    if (this.queue.length === 0 && this.activeCount === 0) {
      return;
    }

    return new Promise((resolve) => {
      this.drainCallbacks.push(resolve);
    });
  }

  private notifyDrain(): void {
    const callbacks = this.drainCallbacks.slice();
    this.drainCallbacks = [];
    callbacks.forEach((cb) => cb());
  }

  size(): number {
    return this.queue.length;
  }

  clear(): void {
    this.queue = [];
    if (this.activeCount === 0) {
      this.processing = false;
      this.notifyDrain();
    }
  }
}
