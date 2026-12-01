# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

HyperLog is a fast, zero-dependency Node.js logger with advanced features. The project is written in TypeScript and provides multiple transports, formatters, and middleware integrations for production use.

## Common Commands

### Development
- **Build**: `npm run build` - Compiles TypeScript to JavaScript in the `dist/` directory
- **Test**: `npm test` (once) / `npm run test:coverage` (enforced thresholds in vitest.config.ts)
- **Test specific file**: `npm test -- tests/core.test.ts`
- **Typecheck**: `npm run typecheck` - src and tests (tsconfig.test.json)
- **Lint**: `npm run lint` - ESLint on `src` and `tests`, zero warnings
- **Package check**: `npm run test:package` - packs, installs and smoke-tests the archive (tests/package)
- **Benchmarks**: `npm run bench` - builds, then runs benchmarks/index.cjs

### Pre-publish
- **Full validation**: `npm run prepublishOnly` - check (lint, typecheck, coverage) + build + package check
- Publishing happens through `.github/workflows/publish.yml` (manual dispatch)

## Architecture

### Core Components

1. **Logger Core** (`src/core/`)
   - `logger.ts`: Main Logger class with async context support, child loggers, and performance timing
   - `levels.ts`: Log level definitions and validation (trace, debug, info, warn, error, fatal)
   - `types.ts`: TypeScript interfaces and types

2. **Transports** (`src/transports/`)
   - Console, File, HTTP, Stream, and Syslog transports
   - Each transport implements the `Transport` interface
   - File transport includes rotation support

3. **Formatters** (`src/formatters/`)
   - JSON, Pretty, Logfmt, and CSV formatters
   - Formatters transform log entries into specific output formats

4. **Utilities** (`src/utils/`)
   - Performance-critical utilities like object pooling, ring buffers, and async write queues
   - Sampling and rate limiting for high-throughput scenarios
   - Metrics aggregation for monitoring

5. **Middleware** (`src/middleware/`)
   - Express and Fastify integrations
   - Request/response logging with customizable options

### Key Design Patterns

- **Zero Dependencies**: All functionality implemented from scratch
- **Async Context**: Uses AsyncLocalStorage for context propagation (shared with child loggers)
- **Shared child state**: Child loggers share transports, sampler, rate limiter and metrics with the parent
- **Safe serialization**: `SafeStringify.normalize` never throws (cycles, BigInt, throwing getters, depth limit)
- **No caller mutation**: redaction (`core/redactor.ts`) and body sanitizing copy instead of mutating
- **Durable file writes**: FileTransport buffers lines and writes with `fs.writeSync`; a single
  process `exit` listener (`utils/exit-hooks.ts`) flushes all open file transports
- **No keep-alive handles**: every timer/socket created by the library is `unref()`ed

### Performance Considerations

- ~1-1.9M logs/sec with JSON formatting on a modern machine (`npm run bench`)
- Sampling and rate limiting are checked before an entry is built
- `RingBuffer`, `ObjectPool`, `FastJSON` and `AsyncWriteQueue` are exported utilities; the logger itself does not use them

## Testing

- Tests are in the `tests/` directory with `.test.ts` extension
- vitest (globals; type-checked with tsconfig.test.json)
- Coverage thresholds enforced (not below the 1.0.0 baseline)
- `tests/hardening.test.ts`, `tests/file-transport.test.ts`: regression tests for 1.1.0 fixes
- Run specific test: `npm test -- tests/logger.test.ts`

## TypeScript Configuration

- tsconfig.json extends the managed tsconfig.base.json (oxog-standard); `useDefineForClassFields: false` keeps the 1.x class-field semantics
- Build: tsup, target ES2020, `"type": "module"`: `dist/index.js` (ESM) + `dist/index.cjs` (CommonJS) with `.d.ts`/`.d.cts`; the `hyperlog` bin is `dist/cli/index.js` (ESM)
- No source maps (`src` is not published)