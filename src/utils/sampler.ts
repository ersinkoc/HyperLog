export interface SamplerOptions {
  rate: number; // Sampling rate between 0 and 1
  seed?: number; // Optional seed for deterministic sampling
}

function assertRate(rate: number): void {
  if (typeof rate !== 'number' || !(rate >= 0 && rate <= 1)) {
    throw new Error('Sampling rate must be between 0 and 1');
  }
}

/**
 * Deterministic sampler: keeps exactly `rate` of the calls over time (e.g. 7 of every
 * 10 calls for rate 0.7), spread evenly.
 */
export class Sampler {
  private rate: number;
  private accumulator: number;

  constructor(options: SamplerOptions) {
    assertRate(options.rate);
    this.rate = options.rate;
    // The seed only shifts which calls of each cycle are kept.
    this.accumulator = options.seed !== undefined ? Math.abs(options.seed) % 1 : 0;
  }

  shouldSample(): boolean {
    if (this.rate >= 1) return true;
    if (this.rate <= 0) return false;

    this.accumulator += this.rate;
    if (this.accumulator >= 1) {
      this.accumulator -= 1;
      return true;
    }
    return false;
  }

  reset(): void {
    this.accumulator = 0;
  }

  getRate(): number {
    return this.rate;
  }

  setRate(rate: number): void {
    assertRate(rate);
    this.rate = rate;
  }
}

export class AdaptiveSampler extends Sampler {
  private window: number[] = [];
  private head: number = 0;
  private windowSize: number;
  private targetRate: number;
  private minRate: number;
  private maxRate: number;

  constructor(
    options: SamplerOptions & {
      windowSize?: number;
      targetRate?: number;
      minRate?: number;
      maxRate?: number;
    }
  ) {
    super(options);
    this.windowSize = options.windowSize || 1000;
    this.targetRate = options.targetRate || 1000; // logs per second
    this.minRate = options.minRate || 0.001;
    this.maxRate = options.maxRate || 1;
  }

  override shouldSample(): boolean {
    const now = Date.now();
    this.window.push(now);

    // Remove old entries outside the 1 second window (amortised O(1))
    const cutoff = now - 1000;
    while (this.head < this.window.length && this.window[this.head]! < cutoff) {
      this.head++;
    }
    if (this.head > 1024 && this.head * 2 > this.window.length) {
      this.window = this.window.slice(this.head);
      this.head = 0;
    }
    const inWindow = this.window.length - this.head;

    // Adjust rate based on current throughput
    if (inWindow > this.targetRate) {
      // Too many logs, decrease sampling rate
      this.setRate(Math.max(this.minRate, this.getRate() * 0.9));
    } else if (inWindow < this.targetRate * 0.8) {
      // Too few logs, increase sampling rate
      this.setRate(Math.min(this.maxRate, this.getRate() * 1.1));
    }

    return super.shouldSample();
  }

  getCurrentThroughput(): number {
    const now = Date.now();
    const cutoff = now - 1000;
    let count = 0;
    for (let i = this.window.length - 1; i >= this.head && this.window[i]! >= cutoff; i--) count++;
    return count;
  }
}
