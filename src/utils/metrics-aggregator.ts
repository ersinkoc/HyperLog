import { type LogEntry, type LogLevel } from '../core/types';

export interface MetricsSnapshot {
  timestamp: number;
  duration: number;
  counts: {
    total: number;
    byLevel: Record<LogLevel, number>;
    errors: number;
    dropped: number;
  };
  performance: {
    avgDuration?: number;
    p50Duration?: number;
    p95Duration?: number;
    p99Duration?: number;
    maxDuration?: number;
  };
  topErrors: Array<{
    message: string;
    count: number;
    lastSeen: number;
  }>;
  throughput: {
    current: number;
    avg: number;
    max: number;
  };
}

/** Duration samples kept between snapshots (the most recent ones). */
const MAX_DURATION_SAMPLES = 10000;
/** Distinct error messages tracked between snapshots. */
const MAX_ERROR_KEYS = 1000;

export class MetricsAggregator {
  private startTime: number;
  private counts: Record<LogLevel, number> = {
    trace: 0,
    debug: 0,
    info: 0,
    warn: 0,
    error: 0,
    fatal: 0,
  };
  private totalCount: number = 0;
  private errorCount: number = 0;
  private droppedCount: number = 0;
  private durations: number[] = [];
  private errorMessages: Map<string, { count: number; lastSeen: number }> = new Map();
  private durationsSum: number = 0;
  private durationsCount: number = 0;
  private durationsNext: number = 0;
  private durationsMax: number = -Infinity;
  private throughputWindow: number[] = [];
  private throughputHead: number = 0;
  private maxThroughput: number = 0;

  constructor() {
    this.startTime = Date.now();
  }

  recordLog(entry: LogEntry): void {
    this.totalCount++;
    this.counts[entry.level]++;

    if (entry.level === 'error' || entry.level === 'fatal') {
      this.errorCount++;

      if (entry.err?.message) {
        const errorKey = `${entry.err.name || 'Error'}: ${entry.err.message}`;
        const existing = this.errorMessages.get(errorKey);
        if (existing) {
          existing.count++;
          existing.lastSeen = Date.now();
        } else if (this.errorMessages.size < MAX_ERROR_KEYS) {
          this.errorMessages.set(errorKey, { count: 1, lastSeen: Date.now() });
        }
      }
    }

    if (typeof entry.duration === 'number' && Number.isFinite(entry.duration)) {
      this.durationsSum += entry.duration;
      this.durationsCount++;
      if (entry.duration > this.durationsMax) this.durationsMax = entry.duration;
      if (this.durations.length < MAX_DURATION_SAMPLES) {
        this.durations.push(entry.duration);
      } else {
        this.durations[this.durationsNext] = entry.duration;
        this.durationsNext = (this.durationsNext + 1) % MAX_DURATION_SAMPLES;
      }
    }

    // Track throughput over a sliding 1 second window (amortised O(1) per log)
    const now = Date.now();
    this.throughputWindow.push(now);
    const current = this.currentThroughput(now);
    if (current > this.maxThroughput) {
      this.maxThroughput = current;
    }
  }

  private currentThroughput(now: number): number {
    const cutoff = now - 1000;
    const window = this.throughputWindow;
    while (this.throughputHead < window.length && window[this.throughputHead]! <= cutoff) {
      this.throughputHead++;
    }
    if (this.throughputHead > 1024 && this.throughputHead * 2 > window.length) {
      this.throughputWindow = window.slice(this.throughputHead);
      this.throughputHead = 0;
    }
    return this.throughputWindow.length - this.throughputHead;
  }

  recordDropped(): void {
    this.droppedCount++;
  }

