import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { runCli } from '../src/cli/cli';

let dir: string;
let file: string;

async function cli(args: string[], extra: { signal?: AbortSignal; colors?: boolean } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runCli(args, {
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    pollInterval: 10,
    ...extra,
  });
  return { code, out, err, text: out.join('\n') };
}

const entries = [
  { level: 'info', time: Date.UTC(2024, 0, 1), msg: 'started', duration: 5 },
  {
    level: 'error',
    time: Date.UTC(2024, 0, 2),
    msg: 'db down \u001b[2J',
    err: { name: 'Error', message: 'ECONN', stack: 'Error: ECONN\n    at x' },
  },
  { level: 'warn', time: Date.UTC(2024, 0, 3), msg: 'slow, "quoted"', duration: 1500 },
];

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperlog-cli-'));
  file = path.join(dir, 'app.log');
  fs.writeFileSync(
    file,
    entries.map((e) => JSON.stringify(e)).join('\n') + '\nnot json \u001b]0;title\u0007\n'
  );
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('CLI', () => {
  it('prints help and version', async () => {
    expect((await cli(['--help'])).text).toContain('Usage: hyperlog <command>');
    expect((await cli([])).text).toContain('Commands:');
    const version = await cli(['--version']);
    expect(version.text).toBe(
      JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
    );
    const unknown = await cli(['frobnicate\u001b']);
    expect(unknown.code).toBe(1);
    expect(unknown.err[0]).toBe('Unknown command: frobnicate\\u001b');
  });

  it('pretty prints and neutralises terminal escapes from log content', async () => {
    const { code, text } = await cli(['pretty', file]);
    expect(code).toBe(0);
    expect(text).toContain('ERROR db down \\u001b[2J');
    expect(text).toContain('not json \\u001b]0;title\\u0007');
    expect(text).not.toContain('\u001b');
    const colored = await cli(['pretty', file], { colors: true });
    expect(colored.text).toContain('\u001b[31m'); // our own colors only
  });

  it('tail accepts the README argument order (tail -f app.log --level error)', async () => {
    const controller = new AbortController();
    const running = cli(['tail', '-f', file, '--level', 'error'], { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 50));
    fs.appendFileSync(
      file,
      JSON.stringify({ level: 'error', time: 4, msg: 'appended' }) +
        '\n' +
        JSON.stringify({ level: 'info', time: 5, msg: 'skip' }) +
        '\n'
    );
    await new Promise((r) => setTimeout(r, 100));
    controller.abort();
    const { code, out } = await running;
    expect(code).toBe(0);
    expect(out).toHaveLength(2);
    expect(out[0]).toContain('db down');
    expect(out[1]).toContain('appended');
  });

  it('tail follows a truncated file from the start', async () => {
    const controller = new AbortController();
    const running = cli(['tail', file, '--follow', '--lines', '0'], { signal: controller.signal });
    await new Promise((r) => setTimeout(r, 30));
    fs.writeFileSync(file, '{"level":"info","msg":"after truncate"}\n');
    await new Promise((r) => setTimeout(r, 100));
    controller.abort();
    expect((await running).text).toContain('after truncate');
  });

  it('tail filters with --grep and -n, and validates --lines', async () => {
    expect((await cli(['tail', file, '--grep', 'slow'])).out).toHaveLength(1);
    expect((await cli(['tail', file, '-n', '1'])).out).toHaveLength(1);
    const bad = await cli(['tail', file, '--lines', 'many']);
    expect(bad.code).toBe(1);
    expect(bad.err[0]).toContain('Invalid --lines value');
    expect((await cli(['tail', file, '--lines'])).err[0]).toContain('requires a value');
    expect((await cli(['tail'])).err[0]).toBe('Error: Filename required');
  });

  it('a pre-aborted signal stops following immediately', async () => {
    const controller = new AbortController();
    controller.abort();
    expect((await cli(['tail', '-f', file], { signal: controller.signal })).code).toBe(0);
  });

  it('analyze reports levels, errors and timing', async () => {
    const { text } = await cli(['analyze', file]);
    expect(text).toContain('Total entries: 3');
    expect(text).toContain('error: 1 (33.3%)');
    expect(text).toContain('1x Error: ECONN');
    expect(text).toContain('Max: 1500ms');
  });

  it('convert supports csv, logfmt and json and rejects unknown formats', async () => {
    const csv = await cli(['convert', file, '--to', 'csv']);
    expect(csv.out[0]).toBe(
      'time,level,name,hostname,pid,msg\n2024-01-01T00:00:00.000Z,info,,,,started'
    );
    expect(csv.text).toContain('"slow, ""quoted"""');
    const logfmt = await cli(['convert', file, '--to', 'logfmt']);
    expect(logfmt.out[0]).toContain('level=info msg=started');
    expect(logfmt.out[1]).not.toContain('\u001b');
    const json = await cli(['convert', file, '--to', 'json']);
    expect(JSON.parse(json.out[2]).level).toBe('warn');
    const bad = await cli(['convert', file, '--to', 'xml']);
    expect(bad.code).toBe(1);
    expect(bad.err[0]).toContain('Unsupported --to format');
  });

  it('merge combines files and sorts by time', async () => {
    const second = path.join(dir, 'b.log');
    fs.writeFileSync(
      second,
      JSON.stringify({ level: 'info', time: '2024-01-01T12:00:00Z', msg: 'iso time' }) + '\n'
    );
    const { out } = await cli(['merge', file, second, '--sort', 'time']);
    expect(out.map((l) => JSON.parse(l).msg)).toEqual([
      'started',
      'iso time',
      'db down \u001b[2J',
      'slow, "quoted"',
    ]);
    expect((await cli(['merge', file])).err[0]).toContain('At least 2 files');
  });

  it('extract filters by time range and validates dates', async () => {
    const { out } = await cli(['extract', file, '--from', '2024-01-02', '--to', '2024-01-03']);
    expect(out).toHaveLength(2);
    expect(
      (await cli(['extract', file, '--from', 'yesterday', '--to', '2024-01-03'])).err[0]
    ).toContain('Invalid date');
    expect((await cli(['extract', file, '--from', '2024-01-02'])).err[0]).toContain(
      '--from and --to'
    );
  });

  it('perf lists slow operations and a histogram', async () => {
    const { text } = await cli(['perf', file, '--slow', '1000']);
    expect(text).toContain('Slow operations (>1000ms): 1');
    expect(text).toContain('1000-2500ms');
    expect((await cli(['perf', file, '--slow', 'x'])).err[0]).toContain('Invalid --slow');
  });

  it('reports missing files as errors', async () => {
    const result = await cli(['pretty', path.join(dir, 'missing.log')]);
    expect(result.code).toBe(1);
    expect(result.err[0]).toContain('ENOENT');
  });
});

describe('CLI analyze ordering', () => {
  it('sorts errors by frequency', async () => {
    const lines = ['A', 'B', 'B'].map((m) =>
      JSON.stringify({ level: 'error', time: 1, err: { name: 'E', message: m } })
    );
    fs.writeFileSync(file, lines.join('\n') + '\n');
    const { out } = await cli(['analyze', file]);
    const top = out.slice(out.indexOf('\nTop errors:') + 1);
    expect(top[0]).toBe('  2x E: B');
    expect(top[1]).toBe('  1x E: A');
  });
});
