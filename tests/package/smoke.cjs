// Runs against the installed package archive (scripts/check-package.mjs).
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Writable } = require('node:stream');
const hyperlog = require('@oxog/hyperlog');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperlog-smoke-'));
try {
  // README quick start + child logger + redaction, captured through a stream
  const lines = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(JSON.parse(chunk));
      cb();
    },
  });
  const logger = hyperlog.create({
    redact: ['password'],
    transports: [new hyperlog.StreamTransport({ stream })],
  });
  const user = { name: 'a', creds: { password: 'hunter2' } };
  logger.child({ requestId: 'abc' }).info({ user }, 'login');
  assert.equal(lines[0].requestId, 'abc');
  assert.equal(lines[0].user.creds.password, '[REDACTED]');
  assert.equal(user.creds.password, 'hunter2');
  const cause = new Error('root');
  logger.error({ err: new Error('top', { cause }) }, 'failed');
  assert.equal(lines[1].err.cause.message, 'root');
  assert.throws(() => hyperlog.create({ level: 'INFO' }), /Invalid log level/);
  for (const name of ['expressLogger', 'fastifyLogger', 'FileTransport', 'Logger'])
    assert.equal(typeof hyperlog.default[name], 'function', name);

  // Buffered file lines survive process.exit() and uncaught exceptions
  for (const ending of ['process.exit(1)', "setTimeout(() => { throw new Error('crash'); }, 5)"]) {
    const file = path.join(dir, `exit-${lines.length}-${ending.length}.log`);
    const script = `const h = require('@oxog/hyperlog');
      const l = h.create({ transports: [new h.FileTransport({ filename: ${JSON.stringify(file)} })] });
      for (let i = 0; i < 5; i++) l.info({ i }, 'line');
      l.fatal('dying');
      ${ending};`;
    spawnSync(process.execPath, ['-e', script], { cwd: process.cwd(), stdio: 'ignore' });
    assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 6, ending);
  }

  // Transports with timers/sockets do not keep the process alive
  const idle = spawnSync(
    process.execPath,
    [
      '-e',
      `const h = require('@oxog/hyperlog');
    const l = h.create({ transports: [
      new h.HTTPTransport({ url: 'http://127.0.0.1:9/' }),
      new h.SyslogTransport({ port: 9 }),
      new h.FileTransport({ filename: ${JSON.stringify(path.join(dir, 'idle.log'))} })
    ], metrics: { enabled: true, interval: 100, onReport() {} } });
    l.info('x');`,
    ],
    { cwd: process.cwd(), timeout: 10000 }
  );
  assert.equal(idle.error, undefined, 'process should exit on its own');

  // CLI bin
  const bin = path.join(
    process.cwd(),
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'hyperlog.cmd' : 'hyperlog'
  );
  const version = spawnSync(bin, ['--version'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  assert.equal(version.stdout.trim(), require('@oxog/hyperlog/package.json').version);
  const help = spawnSync(bin, ['--help'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  assert.match(help.stdout, /Usage: hyperlog <command>/);
  const logFile = path.join(dir, 'cli.log');
  fs.writeFileSync(
    logFile,
    JSON.stringify({ level: 'error', time: 0, msg: 'boom \u001b[2J' }) + '\n'
  );
  const pretty = spawnSync(bin, ['tail', logFile, '--level', 'error'], {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  assert.match(pretty.stdout, /ERROR boom \\u001b\[2J/);

  console.log('CJS smoke ok');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