  getSnapshot(): MetricsSnapshot {
    const now = Date.now();
    const duration = now - this.startTime;

    // Calculate performance metrics
    const sortedDurations = [...this.durations].sort((a, b) => a - b);
    const performance: MetricsSnapshot['performance'] = {};

    if (sortedDurations.length > 0) {
      performance.avgDuration = this.durationsSum / this.durationsCount;
      performance.p50Duration = this.percentile(sortedDurations, 0.5);
      performance.p95Duration = this.percentile(sortedDurations, 0.95);
      performance.p99Duration = this.percentile(sortedDurations, 0.99);
      performance.maxDuration = this.durationsMax;
    }

    // Get top errors
    const topErrors = Array.from(this.errorMessages.entries())
      .map(([message, data]) => ({ message, ...data }))
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    // Calculate throughput
    const avgThroughput = this.totalCount / (duration / 1000);

    const snapshot = {
      timestamp: now,
      duration,
      counts: {
        total: this.totalCount,
        byLevel: { ...this.counts },
        errors: this.errorCount,
        dropped: this.droppedCount,
      },
      performance,
      topErrors,
      throughput: {
        current: this.currentThroughput(now),
        avg: Math.round(avgThroughput),
        max: this.maxThroughput,
      },
    };

    // Reset metrics after snapshot
    this.reset();

    return snapshot;
  }

  reset(): void {
    this.startTime = Date.now();
    this.counts = {
      trace: 0,
      debug: 0,
      info: 0,
      warn: 0,
      error: 0,
      fatal: 0,
    };
    this.totalCount = 0;
    this.errorCount = 0;
    this.droppedCount = 0;
    this.durations = [];
    this.durationsSum = 0;
    this.durationsCount = 0;
    this.durationsNext = 0;
    this.durationsMax = -Infinity;
    this.errorMessages.clear();
    this.throughputWindow = [];
    this.throughputHead = 0;
    this.maxThroughput = 0;
  }

  private percentile(sorted: number[], p: number): number {
    const index = Math.ceil(sorted.length * p) - 1;
    return sorted[Math.max(0, index)]!;
  }

  // Export metrics in Prometheus format
  toPrometheus(prefix: string = 'hyperlog'): string {
    // Save durations before getSnapshot resets them
    const durationsSum = this.durationsSum;
    const durationsCount = this.durationsCount;

    const snapshot = this.getSnapshot();
    const lines: string[] = [];

    // Log counts
    lines.push(`# HELP ${prefix}_logs_total Total number of logs`);
    lines.push(`# TYPE ${prefix}_logs_total counter`);
    lines.push(`${prefix}_logs_total ${snapshot.counts.total}`);

    // By level
    lines.push(`# HELP ${prefix}_logs_by_level_total Number of logs by level`);
    lines.push(`# TYPE ${prefix}_logs_by_level_total counter`);
    for (const [level, count] of Object.entries(snapshot.counts.byLevel)) {
      lines.push(`${prefix}_logs_by_level_total{level="${level}"} ${count}`);
    }

    // Errors
    lines.push(`# HELP ${prefix}_errors_total Total number of errors`);
    lines.push(`# TYPE ${prefix}_errors_total counter`);
    lines.push(`${prefix}_errors_total ${snapshot.counts.errors}`);

    // Dropped
    lines.push(`# HELP ${prefix}_dropped_total Total number of dropped logs`);
    lines.push(`# TYPE ${prefix}_dropped_total counter`);
    lines.push(`${prefix}_dropped_total ${snapshot.counts.dropped}`);

    // Performance metrics
    if (snapshot.performance.avgDuration !== undefined) {
      lines.push(`# HELP ${prefix}_duration_milliseconds Log operation duration`);
      lines.push(`# TYPE ${prefix}_duration_milliseconds summary`);
      lines.push(
        `${prefix}_duration_milliseconds{quantile="0.5"} ${snapshot.performance.p50Duration}`
      );
      lines.push(
        `${prefix}_duration_milliseconds{quantile="0.95"} ${snapshot.performance.p95Duration}`
      );
      lines.push(
        `${prefix}_duration_milliseconds{quantile="0.99"} ${snapshot.performance.p99Duration}`
      );
      lines.push(`${prefix}_duration_milliseconds_sum ${durationsSum}`);
      lines.push(`${prefix}_duration_milliseconds_count ${durationsCount}`);
    }

    // Throughput
    lines.push(`# HELP ${prefix}_throughput_current Current logs per second`);
    lines.push(`# TYPE ${prefix}_throughput_current gauge`);
    lines.push(`${prefix}_throughput_current ${snapshot.throughput.current}`);

    return lines.join('\n');
  }
}
