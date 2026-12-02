import type { LogLevel } from './types';

export const LOG_LEVELS: Record<LogLevel, number> = {
  trace: 10,
  debug: 20,
  info: 30,
  warn: 40,
  error: 50,
  fatal: 60,
};

export const LOG_LEVEL_NAMES: Record<number, LogLevel> = {
  10: 'trace',
  20: 'debug',
  30: 'info',
  40: 'warn',
  50: 'error',
  60: 'fatal',
};

export function isValidLevel(level: unknown): level is LogLevel {
  return typeof level === 'string' && Object.prototype.hasOwnProperty.call(LOG_LEVELS, level);
}

/** Throws a descriptive error unless `level` is one of the six log level names. */
export function assertValidLevel(level: unknown, what = 'log level'): asserts level is LogLevel {
  if (!isValidLevel(level)) {
    throw new Error(
      `Invalid ${what}: ${String(level)} (expected one of ${Object.keys(LOG_LEVELS).join(', ')})`
    );
  }
}

export function getLevelValue(level: LogLevel): number {
  return LOG_LEVELS[level];
}

export function getLevelName(value: number): LogLevel | undefined {
  return LOG_LEVEL_NAMES[value];
}

export function shouldLog(entryLevel: LogLevel, minLevel: LogLevel): boolean {
  return LOG_LEVELS[entryLevel] >= LOG_LEVELS[minLevel];
}
