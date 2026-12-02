export interface RateLimiterOptions {
  maxPerSecond: number;
  maxBurst?: number;
  windowMs?: number;
}

export class RateLimiter {
  private maxPerSecond: number;
  private maxBurst: number;
  private windowMs: number;
  private tokens: number;
  private lastRefill: number;
  private dropped: number = 0;

  constructor(options: RateLimiterOptions) {
    this.maxPerSecond = options.maxPerSecond;
    this.maxBurst = options.maxBurst || options.maxPerSecond;
    this.windowMs = options.windowMs || 1000;
    this.tokens = this.maxBurst;
    this.lastRefill = Date.now();
  }

  tryAcquire(): boolean {
    this.refill();

    if (this.tokens >= 1) {
      this.tokens--;
      return true;
    }

    this.dropped++;
    return false;
  }

  private refill(): void {
    const now = Date.now();
    const elapsed = now - this.lastRefill;

    if (elapsed <= 0) return;

    // Refill proportionally to elapsed time, keeping fractions of a token. (Whole
    // tokens with a rounded-down lastRefill advance let the clock stand still when a
    // token takes less than 1 ms, so every call got a token.)
    this.tokens = Math.min(
      this.maxBurst,
      this.tokens + (elapsed / this.windowMs) * this.maxPerSecond
    );
    this.lastRefill = now;
  }

  getDroppedCount(): number {
    return this.dropped;
  }

  resetDroppedCount(): void {
    this.dropped = 0;
  }

  getAvailableTokens(): number {
    this.refill();
    return Math.floor(this.tokens);
  }
}

export class SlidingWindowRateLimiter {
  private maxRequests: number;
  private windowMs: number;
  private requests: number[] = [];
  private dropped: number = 0;

  constructor(options: { maxRequests: number; windowMs: number }) {
    this.maxRequests = options.maxRequests;
    this.windowMs = options.windowMs;
  }

  tryAcquire(): boolean {
    const now = Date.now();
    const cutoff = now - this.windowMs;

    // Remove old requests
    this.requests = this.requests.filter((time) => time > cutoff);

    if (this.requests.length < this.maxRequests) {
      this.requests.push(now);
      return true;
    }

    this.dropped++;
    return false;
  }

  getDroppedCount(): number {
    return this.dropped;
  }

  getCurrentUsage(): number {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    this.requests = this.requests.filter((time) => time > cutoff);
    return this.requests.length;
  }

  getUsagePercentage(): number {
    return (this.getCurrentUsage() / this.maxRequests) * 100;
  }
}
