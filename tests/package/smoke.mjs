// ESM consumers: default and named imports of the CommonJS build.
import assert from 'node:assert/strict';
import hyperlog, { create, Logger, FileTransport, JSONFormatter, expressLogger } from '@oxog/hyperlog';

assert.equal(typeof hyperlog.create, 'function');
assert.equal(typeof hyperlog.expressLogger, 'function');
assert.equal(typeof expressLogger, 'function');
assert.equal(typeof FileTransport, 'function');
const entries = [];
const logger = create({ transports: [{ type: 'mem', write: e => entries.push(e) }] });
assert.ok(logger instanceof Logger);
logger.info({ big: 10n }, 'esm');
assert.equal(new JSONFormatter().format(entries[0]).includes('"big":"10"'), true);
console.log('ESM smoke ok');
