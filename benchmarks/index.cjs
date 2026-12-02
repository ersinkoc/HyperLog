// Throughput benchmark. Run `npm run build` first, then `npm run bench`.
// Numbers depend heavily on the machine and Node.js version; README figures are
// from this script.
const { Logger, FileTransport, JSONFormatter } = require(
  process.env.HYPERLOG_DIST || '../dist/index.cjs'
);
const { mkdtempSync, rmSync, statSync } = require('fs');
const { tmpdir } = require('os');
const { join } = require('path');

const ITERATIONS = 1000000;

// Formats every entry exactly like the stream/console transports, but discards it.
function formattingNullTransport() {
  const formatter = new JSONFormatter();
  let bytes = 0;
  return {
    type: 'null',
    write(entry) {
      bytes += formatter.format(entry).length;
    },
    get bytes() {
      return bytes;
    },
  };
}

function bench(name, logger, fn) {
  for (let i = 0; i < 10000; i++) fn(logger, i); // warmup
  if (global.gc) global.gc();
  const heapBefore = process.memoryUsage().heapUsed;
  const start = process.hrtime.bigint();
  for (let i = 0; i < ITERATIONS; i++) fn(logger, i);
  const seconds = Number(process.hrtime.bigint() - start) / 1e9;
  if (global.gc) global.gc();
  const heapDelta = (process.memoryUsage().heapUsed - heapBefore) / 1024 / 1024;
  console.log(
    `${name.padEnd(34)} ${Math.round(ITERATIONS / seconds)
      .toLocaleString('en-US')
      .padStart(11)} ops/sec` +
      `  ${Math.round((seconds * 1e9) / ITERATIONS)} ns/op` +
      (global.gc ? `  retained heap ${heapDelta.toFixed(1)} MB` : '')
  );
}

async function main() {
  console.log(
    `HyperLog benchmark — Node.js ${process.version}, ${ITERATIONS.toLocaleString('en-US')} logs per case\n`
  );

  const nullLogger = new Logger({ transports: [formattingNullTransport()] });
  bench('string, JSON formatted (no I/O)', nullLogger, (l) => l.info('simple message'));
  bench('object, JSON formatted (no I/O)', nullLogger, (l, i) =>
    l.info({ userId: i, action: 'test' }, 'action performed')
  );
  const child = nullLogger.child({ service: 'api', version: '1.0.0' });
  bench('child logger (no I/O)', child, (l, i) => l.info({ requestId: i }, 'request processed'));
  bench('below level (debug at info)', nullLogger, (l) => l.debug('filtered out'));

  const sampled = new Logger({
    sampling: { enabled: true, rate: 0.1 },
    transports: [formattingNullTransport()],
  });
  bench('10% sampling (no I/O)', sampled, (l) => l.info('sampled message'));

  const dir = mkdtempSync(join(tmpdir(), 'hyperlog-bench-'));
  const file = join(dir, 'bench.log');
  const fileLogger = new Logger({ transports: [new FileTransport({ filename: file })] });
  bench('object to FileTransport', fileLogger, (l, i) =>
    l.info({ userId: i, action: 'test' }, 'action performed')
  );
  await fileLogger.close();
  console.log(`\nFile written: ${(statSync(file).size / 1024 / 1024).toFixed(1)} MB`);
  rmSync(dir, { recursive: true, force: true });
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
