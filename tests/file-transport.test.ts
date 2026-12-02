// FileTransport / FileRotator regression tests (each failed against 1.0.0).
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { gunzipSync } from 'zlib';
import { Logger } from '../src/core/logger';
import { FileTransport } from '../src/transports/file';
import { FileRotator } from '../src/rotation/file-rotator';
import { flushAllSync } from '../src/utils/exit-hooks';

// writeSync is wrapped in a pass-through mock (an ES module namespace is not
// spy-able), so single calls can fail on demand.
vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>();
  return { ...actual, default: actual, writeSync: vi.fn(actual.writeSync) };
});

let dir: string;
const open: FileTransport[] = [];

function transport(
  options: Partial<ConstructorParameters<typeof FileTransport>[0]> = {}
): FileTransport {
  const t = new FileTransport({ filename: path.join(dir, 'app.log'), ...options });
  open.push(t);
  return t;
}

function readLines(file: string): string[] {
  const content = file.endsWith('.gz')
    ? gunzipSync(fs.readFileSync(file)).toString()
    : fs.readFileSync(file, 'utf8');
  return content.split('\n').filter(Boolean);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperlog-test-'));
});

afterEach(async () => {
  await Promise.all(open.splice(0).map((t) => t.close()));
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('FileTransport durability', () => {
  it('close() resolves and writes every line even with many flushes', async () => {
    const t = transport({ bufferSize: 100 });
    const logger = new Logger({ transports: [t] });
    for (let i = 0; i < 1000; i++) logger.info({ i }, 'line number ' + i);
    await logger.close();
    const lines = readLines(path.join(dir, 'app.log'));
    expect(lines).toHaveLength(1000);
    expect(lines.map((l) => JSON.parse(l).i)).toEqual(Array.from({ length: 1000 }, (_, i) => i));
  });

  it('the process exit hook writes buffered lines synchronously', () => {
    const t = transport({ flushInterval: 0 });
    const logger = new Logger({ transports: [t] });
    logger.fatal('dying');
    expect(fs.readFileSync(path.join(dir, 'app.log'), 'utf8')).toBe('');
    expect(process.listeners('exit')).toContain(flushAllSync);
    flushAllSync();
    expect(readLines(path.join(dir, 'app.log'))).toHaveLength(1);
  });

  it('unregisters from the exit hook on close', async () => {
    const t = transport();
    await t.close();
    await t.close(); // idempotent
    expect(process.listeners('exit')).not.toContain(flushAllSync);
  });

  it('flushInterval timer is unref()ed and flushes on its own', async () => {
    const t = transport({ flushInterval: 20 });
    expect((t as any).flushTimer.hasRef()).toBe(false);
    t.write({ level: 'info', time: 1, msg: 'timer' });
    await new Promise((r) => setTimeout(r, 80));
    expect(readLines(path.join(dir, 'app.log'))).toHaveLength(1);
  });

  it('flush() writes buffered lines', async () => {
    const t = transport({ flushInterval: 0 });
    t.write({ level: 'info', time: 1, msg: 'x' });
    await t.flush();
    expect(readLines(path.join(dir, 'app.log'))).toHaveLength(1);
  });

  it('appends to an existing file', async () => {
    fs.writeFileSync(path.join(dir, 'app.log'), 'existing\n');
    const t = transport();
    t.write({ level: 'info', time: 1, msg: 'new' });
    await t.close();
    expect(readLines(path.join(dir, 'app.log'))).toEqual([
      'existing',
      '{"level":"info","time":1,"msg":"new"}',
    ]);
  });

  it('a custom format returning null skips the entry', async () => {
    const t = transport({ format: (e) => (e.audit ? `AUDIT ${e.msg}` : null) });
    t.write({ level: 'info', time: 1, msg: 'skip me' });
    t.write({ level: 'info', time: 1, msg: 'keep me', audit: true });
    await t.close();
    expect(readLines(path.join(dir, 'app.log'))).toEqual(['AUDIT keep me']);
  });

  it('ignores writes after close', async () => {
    const t = transport();
    await t.close();
    t.write({ level: 'info', time: 1, msg: 'late' });
    t.flushSync();
    expect(fs.readFileSync(path.join(dir, 'app.log'), 'utf8')).toBe('');
  });
});

describe('FileTransport errors are surfaced', () => {
  const asRoot = typeof process.getuid === 'function' && process.getuid() === 0;

  (asRoot ? it.skip : it)('throws from the constructor when the file cannot be opened', () => {
    const readonlyDir = path.join(dir, 'ro');
    fs.mkdirSync(readonlyDir, { mode: 0o500 });
    expect(() => new FileTransport({ filename: path.join(readonlyDir, 'app.log') })).toThrow(
      /EACCES/
    );
  });

  it('reopens the file on the next flush after a failed reopen', async () => {
    const errors: Error[] = [];
    const t = transport({ onError: (e) => errors.push(e), flushInterval: 0 });
    (t as any).closeFd();
    t.write({ level: 'info', time: 1, msg: 'after reopen' });
    await t.close();
    expect(errors).toEqual([]);
    expect(readLines(path.join(dir, 'app.log'))).toHaveLength(1);
  });

  it('reports write errors to onError (and keeps working afterwards)', async () => {
    const errors: Error[] = [];
    const t = transport({ onError: (e) => errors.push(e), flushInterval: 0 });
    const enospc = Object.assign(new Error('ENOSPC: no space left on device, write'), {
      code: 'ENOSPC',
    });
    const spy = vi.mocked(fs.writeSync).mockImplementationOnce(() => {
      throw enospc;
    });
    t.write({ level: 'info', time: 1, msg: 'lost' });
    t.flushSync();
    spy.mockRestore();
    expect(errors).toEqual([enospc]);
    t.write({ level: 'info', time: 2, msg: 'kept' });
    await t.close();
    expect(readLines(path.join(dir, 'app.log')).map((l) => JSON.parse(l).msg)).toEqual(['kept']);
  });

  it('defaults to console.error for errors', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const t = transport({ flushInterval: 0 });
    const writeSpy = vi.mocked(fs.writeSync).mockImplementationOnce(() => {
      throw new Error('EIO');
    });
    t.write({ level: 'info', time: 1, msg: 'x' });
    t.flushSync();
    writeSpy.mockRestore();
    expect(spy).toHaveBeenCalledWith('hyperlog FileTransport error:', expect.any(Error));
    spy.mockRestore();
  });

  it('rejects malformed sizes', () => {
    expect(() => transport({ maxSize: '10 parsecs' })).toThrow('Invalid size format');
    expect((transport({ maxSize: '2 MB' }) as any).maxSize).toBe(2 * 1024 * 1024);
  });
});

describe('size rotation', () => {
  it('never splits a line, never loses a line, and respects maxSize', async () => {
    const t = transport({ maxSize: '1KB', bufferSize: 1 });
    const logger = new Logger({ transports: [t] });
    for (let i = 0; i < 200; i++) logger.info({ i, pad: 'x'.repeat(40) });
    await logger.close();
    const files = fs.readdirSync(dir);
    expect(files.length).toBeGreaterThan(5);
    const all: number[] = [];
    for (const f of files) {
      const full = path.join(dir, f);
      expect(fs.statSync(full).size).toBeLessThanOrEqual(1024);
      for (const line of readLines(full)) all.push(JSON.parse(line).i); // throws on a split line
    }
    expect(all.sort((a, b) => a - b)).toEqual(Array.from({ length: 200 }, (_, i) => i));
  });

  it('rotates inside one large flush', async () => {
    const t = transport({ maxSize: '200B', bufferSize: 1e9, flushInterval: 0 });
    for (let i = 0; i < 20; i++) t.write({ level: 'info', time: 1, msg: 'm' + i });
    await t.close();
    const total = fs.readdirSync(dir).reduce((n, f) => n + readLines(path.join(dir, f)).length, 0);
    expect(total).toBe(20);
    expect(fs.readdirSync(dir).length).toBeGreaterThan(2);
  });

  it('compresses rotated files and keeps only maxFiles of them', async () => {
    const t = transport({ maxSize: '300B', bufferSize: 1, maxFiles: 2, compress: true });
    for (let i = 0; i < 40; i++) {
      t.write({ level: 'info', time: 1, msg: 'line ' + i, pad: 'y'.repeat(30) });
      await t.flush();
    }
    await t.close();
    const files = fs.readdirSync(dir).sort();
    expect(files.filter((f) => f.endsWith('.gz'))).toHaveLength(2);
    expect(files.filter((f) => !f.endsWith('.gz'))).toEqual(['app.log']);
    for (const f of files) readLines(path.join(dir, f)).forEach((l) => JSON.parse(l));
  });

  it('maxFiles cleanup only deletes files this transport created', async () => {
    const unrelated = ['application.log', 'app-audit.log', 'app.backup.log', 'app.1.txt'];
    const old = Date.now() / 1000 - 3600;
    for (const f of unrelated) {
      fs.writeFileSync(path.join(dir, f), 'keep me\n');
      fs.utimesSync(path.join(dir, f), old, old);
    }
    const t = transport({ maxSize: '200B', maxFiles: 1, bufferSize: 1 });
    for (let i = 0; i < 30; i++) {
      t.write({ level: 'info', time: 1, msg: 'x'.repeat(50) });
      await t.flush();
    }
    await t.close();
    const files = fs.readdirSync(dir);
    for (const f of unrelated) expect(files).toContain(f);
    expect(files.filter((f) => /^app\.\d+\.log$/.test(f))).toHaveLength(1);
  });

  it('keeps writing to the same file when the rename fails', async () => {
    const errors: Error[] = [];
    const t = transport({ maxSize: '100B', bufferSize: 1, onError: (e) => errors.push(e) });
    vi.spyOn((t as any).rotator, 'rotateSync').mockImplementation(() => {
      throw new Error('rename failed');
    });
    for (let i = 0; i < 5; i++) t.write({ level: 'info', time: 1, msg: 'z'.repeat(40) });
    await t.close();
    expect(errors.length).toBeGreaterThan(0);
    expect(readLines(path.join(dir, 'app.log'))).toHaveLength(5);
  });
});

describe('date rotation', () => {
  afterEach(() => vi.useRealTimers());

  it('switches to the new day file when the date changes', async () => {
    vi.useFakeTimers({
      now: new Date(2024, 0, 31, 23, 59, 0),
      toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'],
    });
    const t = transport({
      datePattern: 'YYYY-MM-DD',
      bufferSize: 1,
      flushInterval: 0,
      maxFiles: 5,
      compress: true,
    });
    t.write({ level: 'info', time: 1, msg: 'day one' });
    vi.setSystemTime(new Date(2024, 1, 1, 0, 0, 1));
    t.write({ level: 'info', time: 2, msg: 'day two' });
    vi.useRealTimers();
    await t.close();
    const files = fs.readdirSync(dir).sort();
    expect(files).toEqual(['app-2024-01-31.log.gz', 'app-2024-02-01.log']);
    expect(readLines(path.join(dir, 'app-2024-01-31.log.gz'))).toHaveLength(1);
    expect(readLines(path.join(dir, 'app-2024-02-01.log'))).toHaveLength(1);
  });

  it('combines date and size rotation', async () => {
    const t = transport({ datePattern: 'YYYY-MM-DD-HH', maxSize: '150B', bufferSize: 1 });
    for (let i = 0; i < 6; i++) t.write({ level: 'info', time: 1, msg: 'q'.repeat(60) });
    await t.close();
    const files = fs.readdirSync(dir);
    expect(files.length).toBeGreaterThan(1);
    expect(files.every((f) => /^app-\d{4}-\d{2}-\d{2}-\d{2}(\.\d+)?\.log$/.test(f))).toBe(true);
  });
});

describe('FileRotator', () => {
  it('handles filenames without an extension', () => {
    const rotator = new FileRotator({ filename: path.join(dir, 'app'), datePattern: 'YYYY' });
    expect(path.basename(rotator.getFilename())).toBe(`app-${new Date().getFullYear()}`);
    fs.writeFileSync(path.join(dir, 'plain'), 'x');
    const plain = new FileRotator({ filename: path.join(dir, 'plain') });
    expect(path.basename(plain.rotateSync()!)).toBe('plain.1');
    expect(plain.rotateSync()).toBeNull();
  });

  it('deletes rotated files older than an age limit', async () => {
    const rotator = new FileRotator({ filename: path.join(dir, 'app.log'), maxFiles: '1d' });
    const oldFile = path.join(dir, 'app.1.log');
    const newFile = path.join(dir, 'app.2.log');
    fs.writeFileSync(oldFile, 'old');
    fs.writeFileSync(newFile, 'new');
    const twoDaysAgo = Date.now() / 1000 - 2 * 86400;
    fs.utimesSync(oldFile, twoDaysAgo, twoDaysAgo);
    fs.writeFileSync(path.join(dir, 'app.log'), 'current');
    await rotator.rotate();
    expect(fs.existsSync(oldFile)).toBe(false);
    expect(fs.existsSync(newFile)).toBe(true);
    expect(fs.existsSync(path.join(dir, 'app.3.log'))).toBe(true);
  });
});
