/**
 * One process-wide `exit` listener (and one `beforeExit` listener) shared by all
 * transports, so that creating many transports never triggers
 * MaxListenersExceededWarning and closed transports are not kept alive.
 *
 * - `exit` runs on normal exit, `process.exit()` and uncaught exceptions; only
 *   synchronous work is possible there (used by the file transport).
 * - `beforeExit` runs when the event loop drains naturally; asynchronous work started
 *   there keeps the process alive until it finishes (used by the HTTP transport).
 */
interface SyncFlushable {
  flushSync(): void;
}

interface AsyncFlushable {
  flush(): Promise<void>;
}

const syncTargets = new Set<SyncFlushable>();
const asyncTargets = new Set<AsyncFlushable>();
let exitInstalled = false;
let beforeExitInstalled = false;

/** Synchronously flushes every registered transport (the process `exit` listener). */
export function flushAllSync(): void {
  for (const target of syncTargets) {
    try {
      target.flushSync();
    } catch {
      // Nothing can be reported reliably while the process is exiting.
    }
  }
}

function onBeforeExit(): void {
  for (const target of asyncTargets) {
    target.flush().catch(() => undefined);
  }
}

export function registerExitFlush(target: SyncFlushable): void {
  syncTargets.add(target);
  if (!exitInstalled) {
    process.on('exit', flushAllSync);
    exitInstalled = true;
  }
}

export function unregisterExitFlush(target: SyncFlushable): void {
  syncTargets.delete(target);
  if (syncTargets.size === 0 && exitInstalled) {
    process.removeListener('exit', flushAllSync);
    exitInstalled = false;
  }
}

export function registerBeforeExitFlush(target: AsyncFlushable): void {
  asyncTargets.add(target);
  if (!beforeExitInstalled) {
    process.on('beforeExit', onBeforeExit);
    beforeExitInstalled = true;
  }
}

export function unregisterBeforeExitFlush(target: AsyncFlushable): void {
  asyncTargets.delete(target);
  if (asyncTargets.size === 0 && beforeExitInstalled) {
    process.removeListener('beforeExit', onBeforeExit);
    beforeExitInstalled = false;
  }
}
